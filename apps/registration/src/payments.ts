import { randomUUID } from 'node:crypto';
import { and, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import {
  clock,
  emit,
  EVENT_TYPES,
  getQueue,
  HttpError,
  logger,
  raiseAlert,
  type FeePaidV1,
  publishVersion,
  upcast,
  type RefundIssuedV1,
  type Tx,
} from '@ph/common';
import { config, db } from './db';
import { gateway } from './gateway';
import { applicants, outbox, payments, paymentSignals, refunds } from './schema';

/**
 * Payment state machine for registration fees and other purposes.
 *
 * Status flow: CREATED -> PENDING -> SUCCESS | FAILED, plus SUPERSEDED (another
 * attempt for the same purpose won) and DUPLICATE (a second capture after one
 * already succeeded, which is auto-refunded). Signals from three sources
 * (gateway callback, status-query reconciliation, cancel-on-expiry) all funnel
 * through `applySignal`, which is idempotent and serialised per applicant.
 *
 * Invariant protected: at most one SUCCESS payment per (applicant, purpose),
 * and every money capture beyond that is refunded.
 */

export const REFUND_QUEUE = 'payments.refunds';

type Outcome = 'SUCCESS' | 'FAILED' | 'PENDING';
const OPEN = ['CREATED', 'PENDING'] as const;

/**
 * Idempotent "pay now": returns the applicant's open payment for this purpose if
 * one exists, otherwise creates one. Locking the applicant row serialises
 * concurrent clicks so they can't each create a payment (the partial unique
 * index payments_one_live_per_purpose is the DB-level backstop).
 *
 * The gateway call happens OUTSIDE the transaction (never hold DB locks across
 * network I/O). If it fails or times out we don't know whether the order exists
 * upstream, so we schedule a reconcile instead of failing the payment.
 */
export async function startPayment(applicantId: string, purpose: string, amount: number) {
  const now = await clock.now();
  const { payment, created } = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(applicants).where(eq(applicants.id, applicantId)).for('update');
    if (!a) throw new HttpError(404, 'applicant not found');
    if (purpose === 'EXAM_FEE' && a.feeStatus !== 'UNPAID') {
      throw new HttpError(409, 'fee already settled', { error: 'fee_already_settled', feeStatus: a.feeStatus });
    }
    const [existing] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.applicantId, applicantId), eq(payments.purpose, purpose), inArray(payments.status, [...OPEN, 'SUCCESS'])));
    if (existing?.status === 'SUCCESS') throw new HttpError(409, 'already paid', { error: 'already_paid', paymentId: existing.id });
    if (existing) return { payment: existing, created: false };
    const [p] = await tx
      .insert(payments)
      .values({ id: randomUUID(), applicantId, purpose, amount, status: 'CREATED', createdAt: now, lastModifiedAt: now })
      .returning();
    return { payment: p!, created: true };
  });

  let payUrl: string | undefined;
  try {
    const res = await gateway.createOrder(payment.id, payment.amount, { applicantId, purpose });
    if (res.status >= 300) throw new Error(`gateway ${res.status}`);
    payUrl = res.body.payUrl;
    // Guarded on CREATED: a fast callback may already have moved it to SUCCESS/FAILED.
    await db
      .update(payments)
      .set({ status: 'PENDING', lastModifiedAt: await clock.now() })
      .where(and(eq(payments.id, payment.id), eq(payments.status, 'CREATED')));
  } catch (err) {
    logger.warn({ paymentId: payment.id, err: (err as Error).message }, 'gateway createOrder failed or timed out');
    await getQueue('payments.reconcile').add('reconcile', { paymentId: payment.id }, { delay: 30_000, jobId: `rec-${payment.id}-${Date.now()}` });
  }
  const [fresh] = await db.select().from(payments).where(eq(payments.id, payment.id));
  return { payment: fresh!, created, payUrl: payUrl ?? `${config.gatewayUrl}/orders/${payment.id}/pay` };
}

/**
 * Applies one outcome signal to a payment. Every signal is logged to
 * payment_signals (applied or not) for audit. Rules:
 *  - PENDING is informational only.
 *  - SUCCESS is terminal: a later FAILED is ignored and alerted, never applied.
 *  - First SUCCESS for (applicant, purpose) supersedes other open attempts,
 *    marks the fee PAID and emits FeePaid via the outbox, all in one tx.
 *  - A SUCCESS when another payment already succeeded becomes DUPLICATE + refund.
 * Safe to call any number of times with the same signal.
 */
export async function applySignal(s: {
  paymentId: string;
  outcome: Outcome;
  source: 'callback' | 'status_query' | 'cancel';
  txnId?: string;
  raw?: unknown;
}) {
  const result = await db.transaction(async (tx) => {
    const now = await clock.now();
    const [head] = await tx.select({ applicantId: payments.applicantId }).from(payments).where(eq(payments.id, s.paymentId));
    if (!head) {
      await logSignal(tx, s, false, 'unknown payment', now);
      return { result: 'unknown_payment' as const };
    }
    // Lock applicant first, then payment: same order as startPayment, so concurrent signals for
    // sibling payments of one applicant serialise here and can't both become SUCCESS.
    await tx.select({ id: applicants.id }).from(applicants).where(eq(applicants.id, head.applicantId)).for('update');
    const [p] = await tx.select().from(payments).where(eq(payments.id, s.paymentId)).for('update');
    const cur = p!;

    if (s.outcome === 'PENDING') {
      await logSignal(tx, s, false, 'still pending', now);
      return { result: 'noop' as const, status: cur.status };
    }
    if (cur.status === 'SUCCESS' || cur.status === 'DUPLICATE') {
      const conflict = s.outcome === 'FAILED';
      await logSignal(tx, s, false, conflict ? 'FAILED after SUCCESS ignored' : 'repeat success ignored', now);
      if (conflict) await raiseAlert('payment.conflicting_signal', `payment ${cur.id} reported FAILED after SUCCESS`, { source: s.source });
      return { result: 'noop' as const, status: cur.status };
    }
    if (s.outcome === 'FAILED') {
      if (cur.status === 'CREATED' || cur.status === 'PENDING') {
        await tx.update(payments).set({ status: 'FAILED', lastModifiedAt: now }).where(eq(payments.id, cur.id));
        await logSignal(tx, s, true, 'marked FAILED', now);
        return { result: 'failed' as const, status: 'FAILED' };
      }
      await logSignal(tx, s, false, `already ${cur.status}`, now);
      return { result: 'noop' as const, status: cur.status };
    }

    // SUCCESS path. A different payment already succeeded => money was taken twice.
    const [other] = await tx
      .select()
      .from(payments)
      .where(
        and(eq(payments.applicantId, cur.applicantId), eq(payments.purpose, cur.purpose), eq(payments.status, 'SUCCESS'), ne(payments.id, cur.id)),
      );
    if (other) {
      await tx.update(payments).set({ status: 'DUPLICATE', gatewayTxnId: s.txnId, lastModifiedAt: now }).where(eq(payments.id, cur.id));
      const refundId = await requestRefund(tx, cur.id, cur.amount, `duplicate charge; fee already paid by ${other.id}`);
      await logSignal(tx, s, true, 'duplicate capture -> refund', now);
      return { result: 'duplicate_refunded' as const, status: 'DUPLICATE', refundId };
    }
    // Reaching here means cur may be a FAILED/expired attempt that was captured late. Retire any
    // open sibling FIRST: the payments_one_live_per_purpose partial unique index would otherwise
    // reject cur becoming SUCCESS alongside a live CREATED/PENDING row.
    await tx
      .update(payments)
      .set({ status: 'SUPERSEDED', lastModifiedAt: now })
      .where(
        and(eq(payments.applicantId, cur.applicantId), eq(payments.purpose, cur.purpose), inArray(payments.status, [...OPEN]), ne(payments.id, cur.id)),
      );
    await tx.update(payments).set({ status: 'SUCCESS', gatewayTxnId: s.txnId, lastModifiedAt: now }).where(eq(payments.id, cur.id));
    if (cur.purpose === 'EXAM_FEE') {
      await tx.update(applicants).set({ feeStatus: 'PAID' }).where(eq(applicants.id, cur.applicantId));
    }
    // During a contract rollout the published version is switched at runtime; consumers on
    // either version keep working through the registered up/downcasters.
    const v1: FeePaidV1 = { applicantId: cur.applicantId, paymentId: cur.id, amount: cur.amount, purpose: cur.purpose };
    const version = await publishVersion(EVENT_TYPES.FeePaid, 1);
    await emit(tx, outbox, {
      type: EVENT_TYPES.FeePaid,
      version,
      aggregateId: cur.applicantId,
      payload: version === 2 ? upcast({ type: EVENT_TYPES.FeePaid, version: 1, payload: v1 } as any, 2).payload : v1,
    });
    await logSignal(tx, s, true, 'marked SUCCESS', now);
    return { result: 'success' as const, status: 'SUCCESS' };
  });
  // Enqueue only after commit. If we crash before this line, sweep() finds the REQUESTED refund.
  if ('refundId' in result && result.refundId) await enqueueRefund(result.refundId);
  return result;
}

async function logSignal(tx: Tx, s: Parameters<typeof applySignal>[0], applied: boolean, note: string, now: Date) {
  await tx.insert(paymentSignals).values({
    paymentId: s.paymentId,
    source: s.source,
    outcome: s.outcome,
    applied,
    note,
    raw: (s.raw ?? null) as any,
    receivedAt: now,
  });
}

/**
 * Records a refund intent inside the caller's tx. Unique on payment_id, so a
 * payment can be refunded at most once; repeat calls return the existing id.
 */
export async function requestRefund(tx: Tx, paymentId: string, amount: number, reason: string): Promise<string> {
  const id = randomUUID();
  const inserted = await tx
    .insert(refunds)
    .values({ id, paymentId, amount, reason, status: 'REQUESTED', createdAt: await clock.now() })
    .onConflictDoNothing({ target: refunds.paymentId })
    .returning({ id: refunds.id });
  if (inserted[0]) return inserted[0].id;
  const [existing] = await tx.select({ id: refunds.id }).from(refunds).where(eq(refunds.paymentId, paymentId));
  return existing!.id;
}

/** jobId keyed on refundId so repeated enqueues (sweeps, retries) collapse to one job. */
export async function enqueueRefund(refundId: string) {
  await getQueue(REFUND_QUEUE).add('refund', { refundId }, { jobId: `refund-${refundId}` });
}

/**
 * Calls the gateway, then marks the refund DONE and emits RefundIssued.
 * Relies on the gateway treating refundId as an idempotency key: a crash after
 * the gateway call but before commit just re-sends the same refund. The
 * REQUESTED->DONE conditional update ensures the event is emitted once.
 */
export async function executeRefund(refundId: string) {
  const [r] = await db.select().from(refunds).where(eq(refunds.id, refundId));
  if (!r || r.status === 'DONE') return 'noop';
  const res = await gateway.refund(r.id, r.paymentId, r.amount);
  if (res.status >= 300) throw new Error(`gateway refund ${res.status}`);
  await db.transaction(async (tx) => {
    const done = await tx
      .update(refunds)
      .set({ status: 'DONE', gatewayRefundId: res.body.refundId, completedAt: await clock.now() })
      .where(and(eq(refunds.id, r.id), eq(refunds.status, 'REQUESTED')))
      .returning({ id: refunds.id });
    if (!done[0]) return;
    const [p] = await tx.select().from(payments).where(eq(payments.id, r.paymentId));
    await emit<RefundIssuedV1>(tx, outbox, {
      type: EVENT_TYPES.RefundIssued,
      version: 1,
      aggregateId: p!.applicantId,
      payload: { refundId: r.id, paymentId: r.paymentId, applicantId: p!.applicantId, purpose: p!.purpose, amount: r.amount },
    });
  });
  return 'done';
}

/**
 * Pull-based recovery for lost/late callbacks: asks the gateway for the truth.
 * 404 means the order never reached the gateway, so it is safe to fail. Orders
 * older than the TTL are cancelled; the cancel response is authoritative because
 * the gateway may report the order captured in the meantime (then it's SUCCESS).
 */
export async function reconcile(paymentId: string) {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p || !(OPEN as readonly string[]).includes(p.status)) return 'final';
  const res = await gateway.status(p.id);
  if (res.status === 404) {
    return (await applySignal({ paymentId, outcome: 'FAILED', source: 'status_query', raw: { notFound: true } })).result;
  }
  if (res.status >= 300) throw new Error(`gateway status ${res.status}`);
  const st = res.body.status;
  if (st === 'SUCCESS') return (await applySignal({ paymentId, outcome: 'SUCCESS', source: 'status_query', txnId: res.body.txnId, raw: res.body })).result;
  if (st === 'FAILED' || st === 'CANCELLED') return (await applySignal({ paymentId, outcome: 'FAILED', source: 'status_query', raw: res.body })).result;

  const age = (await clock.now()).getTime() - p.createdAt.getTime();
  if (age > config.orderTtlMs) {
    const c = await gateway.cancel(p.id);
    const outcome: Outcome = c.body?.status === 'SUCCESS' ? 'SUCCESS' : c.body?.status === 'CANCELLED' ? 'FAILED' : 'PENDING';
    return (await applySignal({ paymentId, outcome, source: 'cancel', txnId: c.body?.txnId, raw: c.body })).result;
  }
  return 'pending';
}

/**
 * Periodic safety net: re-queues reconcile for open payments that have been
 * quiet too long, and re-queues any refund still REQUESTED (e.g. lost enqueue).
 */
export async function sweep() {
  const now = await clock.now();
  const stale = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(inArray(payments.status, [...OPEN]), lt(payments.lastModifiedAt, new Date(now.getTime() - config.reconcileAfterMs))))
    .limit(1000);
  // 30s bucket in the jobId: dedupes overlapping sweeps but still allows a fresh attempt next window.
  const bucket = Math.floor(Date.now() / 30_000);
  for (const p of stale) await getQueue('payments.reconcile').add('reconcile', { paymentId: p.id }, { jobId: `rec-${p.id}-${bucket}` });
  const pending = await db.select({ id: refunds.id }).from(refunds).where(eq(refunds.status, 'REQUESTED')).limit(1000);
  for (const r of pending) await enqueueRefund(r.id);
  return { reconcile: stale.length, refunds: pending.length };
}

/** Invariant checks over the payments ledger, used by ops and the scenario runner. Each returns up to 20 violators. */
export async function auditPayments() {
  const multiPaid = await db.execute(sql`
    select applicant_id, purpose, count(*)::int as n from registration.payments
    where status = 'SUCCESS' group by 1,2 having count(*) > 1`);
  const dupWithoutRefund = await db.execute(sql`
    select p.id from registration.payments p left join registration.refunds r on r.payment_id = p.id
    where p.status = 'DUPLICATE' and r.id is null`);
  const paidWithoutPayment = await db.execute(sql`
    select a.id from registration.applicants a
    where a.fee_status = 'PAID' and not exists (
      select 1 from registration.payments p where p.applicant_id = a.id and p.purpose = 'EXAM_FEE' and p.status = 'SUCCESS')`);
  return {
    oneSuccessPerPurpose: { ok: multiPaid.rows.length === 0, count: multiPaid.rows.length, violations: multiPaid.rows.slice(0, 20) },
    everyDuplicateRefunded: { ok: dupWithoutRefund.rows.length === 0, count: dupWithoutRefund.rows.length, violations: dupWithoutRefund.rows.slice(0, 20) },
    paidMatchesPayment: { ok: paidWithoutPayment.rows.length === 0, count: paidWithoutPayment.rows.length, violations: paidWithoutPayment.rows.slice(0, 20) },
  };
}
