import { randomUUID } from 'node:crypto';

/**
 * Wire format for every integration event. The envelope is stable across
 * services; only `payload` varies by `type` + `version`.
 */

/** `eventId` is the idempotency key used by consumer inboxes; `aggregateId` identifies the entity the event is about. */
export interface EventEnvelope<P = Record<string, unknown>> {
  eventId: string;
  type: string;
  version: number;
  producer: string;
  aggregateId: string;
  occurredAt: string;
  traceId: string;
  payload: P;
}

/** Assigns a fresh eventId; call once per logical event, never on retry. */
export function makeEnvelope<P>(e: {
  type: string;
  version: number;
  producer: string;
  aggregateId: string;
  occurredAt: Date;
  traceId: string;
  payload: P;
}): EventEnvelope<P> {
  return { eventId: randomUUID(), ...e, occurredAt: e.occurredAt.toISOString() };
}
