import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { clock, emit, EVENT_TYPES, HttpError, OPTIONS, QUESTIONS, type ObjectionUpheldV1, type Tx } from '@ph/common';
import { db } from './db';
import { latestKey } from './keys';
import { objectionDecisions, objections, outbox, sheets } from './schema';

/**
 * Candidate objections to the provisional answer key.
 *
 * Lifecycle: PENDING_PAYMENT -> SUBMITTED (fee paid, via FeePaid event) ->
 * UPHELD | REJECTED. Experts decide per (shift, question), not per objection: one
 * decision resolves every objection on that question, including ones paid later.
 * Upheld objections emit ObjectionUpheld so registration refunds the fee.
 */

/** Idempotent per (candidate, shift, question): a repeat filing returns the existing objection. Only allowed while the key is PROVISIONAL. */
export async function fileObjection(applicantId: string, applicationNo: string, q: number, claimedAnswer: string) {
  const [sheet] = await db.select().from(sheets).where(eq(sheets.applicationNo, applicationNo));
  if (!sheet) throw new HttpError(409, 'no answer sheet on record for this candidate');
  if (!Number.isInteger(q) || q < 1 || q > QUESTIONS) throw new HttpError(400, 'bad question number');
  if (!OPTIONS.includes(claimedAnswer as any)) throw new HttpError(400, 'claimedAnswer must be A-D');
  const key = await latestKey(sheet.shiftId);
  if (key?.status !== 'PROVISIONAL') throw new HttpError(409, 'objection window is closed');
  const id = randomUUID();
  const inserted = await db
    .insert(objections)
    .values({ id, applicantId, applicationNo, shiftId: sheet.shiftId, q, claimedAnswer, status: 'PENDING_PAYMENT', createdAt: await clock.now() })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return inserted[0];
  const [existing] = await db
    .select()
    .from(objections)
    .where(and(eq(objections.applicationNo, applicationNo), eq(objections.shiftId, sheet.shiftId), eq(objections.q, q)));
  return existing!;
}

/**
 * Called from the FeePaid consumer. If the question was already decided, the
 * decision is applied straight away so late payers get the same outcome (and
 * refund) as everyone else.
 */
export async function markPaid(tx: Tx, objectionId: string, paymentId: string) {
  const [o] = await tx.select().from(objections).where(eq(objections.id, objectionId)).for('update');
  if (!o || o.status !== 'PENDING_PAYMENT') return;
  await tx.update(objections).set({ status: 'SUBMITTED', paymentId }).where(eq(objections.id, objectionId));
  const [d] = await tx.select().from(objectionDecisions).where(and(eq(objectionDecisions.shiftId, o.shiftId), eq(objectionDecisions.q, o.q)));
  if (d) await applyDecision(tx, o.shiftId, o.q, d.decision);
}

/** Records the single expert decision for a question (unique per shift+q) and applies it to all SUBMITTED objections. */
export async function decide(shiftId: number, q: number, decision: 'UPHELD' | 'REJECTED', by: string, accepted?: string[], dropped = false) {
  return db.transaction(async (tx) => {
    const key = await latestKey(shiftId, tx);
    if (key?.status !== 'PROVISIONAL') throw new HttpError(409, 'final key already published for this shift');
    const ins = await tx
      .insert(objectionDecisions)
      .values({ shiftId, q, decision, accepted: accepted ?? null, dropped, decidedBy: by, decidedAt: await clock.now() })
      .onConflictDoNothing()
      .returning();
    if (!ins[0]) throw new HttpError(409, 'this question has already been decided');
    return applyDecision(tx, shiftId, q, decision);
  });
}

/** Only SUBMITTED objections are affected: unpaid ones stay PENDING_PAYMENT and pick up the decision in markPaid. */
async function applyDecision(tx: Tx, shiftId: number, q: number, decision: string) {
  const now = await clock.now();
  const updated = await tx
    .update(objections)
    .set({ status: decision, decidedAt: now })
    .where(and(eq(objections.shiftId, shiftId), eq(objections.q, q), eq(objections.status, 'SUBMITTED')))
    .returning();
  if (decision === 'UPHELD') {
    for (const o of updated) {
      await emit<ObjectionUpheldV1>(tx, outbox, {
        type: EVENT_TYPES.ObjectionUpheld,
        version: 1,
        aggregateId: o.id,
        payload: { objectionId: o.id, applicantId: o.applicantId, paymentId: o.paymentId!, shiftId, q },
      });
    }
  }
  return { decided: updated.length, decision };
}

/** Upheld decisions in the shape publishFinalKeys expects, so the final key reflects every upheld objection. */
export async function decisionsAsKeyChanges() {
  const rows = await db.select().from(objectionDecisions).where(eq(objectionDecisions.decision, 'UPHELD'));
  const changes: Record<string, { q: number; accepted?: string[]; dropped?: boolean }[]> = {};
  for (const d of rows) (changes[String(d.shiftId)] ??= []).push({ q: d.q, accepted: d.accepted ?? undefined, dropped: d.dropped });
  return changes;
}

export async function objectionSummary() {
  const r = await db.execute(sql`select status, count(*)::int as n from scoring.objections group by status`);
  return Object.fromEntries((r.rows as any[]).map((x) => [x.status, x.n]));
}
