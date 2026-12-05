import { getQueue, startEventConsumer, startWorker } from '@ph/common';
import { handlers } from './consumers';
import { CHANNELS, db, SCHEMA } from './db';
import { dispatch, reconcile, send } from './notify';

/**
 * Notifications workers, selected via WORKERS: event consumer, one sender per
 * channel, and a 2s tick that dispatches QUEUED rows and runs reconcile/fallback.
 */
const which = (process.env.WORKERS ?? 'events,sms,whatsapp,tick').split(',');

if (which.includes('events')) startEventConsumer({ service: 'notifications', schema: SCHEMA, db, handlers, concurrency: 4 });

for (const [name, ch] of Object.entries(CHANNELS)) {
  if (!which.includes(name.toLowerCase())) continue;
  startWorker<{ id: string }>(ch.queue, async (job) => send(job.data.id), {
    concurrency: Math.max(4, Math.ceil(ch.ratePerSec / 5)),
    // BullMQ limiter is global across workers on the queue, so the vendor's rate cap holds at any replica count.
    limiter: { max: ch.ratePerSec, duration: 1000 },
  });
}

if (which.includes('tick')) {
  await getQueue('notify.tick').upsertJobScheduler('notify-tick', { every: 2000 }, { name: 'tick', data: {} });
  startWorker('notify.tick', async () => ({ dispatched: await dispatch(), ...(await reconcile()) }), { concurrency: 1 });
}
