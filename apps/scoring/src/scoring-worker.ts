import { getQueue, startEventConsumer, startWorker } from '@ph/common';
import { handlers } from './consumers';
import { db, NORMALISE_QUEUE, SCHEMA, SCORING_QUEUE } from './db';
import { processRescoreChunk, runNormalisation, scoreOne, sweepScoring } from './scoring';

/**
 * Scoring worker: inbound events, per-sheet scoring and rescore chunks on one
 * queue (by job name), the single-concurrency normalisation queue, and the 15s
 * repair sweep.
 */
startEventConsumer({ service: 'scoring', schema: SCHEMA, db, handlers, concurrency: 8 });

startWorker<{ sheetId?: string; runId?: string; chunkNo?: number }>(
  SCORING_QUEUE,
  async (job) => (job.name === 'chunk' ? processRescoreChunk(job.data.runId!, job.data.chunkNo!) : scoreOne(job.data.sheetId!)),
  { concurrency: Number(process.env.SCORING_CONCURRENCY ?? 8), lockDuration: 120_000 },
);

startWorker<{ processId: string }>(NORMALISE_QUEUE, async (job) => runNormalisation(job.data.processId), { concurrency: 1, lockDuration: 600_000 });

await getQueue('scoring.sweep').upsertJobScheduler('scoring-sweep', { every: 15_000 }, { name: 'sweep', data: {} });
startWorker('scoring.sweep', async () => sweepScoring(), { concurrency: 1 });
