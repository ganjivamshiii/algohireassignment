import { startWorker } from '@ph/common';
import { INGEST_QUEUE } from './db';
import { ingest } from './ingest';

// Scaled independently of scoring via INGEST_CONCURRENCY.
startWorker<{ sha: string; imageKey: string }>(INGEST_QUEUE, async (job) => ingest(job.data.sha, job.data.imageKey), {
  concurrency: Number(process.env.INGEST_CONCURRENCY ?? 8),
});
