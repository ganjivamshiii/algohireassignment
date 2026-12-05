import { sql } from 'drizzle-orm';
import { clock, getQueue, httpJson, logger, raiseAlert, type Tx } from '@ph/common';
import { CHANNELS, db, type Channel } from './db';

/**
 * Candidate notifications over SMS with WhatsApp fallback.
 *
 * The notifications table is the source of truth and the work queue:
 *   QUEUED -> ENQUEUED (handed to BullMQ) -> SENT (vendor accepted)
 *          -> DELIVERED | FAILED, or UNCONFIRMED if no receipt arrives in time.
 * FAILED/UNCONFIRMED SMS triggers a WhatsApp copy. The unique
 * (application_no, kind, ref, channel) key means each candidate gets each message
 * at most once per channel, however many times events or sweeps replay.
 */

/**
 * Bulk-inserts QUEUED rows (idempotent via ON CONFLICT). Candidates without a
 * contact record are silently skipped. Can run inside an event handler's tx.
 */
export async function createNotifications(tx: Tx | typeof db, applicationNos: string[], kind: string, ref: string, channel: Channel, text: (no: string) => string) {
  const now = await clock.now();
  let created = 0;
  for (let i = 0; i < applicationNos.length; i += 5000) {
    const part = applicationNos.slice(i, i + 5000);
    const r = await tx.execute(sql`
      insert into notifications.notifications (id, application_no, kind, ref, channel, text, status, created_at, last_modified_at)
      select gen_random_uuid(), a, ${kind}, ${ref}, ${channel}, t, 'QUEUED', ${now}, ${now}
      from unnest(${sql.param(part)}::text[], ${sql.param(part.map(text))}::text[]) as x(a, t)
      where exists (select 1 from notifications.contacts c where c.application_no = a)
      on conflict do nothing`);
    created += r.rowCount ?? 0;
  }
  return created;
}

/**
 * Moves QUEUED rows to ENQUEUED and pushes them onto the per-channel queue.
 * SKIP LOCKED lets several tick workers dispatch without double-claiming rows.
 * Rows stuck in ENQUEUED for 15 minutes (lost job) are re-enqueued.
 */
export async function dispatch() {
  let n = 0;
  for (const channel of Object.keys(CHANNELS) as Channel[]) {
    const rows = await db.execute(sql`
      update notifications.notifications set status = 'ENQUEUED', last_modified_at = now()
      where id in (select id from notifications.notifications where channel = ${channel} and status = 'QUEUED' order by created_at limit 5000 for update skip locked)
      returning id`);
    const ids = (rows.rows as { id: string }[]).map((r) => r.id);
    // 20 attempts with exponential backoff: rides out long vendor outages before dead-lettering.
    if (ids.length) await getQueue(CHANNELS[channel].queue).addBulk(ids.map((id) => ({ name: 'send', data: { id }, opts: { jobId: `n-${id}`, attempts: 20, backoff: { type: 'exponential', delay: 2000 } } })));
    n += ids.length;
  }
  const stale = await db.execute(sql`
    select id, channel from notifications.notifications where status = 'ENQUEUED' and last_modified_at < now() - interval '15 minutes' limit 5000`);
  const bucket = Math.floor(Date.now() / 60_000);
  for (const s of stale.rows as { id: string; channel: Channel }[]) await getQueue(CHANNELS[s.channel].queue).add('send', { id: s.id }, { jobId: `n-${s.id}-s${bucket}` });
  return n;
}

/**
 * Sends one message. clientRef = our notification id, which the vendor echoes in
 * delivery receipts. 429 and 5xx throw so BullMQ retries with backoff; other 4xx
 * are permanent and mark the row FAILED (which triggers fallback). Status updates
 * are guarded so a receipt that already arrived is never overwritten.
 */
export async function send(id: string) {
  const r = (await db.execute(sql`
    select n.id, n.channel, n.text, n.status, c.phone from notifications.notifications n
    join notifications.contacts c on c.application_no = n.application_no where n.id = ${id}`)).rows[0] as any;
  if (!r || !['QUEUED', 'ENQUEUED'].includes(r.status)) return 'skip';
  const ch = CHANNELS[r.channel as Channel];
  await db.execute(sql`update notifications.notifications set attempts = attempts + 1 where id = ${id}`);
  const res = await httpJson<{ messageId: string }>(`${ch.url}/messages`, { body: { to: r.phone, text: r.text, clientRef: id }, timeoutMs: 5000 });
  // Vendor throttling is transient: let BullMQ back off and retry.
  if (res.status === 429) throw new Error('vendor rate limit');
  const now = await clock.now();
  if (res.status >= 400 && res.status < 500) {
    await db.execute(sql`
      update notifications.notifications set status = 'FAILED', last_modified_at = ${now}
      where id = ${id} and status in ('QUEUED', 'ENQUEUED')`);
    return 'rejected';
  }
  if (res.status >= 300) throw new Error(`vendor ${res.status}`);
  await db.execute(sql`
    update notifications.notifications set status = 'SENT', vendor_id = ${res.body.messageId}, sent_at = ${now}, last_modified_at = ${now}
    where id = ${id} and status in ('QUEUED', 'ENQUEUED')`);
  return 'sent';
}

/** Applies a vendor delivery receipt (DLR). Accepted even for UNCONFIRMED rows: a late DLR still counts as delivered. */
export async function receipt(channel: Channel, clientRef: string, status: string) {
  const now = await clock.now();
  const next = status === 'DELIVERED' ? 'DELIVERED' : 'FAILED';
  await db.execute(sql`
    update notifications.notifications set status = ${next}, delivered_at = ${next === 'DELIVERED' ? now : null}, last_modified_at = ${now}
    where id = ${clientRef} and channel = ${channel} and status in ('ENQUEUED', 'SENT', 'UNCONFIRMED')`);
}

/**
 * Every tick: SENT messages past the channel's confirmation window become
 * UNCONFIRMED. UNCONFIRMED or FAILED messages on a channel with a fallback get a
 * fallback-channel copy (once, via the unique key); on the last channel we alert
 * that those candidates may be unreachable.
 */
export async function reconcile() {
  const now = await clock.now();
  let fallbacks = 0;
  for (const channel of Object.keys(CHANNELS) as Channel[]) {
    const ch = CHANNELS[channel];
    const cutoff = new Date(now.getTime() - ch.confirmWithinMs);
    const unconfirmed = await db.execute(sql`
      update notifications.notifications set status = 'UNCONFIRMED', last_modified_at = ${now}
      where channel = ${channel} and status = 'SENT' and sent_at < ${cutoff}
      returning application_no, kind, ref, text`);
    const failed = ch.fallback
      ? await db.execute(sql`
          select application_no, kind, ref, text from notifications.notifications n
          where channel = ${channel} and status = 'FAILED'
            and not exists (select 1 from notifications.notifications f where f.application_no = n.application_no and f.kind = n.kind and f.ref = n.ref and f.channel = ${ch.fallback})
          limit 20000`)
      : { rows: [] };
    const rows = [...(unconfirmed.rows as any[]), ...(failed.rows as any[])];
    if (!rows.length) continue;
    if (ch.fallback) {
      const groups = new Map<string, any[]>();
      for (const r of rows) (groups.get(`${r.kind}|${r.ref}`) ?? groups.set(`${r.kind}|${r.ref}`, []).get(`${r.kind}|${r.ref}`)!).push(r);
      for (const [k, list] of groups) {
        const [kind, ref] = k.split('|');
        const texts = new Map(list.map((x) => [x.application_no, x.text]));
        fallbacks += await createNotifications(db, [...texts.keys()], kind!, ref!, ch.fallback as Channel, (no) => texts.get(no)!);
      }
    } else if (unconfirmed.rows.length) {
      await raiseAlert('notify.unreachable', `${unconfirmed.rows.length} candidates unconfirmed on every channel`, { sample: unconfirmed.rows.slice(0, 5) });
    }
  }
  if (fallbacks) logger.info({ fallbacks }, 'fallback notifications created');
  return { fallbacks };
}
