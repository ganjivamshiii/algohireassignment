import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  chaosPoint,
  clock,
  emit,
  EVENT_TYPES,
  getQueue,
  logger,
  PRIORITY,
  storage,
  type AdmitCardIssuedV1,
  type AdmitCardRevokedV1,
  type Tx,
} from '@ph/common';
import { CARD_CHUNK, CARD_QUEUE, db, PUBLIC_BASE_URL, URGENT_CARD_QUEUE } from './db';
import { renderAdmitCard } from './pdf';
import { admitCards, cardRuns, outbox } from './schema';

/**
 * Admit card issuance. Two paths share one generator:
 *  - bulk: a card run materialises a QUEUED card per seated candidate, split into
 *    chunks that are processed at low priority;
 *  - urgent: single re-issued cards (e.g. after a photo change) at high priority.
 * The admit_cards row is the durable work item: queues are only a trigger, and a
 * periodic sweep re-enqueues anything still QUEUED, so lost jobs self-heal.
 * Invariant: at most one non-REVOKED card per applicant (partial unique index).
 */

/**
 * Creates the run and all its QUEUED card rows in a single INSERT..SELECT, then
 * enqueues one job per chunk. Only candidates without a live card are included,
 * so starting another run is safe and only picks up the gaps.
 */
export async function startCardRun() {
  const runId = randomUUID();
  const now = await clock.now();
  const { total } = await db.transaction(async (tx) => {
    await tx.insert(cardRuns).values({ id: runId, status: 'RUNNING', total: 0, chunks: 0, createdAt: now });
    const res = await tx.execute(sql`
      insert into allocation.admit_cards (id, applicant_id, assignment_id, version, status, run_id, chunk_no, qr_token, created_at)
      select gen_random_uuid(), sa.applicant_id, sa.id,
             coalesce((select max(version) from allocation.admit_cards x where x.applicant_id = sa.applicant_id), 0) + 1,
             'QUEUED', ${runId}, ((row_number() over (order by sa.applicant_id)) - 1) / ${CARD_CHUNK},
             replace(gen_random_uuid()::text, '-', ''), ${now}
      from allocation.seat_assignments sa
      where sa.status = 'ACTIVE'
        and not exists (select 1 from allocation.admit_cards c where c.applicant_id = sa.applicant_id and c.status <> 'REVOKED')`);
    const total = res.rowCount ?? 0;
    const chunks = Math.ceil(total / CARD_CHUNK);
    await tx.update(cardRuns).set({ total, chunks, status: total === 0 ? 'DONE' : 'RUNNING' }).where(eq(cardRuns.id, runId));
    return { total };
  });
  // After commit. If we die before this, sweepCards re-enqueues RUNNING runs older than 2 minutes.
  await enqueueChunks(runId);
  return { runId, total, chunks: Math.ceil(total / CARD_CHUNK) };
}

/** Enqueues only chunks that still have QUEUED cards. `suffix` lets the sweep bypass jobId dedupe of an earlier, lost job. */
export async function enqueueChunks(runId: string, suffix = '') {
  const res = await db.execute(sql`
    select distinct chunk_no from allocation.admit_cards where run_id = ${runId} and status = 'QUEUED' order by chunk_no`);
  const q = getQueue(CARD_QUEUE);
  await q.addBulk(
    (res.rows as { chunk_no: number }[]).map((r) => ({
      name: 'chunk',
      data: { runId, chunkNo: r.chunk_no },
      opts: { jobId: `cards-${runId}-${r.chunk_no}${suffix}`, priority: PRIORITY.bulk },
    })),
  );
  return res.rows.length;
}

/** Generates each still-QUEUED card in the chunk, one tx per card, so a crash only loses the in-flight card. */
export async function processChunk(runId: string, chunkNo: number) {
  const ids = await db.execute(sql`
    select id from allocation.admit_cards where run_id = ${runId} and chunk_no = ${chunkNo} and status = 'QUEUED' order by applicant_id`);
  let made = 0;
  for (const r of ids.rows as { id: string }[]) if ((await generateCard(r.id)) === 'generated') made++;
  await finishRunIfDone(runId);
  return { chunkNo, generated: made, rows: ids.rows.length };
}

/** Conditional single UPDATE: whichever chunk finishes last flips the run to DONE, with no coordination needed. */
async function finishRunIfDone(runId: string) {
  await db.execute(sql`
    update allocation.card_runs set status = 'DONE', finished_at = ${await clock.now()}
    where id = ${runId} and status = 'RUNNING'
      and not exists (select 1 from allocation.admit_cards where run_id = ${runId} and status = 'QUEUED')`);
}

/** Thrown (and retried) when the card row doesn't exist yet from this connection's point of view. */
export class CardNotReady extends Error {}

/**
 * Renders, uploads and marks one card GENERATED, emitting AdmitCardIssued in the
 * same tx. Idempotent: anything not QUEUED is skipped. The PDF key is
 * deterministic per (applicant, version), so a crash after upload but before
 * commit (see the chaos point) just overwrites the same object on retry.
 */
export async function generateCard(cardId: string): Promise<'generated' | 'skipped'> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      select c.id, c.applicant_id, c.version, c.qr_token, c.status,
             k.application_no, k.name, k.dob::text as dob, k.photo_key, k.photo_version, k.pwd, k.needs_scribe,
             s.seat_no, s.ground_floor, ce.id as centre_id, ce.code, ce.name as centre_name, ce.address, sh.id as shift_id, sh.label
      from allocation.admit_cards c
      join allocation.seat_assignments sa on sa.id = c.assignment_id
      join allocation.seats s on s.id = sa.seat_id
      join allocation.centres ce on ce.id = sa.centre_id
      join allocation.shifts sh on sh.id = sa.shift_id
      join allocation.candidates k on k.applicant_id = c.applicant_id
      where c.id = ${cardId}
      for update of c skip locked`);
    // SKIP LOCKED: if a bulk chunk and an urgent job race for the same card, the loser skips
    // instead of blocking and rendering it twice.
    const row = res.rows[0] as any;
    if (!row) {
      const exists = await tx.execute(sql`select status from allocation.admit_cards where id = ${cardId}`);
      if (exists.rows.length === 0) throw new CardNotReady(`card ${cardId} not visible yet`);
      return 'skipped';
    }
    if (row.status !== 'QUEUED') return 'skipped';

    // A missing photo shouldn't block issuance; the card renders without it.
    const photo = row.photo_key ? await storage.get(row.photo_key).catch(() => undefined) : undefined;
    const pdf = await renderAdmitCard({
      applicationNo: row.application_no,
      name: row.name,
      dob: row.dob,
      version: row.version,
      centreCode: row.code,
      centreName: row.centre_name,
      centreAddress: row.address,
      shiftLabel: row.label,
      seatNo: row.seat_no,
      groundFloor: row.ground_floor,
      scribe: row.needs_scribe,
      verifyUrl: `${PUBLIC_BASE_URL}/verify/admit-card/${row.qr_token}`,
      photo,
    });
    const pdfKey = `admit-cards/${row.applicant_id}/v${row.version}.pdf`;
    await storage.put(pdfKey, pdf, 'application/pdf');
    await chaosPoint('admitcard.after_upload');
    await tx
      .update(admitCards)
      .set({ status: 'GENERATED', pdfKey, photoVersion: row.photo_version, generatedAt: await clock.now() })
      .where(eq(admitCards.id, cardId));
    await emit<AdmitCardIssuedV1>(tx, outbox, {
      type: EVENT_TYPES.AdmitCardIssued,
      version: 1,
      aggregateId: row.applicant_id,
      payload: { applicantId: row.applicant_id, cardId, version: row.version, centreId: row.centre_id, shiftId: row.shift_id, reason: row.version === 1 ? 'initial' : 'reissue' },
    });
    return 'generated';
  });
}

/**
 * Revokes the live card and inserts version+1 as QUEUED, inside the caller's tx.
 * Returns the id to generate (caller enqueues after commit). If the live card
 * is still QUEUED it hasn't been rendered yet, so it will pick up the new data
 * anyway and is returned as-is. Revoke-then-insert order keeps the
 * one-live-card-per-applicant index satisfied.
 */
export async function reissueCard(tx: Tx, applicantId: string, reason: string): Promise<string | undefined> {
  const now = await clock.now();
  const [live] = await tx
    .select()
    .from(admitCards)
    .where(and(eq(admitCards.applicantId, applicantId), sql`status <> 'REVOKED'`))
    .for('update');
  if (!live) return undefined;
  if (live.status === 'QUEUED') {
    // Not rendered yet, so no candidate holds it: re-point it at the current seat instead of
    // burning a version. Without this a relocated candidate would get a card for the old centre.
    await tx.execute(sql`
      update allocation.admit_cards set assignment_id = (
        select id from allocation.seat_assignments where applicant_id = ${applicantId} and status = 'ACTIVE')
      where id = ${live.id}`);
    return live.id;
  }
  await tx.update(admitCards).set({ status: 'REVOKED', revokedAt: now, revokeReason: reason }).where(eq(admitCards.id, live.id));
  await emit<AdmitCardRevokedV1>(tx, outbox, {
    type: EVENT_TYPES.AdmitCardRevoked,
    version: 1,
    aggregateId: applicantId,
    payload: { applicantId, cardId: live.id, version: live.version, reason },
  });
  const assignment = await tx.execute(sql`select id from allocation.seat_assignments where applicant_id = ${applicantId} and status = 'ACTIVE'`);
  const newId = randomUUID();
  await tx.insert(admitCards).values({
    id: newId,
    applicantId,
    assignmentId: (assignment.rows[0] as any).id,
    version: live.version + 1,
    status: 'QUEUED',
    qrToken: randomUUID().replaceAll('-', ''),
    createdAt: now,
  });
  return newId;
}

/**
 * Re-renders already-issued cards as a bulk-priority run, as an operator would after fixing
 * the card template. Version and QR token are unchanged, so no card becomes invalid and no
 * message goes out. Used by scenario 5 to create a realistic 19k-card backlog for an urgent
 * reissue to overtake. `exclude` keeps one candidate out so their card can be reissued.
 */
export async function rerenderCards(opts: { limit?: number; exclude?: string[] } = {}) {
  const runId = randomUUID();
  const now = await clock.now();
  const exclude = opts.exclude ?? [];
  const total = await db.transaction(async (tx) => {
    await tx.insert(cardRuns).values({ id: runId, status: 'RUNNING', total: 0, chunks: 0, createdAt: now });
    const res = await tx.execute(sql`
      with pick as (
        select id, row_number() over (order by applicant_id) as rn from allocation.admit_cards
        where status = 'GENERATED' and not (applicant_id = any(${sql.param(exclude)}::uuid[]))
        order by applicant_id limit ${opts.limit ?? 1_000_000})
      update allocation.admit_cards c set status = 'QUEUED', run_id = ${runId}, chunk_no = (p.rn - 1) / ${CARD_CHUNK}
      from pick p where c.id = p.id`);
    const n = res.rowCount ?? 0;
    await tx.update(cardRuns).set({ total: n, chunks: Math.ceil(n / CARD_CHUNK), status: n === 0 ? 'DONE' : 'RUNNING' }).where(eq(cardRuns.id, runId));
    return n;
  });
  await enqueueChunks(runId);
  return { runId, total, chunks: Math.ceil(total / CARD_CHUNK) };
}

export async function enqueueUrgentCard(cardId: string) {
  await getQueue(URGENT_CARD_QUEUE).add('card', { cardId }, { jobId: `card-${cardId}`, priority: PRIORITY.urgent });
}

/**
 * Self-healing pass (every 20s): re-enqueues urgent cards stuck QUEUED > 20s and
 * the remaining chunks of runs RUNNING > 2min. The per-minute bucket in the jobId
 * makes each sweep's job distinct from the possibly-lost original.
 */
export async function sweepCards() {
  const bucket = Math.floor(Date.now() / 60_000);
  const urgent = await db.execute(sql`
    select id from allocation.admit_cards where status = 'QUEUED' and run_id is null
      and created_at < now() - interval '20 seconds' limit 1000`);
  for (const r of urgent.rows as { id: string }[]) {
    await getQueue(URGENT_CARD_QUEUE).add('card', { cardId: r.id }, { jobId: `card-${r.id}-s${bucket}`, priority: PRIORITY.urgent });
  }
  const runs = await db.execute(sql`select id from allocation.card_runs where status = 'RUNNING' and created_at < now() - interval '2 minutes'`);
  let chunks = 0;
  for (const r of runs.rows as { id: string }[]) chunks += await enqueueChunks(r.id, `-s${bucket}`);
  if (urgent.rows.length || chunks) logger.info({ urgent: urgent.rows.length, chunks }, 'card sweep re-enqueued work');
  return { urgent: urgent.rows.length, chunks };
}

/** Candidate-facing status of their latest card, including a queue position estimate for bulk runs. Download URL is short-lived. */
export async function cardStatus(applicantId: string) {
  const res = await db.execute(sql`
    select id, version, status, run_id, chunk_no, pdf_key, qr_token, generated_at, revoke_reason
    from allocation.admit_cards where applicant_id = ${applicantId} order by version desc limit 1`);
  const c = res.rows[0] as any;
  if (!c) return { state: 'NOT_SCHEDULED' as const };
  if (c.status === 'GENERATED') {
    return { state: 'READY' as const, version: c.version, generatedAt: c.generated_at, verifyToken: c.qr_token, downloadUrl: await storage.signedUrl(c.pdf_key) };
  }
  if (c.status === 'QUEUED' && c.run_id) {
    const ahead = await db.execute(sql`
      select count(*)::int as n from allocation.admit_cards where run_id = ${c.run_id} and status = 'QUEUED' and chunk_no < ${c.chunk_no}`);
    return { state: 'QUEUED' as const, version: c.version, cardsAhead: (ahead.rows[0] as any).n };
  }
  if (c.status === 'QUEUED') return { state: 'QUEUED' as const, version: c.version, cardsAhead: 0, priority: 'urgent' };
  return { state: 'REVOKED' as const, version: c.version, reason: c.revoke_reason };
}
