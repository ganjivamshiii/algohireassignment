import { EVENT_TYPES, type EventHandler, type FeePaidV1 } from '@ph/common';
import { markPaid } from './objections';

/** Scoring's inbound events: an objection fee payment moves the objection to SUBMITTED. Other fee types are ignored. */
export const handlers: Record<string, EventHandler> = {
  [EVENT_TYPES.FeePaid]: {
    // Deliberately still on v1 while registration may publish v2 (scenario 17): the registered
    // downcaster hands this handler the v1 shape, so producer and consumer upgrade independently.
    version: 1,
    async handle(event, tx) {
      const p = event.payload as FeePaidV1;
      if (!p.purpose?.startsWith('OBJECTION:')) return;
      await markPaid(tx, p.purpose.slice('OBJECTION:'.length), p.paymentId);
    },
  },
};
