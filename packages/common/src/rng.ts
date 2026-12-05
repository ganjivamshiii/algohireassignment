import { createHash } from 'node:crypto';

// Same seed, same sequence, so scenarios and allocations are reproducible.

// mulberry32: fast and good enough for simulation, not for security.
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!,
    chance: (p: number) => next() < p,
    sample: <T>(arr: readonly T[], k: number): T[] => {
      const copy = [...arr];
      const out: T[] = [];
      for (let i = 0; i < k && copy.length; i++) out.push(copy.splice(Math.floor(next() * copy.length), 1)[0]!);
      return out;
    },
  };
}

// Same input, same uuid (RFC 4122 v5 layout over sha-256): for ids that must come out identical on a retry.
export function hashUuid(input: string): string {
  const h = createHash('sha256').update(input).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Derived from (namespace, n) so seeded data gets the same ids on every run.
export const seededUuid = (ns: number, n: number) => hashUuid(`seed:${ns}:${n}`);
