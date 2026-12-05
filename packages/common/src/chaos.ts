import { logger } from './logger';
import { redis } from './redis';

/**
 * Crash injection for resilience scenarios. Code places named `chaosPoint`s at
 * the most dangerous moments (e.g. between two writes); a scenario arms one via
 * `/_test/chaos` and the process hard-exits there, proving recovery on restart.
 */

/**
 * Kills the process (exit 137, like an OOM/SIGKILL) if this point is armed.
 * The Redis counter is shared, so "kills = N" means the next N hits across all
 * replicas die. No-op when test controls are disabled.
 */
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
