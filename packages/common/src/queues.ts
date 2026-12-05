import { Queue, UnrecoverableError, Worker, type Job, type JobsOptions, type Processor, type WorkerOptions } from 'bullmq';
import { raiseAlert } from './alerts';
import { logger } from './logger';
import { bullConnection } from './redis';
import { withTrace } from './trace';

/**
 * Thin BullMQ wrapper: one cached Queue per name, a standard retry policy, and
 * a worker factory that propagates trace ids and dead-letters exhausted jobs.
 */

/** Six attempts with exponential backoff from 1s (~1+2+4+8+16s) before dead-lettering. Failed jobs are kept for inspection. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 1000 },
  removeOnComplete: { age: 24 * 3600, count: 50_000 },
  removeOnFail: false,
};

/** BullMQ priorities: lower number is served first. */
export const PRIORITY = { urgent: 1, normal: 5, bulk: 10 } as const;

const queues = new Map<string, Queue>();

/** Memoised per process so we don't open a new Redis connection per enqueue. */
export function getQueue(name: string): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: bullConnection(), defaultJobOptions: DEFAULT_JOB_OPTIONS });
    queues.set(name, q);
  }
  return q;
}

export const DLQ = 'dead-letter';

export interface JobData {
  traceId?: string;
  [k: string]: unknown;
}

/**
 * Starts a BullMQ worker whose processor runs inside the job's trace context.
 * A short stalledInterval means a crashed worker's in-flight jobs are reclaimed
 * within ~5s; maxStalledCount tolerates a few such crashes before failing the job.
 * When a job exhausts its attempts (or throws PermanentError) it is copied to the
 * DLQ and an alert is raised; the original stays in the failed set.
 */
export function startWorker<T extends JobData>(
  name: string,
  processor: (job: Job<T>) => Promise<unknown>,
  opts: Partial<WorkerOptions> = {},
): Worker<T> {
  const wrapped: Processor<T> = (job) => withTrace(job.data.traceId, () => processor(job));
  const worker = new Worker<T>(name, wrapped, {
    connection: bullConnection(),
    concurrency: 4,
    stalledInterval: 5_000,
    maxStalledCount: 5,
    ...opts,
  });

  worker.on('failed', (job, err) => {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    void withTrace(job.data.traceId, async () => {
      logger.warn({ queue: name, jobId: job.id, attempt: job.attemptsMade, err: err.message }, 'job failed');
      if (job.attemptsMade >= attempts || err instanceof UnrecoverableError) {
        // Deterministic jobId: a repeated 'failed' event for the same job won't dead-letter it twice.
        await getQueue(DLQ).add(
          name,
          { queue: name, jobId: job.id, name: job.name, data: job.data, error: err.message, traceId: job.data.traceId },
          { jobId: `${name}__${job.id}`, attempts: 1 },
        );
        await raiseAlert('job.dead_lettered', `${name} job ${job.id} failed ${job.attemptsMade} times: ${err.message}`, {
          queue: name,
          jobId: job.id,
        });
      }
    });
  });
  worker.on('error', (err) => logger.error({ queue: name, err: err.message }, 'worker error'));
  logger.info({ queue: name }, 'worker started');
  return worker;
}

/** Throw this from a processor to skip remaining retries and go straight to the DLQ. */
export { UnrecoverableError as PermanentError };
