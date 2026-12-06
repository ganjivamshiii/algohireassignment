import { sql } from 'drizzle-orm';
import { bigserial, index, integer, jsonb, text, timestamp, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import { clock } from './clock';
import { eventQueueName, SUBSCRIPTIONS } from './contracts';
import type { Db, Tx } from './db';
import { env } from './env';
import { makeEnvelope, type EventEnvelope } from './events';
import { logger } from './logger';
import { getQueue } from './queues';
import { currentTraceId, newTraceId, withTrace } from './trace';
import { keyedEntity } from './entity';

// Event and business change commit in one transaction (emit); a relay later fans rows out to subscriber queues.
// Consumer inbox dedupe turns at-least-once delivery into effectively-once handling.

// Both tables use the event's own uuid as `id` (one identity per event); `seq` only fixes the relay's publish order.
export function outboxTables(schema: PgSchema) {
  const outbox = schema.table(
    'outbox',
    keyedEntity({
      id: uuid('id').primaryKey(),
      seq: bigserial('seq', { mode: 'number' }).notNull().unique(),
      type: text('type').notNull(),
      version: integer('version').notNull(),
      aggregateId: text('aggregate_id').notNull(),
      payload: jsonb('payload').notNull(),
      traceId: text('trace_id').notNull(),
      occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
      publishedAt: timestamp('published_at', { withTimezone: true }),
  }),
    // Partial index keeps the relay's "unpublished" scan cheap no matter how large the history grows.
    (t) => [index('outbox_unpublished_idx').on(t.seq).where(sql`published_at is null`), index('outbox_type_idx').on(t.type, t.seq)],
  );
  const inbox = schema.table('inbox', keyedEntity({
    id: uuid('id').primaryKey(),
    type: text('type').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
}));
  return { outbox, inbox };
}

type OutboxTable = ReturnType<typeof outboxTables>['outbox'];

// Must use the same tx as the business write: nothing goes to Redis here, so a rollback discards the event too.
export async function emit<P>(
  tx: Tx | Db,
  outbox: OutboxTable,
  e: { type: string; version: number; aggregateId: string; payload: P },
): Promise<EventEnvelope<P>> {
  const envelope = makeEnvelope({
    ...e,
    producer: env.service,
    occurredAt: await clock.now(),
    traceId: currentTraceId() ?? newTraceId(),
  });
  await tx.insert(outbox).values({
    id: envelope.eventId,
    type: envelope.type,
    version: envelope.version,
    aggregateId: envelope.aggregateId,
    payload: envelope.payload as object,
    traceId: envelope.traceId,
    occurredAt: new Date(envelope.occurredAt),
  });
  return envelope;
}

// Safe to repeat: the consumer's inbox drops eventIds it already applied.
export async function replayOutbox(db: Db, schema: string, service: string, types: string[]) {
  const res = await db.execute(
    sql`select id, type, version, aggregate_id, payload, trace_id, occurred_at from ${sql.raw(`"${schema}".outbox`)}
        where type = any(${sql.param(types)}::text[]) order by seq`,
  );
  const q = getQueue(eventQueueName(service));
  for (const r of res.rows as any[]) {
    const envelope: EventEnvelope = {
      eventId: r.id,
      type: r.type,
      version: r.version,
      producer: schema,
      aggregateId: r.aggregate_id,
      occurredAt: new Date(r.occurred_at).toISOString(),
      traceId: r.trace_id,
      payload: r.payload,
    };
    // Timestamp suffix defeats BullMQ's jobId dedupe so the replay is actually enqueued.
    await q.add(r.type, envelope, { jobId: `${r.id}__${service}__replay${Date.now()}` });
  }
  return res.rows.length;
}

// At-least-once: a crash after enqueue but before commit re-sends rows; deterministic jobIds and the consumer inbox
// absorb duplicates, and SKIP LOCKED lets several relays run concurrently.
export function startOutboxRelay(db: Db, schema: string, intervalMs = 200): () => void {
  let stopped = false;
  const tick = async (): Promise<number> => {
    return db.transaction(async (tx) => {
      // Row locks are held until the transaction ends; SKIP LOCKED lets parallel relays take disjoint batches.
      const res = await tx.execute(
        sql.raw(
          `select id, type, version, aggregate_id, payload, trace_id, occurred_at
           from "${schema}".outbox where published_at is null order by seq limit 500 for update skip locked`,
        ),
      );
      const rows = res.rows as any[];
      if (rows.length === 0) return 0;
      for (const r of rows) {
        const envelope: EventEnvelope = {
          eventId: r.id,
          type: r.type,
          version: r.version,
          producer: schema,
          aggregateId: r.aggregate_id,
          occurredAt: new Date(r.occurred_at).toISOString(),
          traceId: r.trace_id,
          payload: r.payload,
        };
        const subscribers = SUBSCRIPTIONS[r.type] ?? [];
        await Promise.all(
          subscribers.map((s) =>
            withTrace(envelope.traceId, () =>
              getQueue(eventQueueName(s)).add(r.type, { ...envelope }, { jobId: `${r.id}__${s}` }),
            ),
          ),
        );
      }
      await tx.execute(
        sql`update ${sql.raw(`"${schema}".outbox`)} set published_at = clock_timestamp() where id = any(${sql.param(rows.map((r) => r.id))}::uuid[])`,
      );
      return rows.length;
    });
  };
  const loop = async () => {
    while (!stopped) {
      try {
        const n = await tick();
        // Only sleep when idle so a backlog drains at full speed.
        if (n === 0) await new Promise((r) => setTimeout(r, intervalMs));
      } catch (err) {
        logger.error({ err: (err as Error).message }, 'outbox relay error');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };
  void loop();
  return () => {
    stopped = true;
  };
}
