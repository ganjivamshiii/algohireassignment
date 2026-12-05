import { redis } from './redis';

/**
 * Platform-wide controllable clock. Business code must use `clock.now()` instead
 * of `new Date()` so scenarios can move time (deadlines, exam days) for every
 * service at once. The offset lives in Redis so all processes agree.
 */

const KEY = 'platform:clock:offset_ms';
// Bounded staleness: a clock change made by another process is visible here within 200ms.
const CACHE_MS = 200;

let cached = { offset: 0, readAt: 0 };

export const clock = {
  async now(): Promise<Date> {
    const real = Date.now();
    if (real - cached.readAt > CACHE_MS) {
      const raw = await redis().get(KEY);
      cached = { offset: raw ? Number(raw) : 0, readAt: real };
    }
    return new Date(real + cached.offset);
  },

  async set(at: Date): Promise<void> {
    const offset = at.getTime() - Date.now();
    await redis().set(KEY, String(offset));
    cached = { offset, readAt: Date.now() };
  },

  /** INCRBY is atomic, so concurrent advances compose instead of overwriting each other. */
  async advance(ms: number): Promise<void> {
    const offset = await redis().incrby(KEY, Math.round(ms));
    cached = { offset, readAt: Date.now() };
  },

  async reset(): Promise<void> {
    await redis().del(KEY);
    cached = { offset: 0, readAt: Date.now() };
  },
};
