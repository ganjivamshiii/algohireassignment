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
import { baseEntity, entity, publicUid } from './entity';

/**
 * Transactional outbox + inbox shared by every service.
 *
 * Producers write events into their own schema's `outbox` table inside the same
 * transaction as the business change (`emit`), so a state change and its event
 * either both commit or neither does. A relay loop (`startOutboxRelay`) later
 * fans committed rows out to each subscriber's BullMQ queue. Consumers dedupe
 * on the `inbox` table (see consumer.ts), giving effectively-once handling on
 * top of at-least-once delivery.
 */

/**
 * Builds the per-service `outbox` and `inbox` tables inside the given Postgres schema.
 * outbox: one row per emitted event; `id` is a bigserial so relay order == commit-ish insert order.
 * inbox: one row per consumed eventId; the unique constraint is the dedupe key.
 */
export function outboxTables(schema: PgSchema) {
  const outbox = schema.table(
    'outbox',
    {
      id: bigserial('id', { mode: 'number' }).primaryKey(),
      eventId: uuid('event_id').notNull().unique(),
      type: text('type').notNull(),
      version: integer('version').notNull(),
      aggregateId: text('aggregate_id').notNull(),
      payload: jsonb('payload').notNull(),
      traceId: text('trace_id').notNull(),
      occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
      publishedAt: timestamp('published_at', { withTimezone: true }),
    ...publicUid(),
    ...baseEntity(),
  },
    // Partial index keeps the relay's "unpublished" scan cheap no matter how large the history grows.
    (t) => [index('outbox_unpublished_idx').on(t.id).where(sql`published_at is null`), index('outbox_type_idx').on(t.type, t.id)],
  );
  const inbox = schema.table('inbox', {
    eventId: uuid('event_id').notNull().unique(),
    type: text('type').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  ...entity(),
});
  return { outbox, inbox };
}

type OutboxTable = ReturnType<typeof outboxTables>['outbox'];

/**
 * Records an event in the outbox. Must be called with the same `tx` as the
 * business write it describes; nothing is sent to Redis here, so a rollback
 * discards the event too. Inherits the ambient trace id so the event can be
 * correlated with the request that caused it.
 */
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
    eventId: envelope.eventId,
    type: envelope.type,
    version: envelope.version,
    aggregateId: envelope.aggregateId,
    payload: envelope.payload as object,
    traceId: envelope.traceId,
    occurredAt: new Date(envelope.occurredAt),
  });
  return envelope;
}

/**
 * Operator tool: re-enqueues every historical outbox event of the given types
 * to a single subscriber, e.g. to rebuild a downstream read model. Safe to run
 * repeatedly because the consumer's inbox drops eventIds it has already applied.
 */
export async function replayOutbox(db: Db, schema: string, service: string, types: string[]) {
  const res = await db.execute(
    sql`select event_id, type, version, aggregate_id, payload, trace_id, occurred_at from ${sql.raw(`"${schema}".outbox`)}
        where type = any(${sql.param(types)}::text[]) order by id`,
  );
  const q = getQueue(eventQueueName(service));
  for (const r of res.rows as any[]) {
    const envelope: EventEnvelope = {
      eventId: r.event_id,
      type: r.type,
      version: r.version,
      producer: schema,
      aggregateId: r.aggregate_id,
      occurredAt: new Date(r.occurred_at).toISOString(),
      traceId: r.trace_id,
      payload: r.payload,
    };
    // Timestamp suffix defeats BullMQ's jobId dedupe so the replay is actually enqueued.
    await q.add(r.type, envelope, { jobId: `${r.event_id}__${service}__replay${Date.now()}` });
  }
  return res.rows.length;
}

/**
 * Background loop that publishes unpublished outbox rows to every subscriber
 * queue listed in SUBSCRIPTIONS, then stamps `published_at`. Returns a stop fn.
 *
 * Guarantees: at-least-once. If the process dies after enqueueing but before
 * the update commits, the rows are re-sent on restart; the deterministic
 * jobId (`eventId__subscriber`) lets BullMQ drop the duplicate, and the
 * consumer inbox catches anything that slips through. Multiple relay
 * instances can run concurrently thanks to SKIP LOCKED.
 */
export function startOutboxRelay(db: Db, schema: string, intervalMs = 200): () => void {
  let stopped = false;
  const tick = async (): Promise<number> => {
    return db.transaction(async (tx) => {
      // Row locks are held until the transaction ends; SKIP LOCKED lets parallel relays take disjoint batches.
      const res = await tx.execute(
        sql.raw(
          `select id, event_id, type, version, aggregate_id, payload, trace_id, occurred_at
           from "${schema}".outbox where published_at is null order by id limit 500 for update skip locked`,
        ),
      );
      const rows = res.rows as any[];
      if (rows.length === 0) return 0;
      for (const r of rows) {
        const envelope: EventEnvelope = {
          eventId: r.event_id,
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
              getQueue(eventQueueName(s)).add(r.type, { ...envelope }, { jobId: `${r.event_id}__${s}` }),
            ),
          ),
        );
      }
      await tx.execute(
        sql.raw(`update "${schema}".outbox set published_at = now() where id = any(array[${rows.map((r) => Number(r.id)).join(',')}]::bigint[])`),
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
