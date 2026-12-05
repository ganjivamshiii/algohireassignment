import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// AsyncLocalStorage context: traceId follows one piece of work across services for a single log grep, and actor
// feeds the audit columns so queries never pass it explicitly.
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

// Called once auth has run.
export function setActor(actor: string): void {
  const store = als.getStore();
  if (store) store.actor = actor;
}

// Outside a request (workers, schedulers) the process itself is accountable, so fall back to its service name.
export function currentActor(): string {
  return als.getStore()?.actor ?? `system:${process.env.SERVICE_NAME ?? 'unknown'}`;
}
