import { logger } from './logger';
import { redis } from './redis';

// Named crash points sit at the most dangerous moments (e.g. between two writes); an armed one hard-exits
// the process so scenarios can prove recovery on restart.

// Exit 137 mimics an OOM kill. The counter lives in Redis, so "kills = N" means the next N hits across all replicas die.
export async function chaosPoint(point: string): Promise<void> {
  if (process.env.ENABLE_TEST_CONTROLS === 'false') return;
  const left = await redis().decr(`chaos:${point}`);
  if (left >= 0) {
    logger.warn({ point }, 'CHAOS: killing this process now');
    process.exit(137);
  }
  // Unarmed points decrement on every hit; clamp so the counter can't drift unboundedly negative.
  if (left < -1000) await redis().set(`chaos:${point}`, '-1');
}

export async function armChaos(point: string, kills: number): Promise<void> {
  await redis().set(`chaos:${point}`, String(kills));
}
