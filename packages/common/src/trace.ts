import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Per-request / per-job context carried implicitly through async calls.
 *
 * - traceId: follows one piece of work across services (HTTP header, event envelope, job data)
 *   so a single grep over logs shows the whole journey.
 * - actor: who is responsible for the current change. Read by the base entity's audit columns
 *   (created_by / last_modified_by) so individual queries never have to pass it explicitly.
 */
interface TraceStore {
  traceId: string;
  actor?: string;
}

const als = new AsyncLocalStorage<TraceStore>();

export const TRACE_HEADER = 'x-trace-id';

export function newTraceId(): string {
  return randomUUID();
}

export function currentTraceId(): string | undefined {
  return als.getStore()?.traceId;
}

export function withTrace<T>(traceId: string | undefined, fn: () => T, actor?: string): T {
  return als.run({ traceId: traceId ?? newTraceId(), actor }, fn);
}

/** Records the authenticated caller on the current context (called once auth has run). */
export function setActor(actor: string): void {
  const store = als.getStore();
  if (store) store.actor = actor;
}

/**
 * The actor stamped into audit columns. Outside a request (workers, consumers, schedulers)
 * the process itself is accountable, so we fall back to its service name.
 */
export function currentActor(): string {
  return als.getStore()?.actor ?? `system:${process.env.SERVICE_NAME ?? 'unknown'}`;
}
