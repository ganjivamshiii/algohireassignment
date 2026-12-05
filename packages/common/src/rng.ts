/**
 * Deterministic randomness for seeds, simulators and tie-breaks: the same seed
 * always yields the same sequence, so scenarios and allocations are reproducible.
 */

/** mulberry32 PRNG: tiny, fast, good enough for simulation (not for security). */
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

/** Stable, UUID-shaped id derived from (namespace, n) so seeded data gets the same ids on every run. */
export function seededUuid(ns: number, n: number): string {
  const hex = (ns.toString(16).padStart(8, '0') + n.toString(16).padStart(24, '0')).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
