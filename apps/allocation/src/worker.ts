import { startEventConsumer, startWorker } from '@ph/common';
import { flushAfterCommit, handlers } from './consumers';
import { ALLOCATION_QUEUE, db, SCHEMA } from './db';
import { executeRun } from './runs';

/**
 * Allocation worker: consumes inbound events and executes allocation runs.
 * Runs are processed one at a time with a 10-minute lock so a long computation
 * isn't mistaken for a stalled job and picked up by a second worker.
 */
const consumer = startEventConsumer({ service: 'allocation', schema: SCHEMA, db, handlers, concurrency: 4 });
consumer.on('completed', () => void flushAfterCommit());

startWorker<{ runId: string }>(ALLOCATION_QUEUE, async (job) => executeRun(job.data.runId), { concurrency: 1, lockDuration: 600_000 });
