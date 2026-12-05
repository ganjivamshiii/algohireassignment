import { startEventConsumer, startWorker } from '@ph/common';
import { flushAfterCommit, handlers } from './consumers';
import { ALLOCATION_QUEUE, db, SCHEMA } from './db';
import { executeRun } from './runs';

// 10-minute lock so a long run isn't mistaken for a stalled job and picked up by a second worker.
const consumer = startEventConsumer({ service: 'allocation', schema: SCHEMA, db, handlers, concurrency: 4 });
consumer.on('completed', () => void flushAfterCommit());

startWorker<{ runId: string }>(ALLOCATION_QUEUE, async (job) => executeRun(job.data.runId), { concurrency: 1, lockDuration: 600_000 });
