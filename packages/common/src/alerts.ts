import { env } from './env';
import { logger } from './logger';
import { redis } from './redis';
import { currentTraceId } from './trace';

export interface Alert {
  at: string;
  service: string;
  kind: string;
  message: string;
  traceId?: string;
  detail?: unknown;
}

/**
 * Operator alerting. Alerts are logged at error level and kept in a capped Redis
 * list so `/_ops/alerts` on any service shows the platform-wide feed.
 */

const KEY = 'platform:alerts';

/** Fire-and-record; MULTI keeps the push and the 1000-entry trim atomic. */
export async function raiseAlert(kind: string, message: string, detail?: unknown): Promise<void> {
  const alert: Alert = {
    at: new Date().toISOString(),
    service: env.service,
    kind,
    message,
    traceId: currentTraceId(),
    detail,
  };
  logger.error({ alert }, `ALERT ${kind}: ${message}`);
  await redis().multi().lpush(KEY, JSON.stringify(alert)).ltrim(KEY, 0, 999).exec();
}

/** Newest first (LPUSH). */
export async function listAlerts(limit = 100): Promise<Alert[]> {
  const raw = await redis().lrange(KEY, 0, limit - 1);
  return raw.map((r) => JSON.parse(r) as Alert);
}
