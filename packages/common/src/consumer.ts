import { sql } from 'drizzle-orm';
import { eventQueueName, upcast } from './contracts';
import type { Db, Tx } from './db';
import type { EventEnvelope } from './events';
import { logger } from './logger';
import { startWorker } from './queues';

/**
 * Generic event consumer: binds a service's handler map to its event queue and
 * enforces inbox-based dedupe so handlers can be written as if delivery were
 * exactly-once.
 */

/** A handler declares the payload version it understands; older events are upcast to it first. */
export interface EventHandler {
  version: number;
  handle: (event: EventEnvelope<any>, tx: Tx) => Promise<void>;
}

/**
 * Starts a worker on `events.<service>`. For each job, the inbox insert and the
 * handler run in ONE transaction: if the handler throws, the inbox row rolls
 * back too and BullMQ retries; if it commits, any redelivery hits the unique
 * eventId and is skipped. Unknown event types are acknowledged and ignored.
 */
export function startEventConsumer(opts: {
  service: string;
  schema: string;
  db: Db;
  handlers: Record<string, EventHandler>;
  concurrency?: number;
}) {
  return startWorker<EventEnvelope & { [k: string]: unknown }>(
    eventQueueName(opts.service),
    async (job) => {
      const raw = job.data as EventEnvelope;
      const handler = opts.handlers[raw.type];
      if (!handler) return 'ignored';
      const event = upcast(raw, handler.version);
      return opts.db.transaction(async (tx) => {
        const res = await tx.execute(
          sql`insert into ${sql.raw(`"${opts.schema}".inbox`)} (event_id, type) values (${event.eventId}, ${event.type}) on conflict do nothing returning event_id`,
        );
        // No row returned => another delivery of this eventId already committed.
        if (res.rows.length === 0) {
          logger.info({ eventId: event.eventId, type: event.type }, 'duplicate event skipped');
          return 'duplicate';
        }
        await handler.handle(event, tx);
        return 'applied';
      });
    },
    { concurrency: opts.concurrency ?? 8 },
  );
}
