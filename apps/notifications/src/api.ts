import { sql } from 'drizzle-orm';
import { createApp, HttpError, listen, requireRole, startOutboxRelay } from '@ph/common';
import { db, SCHEMA, VENDOR_TOKENS, type Channel } from './db';
import { receipt } from './notify';

// Also hosts the outbox relay; vendor receipts authenticate with a per-vendor shared token.
const app = createApp({ replay: { db, schema: SCHEMA } });

app.post('/notifications/dlr/:vendor', async (req, res) => {
  const vendor = String(req.params.vendor);
  if (!VENDOR_TOKENS[vendor] || req.header('x-vendor-token') !== VENDOR_TOKENS[vendor]) throw new HttpError(401, 'bad vendor token');
  const { clientRef, status } = req.body ?? {};
  await receipt(vendor.toUpperCase() as Channel, String(clientRef), String(status));
  // clientRef is our notification id; the vendor never gets the applicant uuid.
  res.json({ ok: true, id: String(clientRef) });
});

app.get('/admin/notifications/summary', requireRole('admin'), async (_req, res) => {
  const r = await db.execute(sql`
    select kind, ref, channel, status, count(*)::int as n from notifications.notifications group by 1, 2, 3, 4 order by 1, 2, 3, 4`);
  res.json(r.rows);
});

// Reach counts candidates delivered on any channel and how many needed the fallback.
app.get('/admin/notifications/reach', requireRole('admin'), async (req, res) => {
  const kind = String(req.query.kind ?? 'RESULT');
  const ref = String(req.query.ref ?? '1');
  const r = await db.execute(sql`
    select count(distinct application_no)::int as audience,
           count(distinct application_no) filter (where status = 'DELIVERED')::int as reached,
           count(distinct application_no) filter (where channel = 'WHATSAPP')::int as "viaFallback"
    from notifications.notifications where kind = ${kind} and ref = ${ref}`);
  const reachedBy = await db.execute(sql`
    select count(*)::int as n from (
      select application_no from notifications.notifications where kind = ${kind} and ref = ${ref}
      group by application_no having bool_or(status = 'DELIVERED')) x`);
  res.json({ ...(r.rows[0] as any), reachedCandidates: (reachedBy.rows[0] as any).n });
});

app.get('/admin/notifications/candidate/:no', requireRole('admin'), async (req, res) => {
  // contacts.id is the applicant uuid, filled from the RegistrationClosed snapshot; every notification requires a contact.
  const r = await db.execute(sql`
    select n.id, c.id as "applicantId", n.kind, n.ref, n.channel, n.status,
           n.sent_at as "sentAt", n.delivered_at as "deliveredAt"
    from notifications.notifications n left join notifications.contacts c on c.application_no = n.application_no
    where n.application_no = ${String(req.params.no)} order by n.created_at`);
  res.json(r.rows);
});

// At most one message per candidate per channel; none left with all channels exhausted and undelivered.
app.get('/_audit/invariants', requireRole('admin'), async (_req, res) => {
  const check = (rows: any[]) => ({ ok: rows.length === 0, count: rows.length, violations: rows.slice(0, 20) });
  const dup = (await db.execute(sql`
    select application_no as "applicationNo", kind, ref, channel from notifications.notifications group by 1, 2, 3, 4 having count(*) > 1`)).rows;
  const unreachable = (await db.execute(sql`
    select application_no as "applicationNo", kind, ref from notifications.notifications group by 1, 2, 3
    having not bool_or(status = 'DELIVERED') and bool_or(channel = 'WHATSAPP')
       and not bool_or(status in ('QUEUED', 'ENQUEUED', 'SENT'))
    limit 50`)).rows;
  res.json({
    inv9_noDuplicateNotificationPerChannel: check(dup),
    inv9_everyCandidateReachableOnSomeChannel: check(unreachable),
  });
});

startOutboxRelay(db, SCHEMA);
listen(app);
