import { pino } from 'pino';
import { env } from './env';
import { currentTraceId } from './trace';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: env.service },
  mixin() {
    const traceId = currentTraceId();
    return traceId ? { traceId } : {};
  },
});
