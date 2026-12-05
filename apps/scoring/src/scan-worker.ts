import { startWorker } from '@ph/common';
import { INGEST_QUEUE } from './db';
import { ingest } from './ingest';

// Scaled independently of scoring via INGEST_CONCURRENCY.
startWorker<{ sha: string }>(INGEST_QUEUE, async (job) => ingest(job.data.sha), {
  concurrency: Number(process.env.INGEST_CONCURRENCY ?? 8),
});
