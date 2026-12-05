import { and, eq } from 'drizzle-orm';
import { EVENT_TYPES, type EventHandler, type ObjectionUpheldV1 } from '@ph/common';
import { requestRefund } from './payments';
import { payments } from './schema';

/**
 * Registration's inbound event handlers. Currently: refund the objection fee
 * when scoring upholds an objection.
 */

/**
 * Refund ids created inside a handler's tx, drained by the worker on job
 * completion (i.e. after commit) so we never enqueue a refund whose row rolled
 * back. If the process dies before draining, payments.sweep picks them up.
 */
export const afterCommit: string[] = [];

export const handlers: Record<string, EventHandler> = {
  [EVENT_TYPES.ObjectionUpheld]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as ObjectionUpheldV1;
      const [pay] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.id, p.paymentId), eq(payments.purpose, `OBJECTION:${p.objectionId}`), eq(payments.status, 'SUCCESS')));
      // Throw (not ignore) so the job retries: the payment may simply not be SUCCESS yet, and a
      // persistent miss ends in the DLQ with an alert rather than a silently lost refund.
      if (!pay) throw new Error(`objection payment ${p.paymentId} not found or not successful`);
      afterCommit.push(await requestRefund(tx, pay.id, pay.amount, `objection ${p.objectionId} upheld`));
    },
  },
};
