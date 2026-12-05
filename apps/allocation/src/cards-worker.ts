import { getQueue, startWorker } from '@ph/common';
import { generateCard, processChunk, sweepCards } from './cards';
import { CARD_QUEUE, URGENT_CARD_QUEUE } from './db';

// Urgent reissues get their own queue and reserved slots: priority alone fails because a bulk chunk
// can hold a slot for tens of seconds. Also runs the 20s sweep that re-enqueues stuck work.
startWorker<{ runId?: string; chunkNo?: number; cardId?: string }>(
  CARD_QUEUE,
  async (job) => {
    if (job.name === 'chunk') return processChunk(job.data.runId!, job.data.chunkNo!);
    return generateCard(job.data.cardId!);
  },
  { concurrency: Number(process.env.CARD_CONCURRENCY ?? 4), lockDuration: 120_000 },
);

startWorker<{ cardId: string }>(URGENT_CARD_QUEUE, async (job) => generateCard(job.data.cardId), {
  concurrency: Number(process.env.URGENT_CARD_CONCURRENCY ?? 2),
});

await getQueue('admitcards.sweep').upsertJobScheduler('admitcards-sweep', { every: 20_000 }, { name: 'sweep', data: {} });
startWorker('admitcards.sweep', async () => sweepCards(), { concurrency: 1 });
