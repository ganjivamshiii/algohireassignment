import { getQueue, startEventConsumer, startWorker } from '@ph/common';
import { handlers } from './consumers';
import { db, SCHEMA } from './db';
import { deliverDue, publishDue } from './publish';

/**
 * Results worker: inbound events plus a 1s tick that publishes due revisions and
 * drives department webhook deliveries. Concurrency 1 keeps ticks from overlapping.
 */
startEventConsumer({ service: 'results', schema: SCHEMA, db, handlers, concurrency: 4 });

await getQueue('results.tick').upsertJobScheduler('results-tick', { every: 1000 }, { name: 'tick', data: {} });
startWorker('results.tick', async () => ({ published: await publishDue(), delivered: await deliverDue() }), { concurrency: 1 });
