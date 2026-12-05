import { sql } from 'drizzle-orm';
import { eventQueueName, upcast } from './contracts';
import type { Db, Tx } from './db';
import type { EventEnvelope } from './events';
import { logger } from './logger';
import { startWorker } from './queues';

// Inbox-based dedupe lets handlers be written as if delivery were exactly-once.

// Older events are upcast to the version the handler declares before it sees them.
export interface EventHandler {
  version: number;
  handle: (event: EventEnvelope<any>, tx: Tx) => Promise<void>;
}

// Inbox insert and handler share ONE transaction: a throw rolls both back and BullMQ retries; a commit makes any
// redelivery hit the unique eventId and skip. Unknown event types are acked and ignored.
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
          sql`insert into ${sql.raw(`"${opts.schema}".inbox`)} (id, type) values (${event.eventId}, ${event.type}) on conflict do nothing returning id`,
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
