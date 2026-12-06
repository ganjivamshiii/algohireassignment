import express, { type NextFunction, type Request, type Response } from 'express';
import { listAlerts } from './alerts';
import { authenticate, requireRole } from './auth';
import { armChaos } from './chaos';
import { clock } from './clock';
import { env } from './env';
import { logger } from './logger';
import { redis } from './redis';
import { currentTraceId, TRACE_HEADER, withTrace } from './trace';

// Shared scaffolding so every service gets the same trace propagation, auth, ops endpoints and error mapping.

const AUDIT_FIELDS = new Set(['createdAt', 'createdBy', 'lastModifiedAt', 'lastModifiedBy']);

// Trace context is set up before auth so the actor is recorded against the right trace.
// /_test endpoints exist only when env.testControls is on; `replay` exposes the admin outbox replay.
export function createApp(opts: { replay?: { db: any; schema: string } } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Audit columns are for the database's own trail, never the API contract: dropped from every response body.
  app.set('json replacer', (key: string, value: unknown) => (AUDIT_FIELDS.has(key) ? undefined : value));
  app.use(
    express.json({
      limit: '8mb',
      // Keep the exact bytes: webhook signature checks must hash the raw body, not re-serialised JSON.
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header(TRACE_HEADER);
    withTrace(incoming, () => {
      res.setHeader(TRACE_HEADER, currentTraceId()!);
      next();
    });
  });
  app.use(authenticate);

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: env.service });
  });
  app.get('/_ops/alerts', requireRole('admin'), async (_req, res) => {
    res.json(await listAlerts());
  });
  app.get('/_test/clock', async (_req, res) => {
    res.json({ now: (await clock.now()).toISOString() });
  });
  if (opts.replay) {
    const { db, schema } = opts.replay;
    app.post('/admin/events/replay', requireRole('admin'), async (req, res) => {
      const { service, types } = req.body ?? {};
      const { replayOutbox } = await import('./outbox');
      res.json({ replayed: await replayOutbox(db, schema, String(service), types ?? []) });
    });
    app.get('/admin/events/stats', requireRole('admin'), async (_req, res) => {
      const { sql } = await import('drizzle-orm');
      const r = await db.execute(
        sql.raw(`select type, version, count(*)::int as events, count(published_at)::int as published
                 from "${schema}".outbox group by 1, 2 order by 1, 2`),
      );
      res.json(r.rows);
    });
  }
  if (env.testControls) {
    app.post('/_test/clock', requireRole('admin'), async (req, res) => {
      const { now, advanceMs, reset } = req.body ?? {};
      if (reset) await clock.reset();
      else if (now) await clock.set(new Date(now));
      else if (advanceMs) await clock.advance(Number(advanceMs));
      res.json({ now: (await clock.now()).toISOString() });
    });
    app.post('/_test/chaos', requireRole('admin'), async (req, res) => {
      const { point, kills = 1 } = req.body ?? {};
      await armChaos(String(point), Number(kills));
      res.json({ armed: point, kills });
    });
    app.post('/_test/contracts/publish-version', requireRole('admin'), async (req, res) => {
      const { type, version } = req.body ?? {};
      if (version) await redis().set(`contracts:publish:${type}`, String(version));
      else await redis().del(`contracts:publish:${type}`);
      res.json({ type, version: version ?? 'default' });
    });
    app.get('/_test/chaos/:point', requireRole('admin'), async (req, res) => {
      const v = await redis().get(`chaos:${req.params.point}`);
      res.json({ point: req.params.point, remaining: v === null ? null : Number(v) });
    });
  }
  return app;
}

// Anything that is not an HttpError becomes a 500 carrying the trace id.
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json(err.body ?? { error: err.message });
    return;
  }
  // Request validation (zod) is the caller's mistake, not ours: 400 with the field issues.
  if ((err as any)?.name === 'ZodError') {
    res.status(400).json({ error: 'invalid_request', issues: (err as any).issues });
    return;
  }
  logger.error({ err: (err as Error).message, stack: (err as Error).stack }, 'unhandled error');
  res.status(500).json({ error: 'internal_error', traceId: currentTraceId() });
}

// Service-specific test routes exist only when ENABLE_TEST_CONTROLS is on.
export function testOnly(_req: Request, res: Response, next: NextFunction): void {
  if (!env.testControls) return void res.status(404).json({ error: 'not_found' });
  next();
}

// Must be called after all routes: the error handler has to be the last middleware.
export function listen(app: express.Express): void {
  app.use(errorHandler);
  app.listen(env.port, () => logger.info({ port: env.port }, 'listening'));
}

// Non-2xx is NOT thrown: callers inspect status, since many upstreams use 409/202 as meaningful answers.
// Forwards the trace id and times out after 5s by default.
export async function httpJson<T = any>(
  url: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: {
      'content-type': 'application/json',
      ...(currentTraceId() ? { [TRACE_HEADER]: currentTraceId()! } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}
