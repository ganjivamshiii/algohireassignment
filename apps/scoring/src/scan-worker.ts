import { startWorker } from '@ph/common';
import { INGEST_QUEUE } from './db';
import { ingest } from './ingest';

/** Scan ingest worker: turns uploaded sheet images into sheet rows. Scaled independently via INGEST_CONCURRENCY. */
startWorker<{ sha: string; imageKey: string }>(INGEST_QUEUE, async (job) => ingest(job.data.sha, job.data.imageKey), {
  concurrency: Number(process.env.INGEST_CONCURRENCY ?? 8),
});
