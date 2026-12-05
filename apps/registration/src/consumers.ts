import { and, eq } from 'drizzle-orm';
import { EVENT_TYPES, type EventHandler, type ObjectionUpheldV1 } from '@ph/common';
import { requestRefund } from './payments';
import { payments } from './schema';


// Drained by the worker after job completion (post-commit) so a rolled-back refund is never enqueued;
// payments.sweep covers a crash before draining.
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
