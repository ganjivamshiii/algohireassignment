import { Redis } from 'ioredis';
import { env } from './env';

let shared: Redis | undefined;

export function redis(): Redis {
  shared ??= new Redis(env.redisUrl, { maxRetriesPerRequest: 3 });
  return shared;
}

export function bullConnection(): Redis {
  return new Redis(env.redisUrl, { maxRetriesPerRequest: null });
}
