import { randomUUID } from 'node:crypto';

// The envelope is stable across services; only `payload` varies by type + version.

// eventId is the consumer-inbox idempotency key; aggregateId is the entity the event is about.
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

// Call once per logical event, never on retry, or the inbox cannot dedupe.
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
