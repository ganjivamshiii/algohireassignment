import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { and, asc, gt, inArray } from 'drizzle-orm';
import {
  clock,
  emit,
  EVENT_TYPES,
  getQueue,
  logger,
  startEventConsumer,
  startWorker,
  storage,
  type RegistrationClosedV1,
} from '@ph/common';
import { db, SCHEMA } from './db';
import { afterCommit, handlers } from './consumers';
import { enqueueRefund, executeRefund, reconcile, REFUND_QUEUE, sweep } from './payments';
import { applicants, outbox, snapshots } from './schema';

/**
 * Registration background workers. WORKERS selects which run in this process so
 * they can be scaled or isolated independently:
 *  - events: inbound event consumer (objection refunds)
 *  - reconcile: gateway status queries for payments with unknown outcome
 *  - refunds: executes refunds against the gateway
 *  - sweep: 15s repeatable job that re-queues stuck reconciles/refunds
 *  - snapshot: freezes the paid applicant list and emits RegistrationClosed
 */
const which = (process.env.WORKERS ?? 'events,reconcile,refunds,snapshot,sweep').split(',');

if (which.includes('events')) {
  const c = startEventConsumer({ service: 'registration', schema: SCHEMA, db, handlers, concurrency: 8 });
  c.on('completed', async () => {
    while (afterCommit.length) await enqueueRefund(afterCommit.shift()!);
  });
}

if (which.includes('reconcile')) {
  startWorker<{ paymentId: string }>('payments.reconcile', async (job) => reconcile(job.data.paymentId), { concurrency: 8 });
}

if (which.includes('refunds')) {
  startWorker<{ refundId: string }>(REFUND_QUEUE, async (job) => executeRefund(job.data.refundId), { concurrency: 4 });
}

if (which.includes('sweep')) {
  // Upsert keeps one schedule no matter how many sweep workers boot.
  await getQueue('payments.sweep').upsertJobScheduler('payments-sweep', { every: 15_000 }, { name: 'sweep', data: {} });
  startWorker('payments.sweep', async () => sweep(), { concurrency: 1 });
}

if (which.includes('snapshot')) {
  /**
   * One-shot registration close. Streams PAID/WAIVED applicants by keyset
   * pagination on id, writes a gzipped NDJSON snapshot to object storage, then
   * records it and emits RegistrationClosed in one tx. Re-running after success
   * returns the existing snapshot. A crash between upload and commit only leaves
   * an orphan object; the retry produces a fresh snapshot id. The 5-minute lock
   * stops a large snapshot from being treated as stalled and run twice.
   */
  startWorker('registration.snapshot', async () => {
    const [done] = await db.select().from(snapshots).limit(1);
    if (done) return { snapshotId: done.id, reused: true };

    const lines: string[] = [];
    let cursor = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const batch = await db
        .select()
        .from(applicants)
        .where(and(gt(applicants.id, cursor), inArray(applicants.feeStatus, ['PAID', 'WAIVED'])))
        .orderBy(asc(applicants.id))
        .limit(10_000);
      if (batch.length === 0) break;
      for (const a of batch) {
        lines.push(
          JSON.stringify({
            id: a.id,
            applicationNo: a.applicationNo,
            name: a.name,
            dob: a.dob,
            districtPrefs: a.districtPrefs,
            pwd: a.pwd,
            needsScribe: a.needsScribe,
            appliedAt: a.appliedAt.toISOString(),
            phone: a.phone,
            photoKey: a.photoKey,
            photoVersion: a.photoVersion,
          }),
        );
      }
      cursor = batch[batch.length - 1]!.id;
    }
    const body = gzipSync(Buffer.from(lines.join('\n')));
    const sha256 = createHash('sha256').update(body).digest('hex');
    const id = randomUUID();
    const key = `snapshots/registration-${id}.ndjson.gz`;
    await storage.put(key, body, 'application/gzip');
    await db.transaction(async (tx) => {
      await tx.insert(snapshots).values({ id, key, sha256, count: lines.length, createdAt: await clock.now() });
      await emit<RegistrationClosedV1>(tx, outbox, {
        type: EVENT_TYPES.RegistrationClosed,
        version: 1,
        aggregateId: id,
        payload: { snapshotId: id, snapshotKey: key, sha256, count: lines.length },
      });
    });
    logger.info({ snapshotId: id, count: lines.length }, 'registration snapshot published');
    return { snapshotId: id, count: lines.length };
  }, { concurrency: 1, lockDuration: 300_000 });
}
