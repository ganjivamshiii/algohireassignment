import { createHash } from 'node:crypto';

/**
 * Pure, deterministic seat allocation. No I/O: given the same candidates and
 * seats it always yields the same assignment, which is what lets a VERIFY run
 * recompute and compare against a committed run by hash.
 *
 * Policy: candidates needing ground-floor access are seated first; within each
 * group first-come-first-served by appliedAt (id as tie-break). Each candidate
 * tries their district preferences in order, then falls back to the district
 * with the most free capacity, else is reported unallocated.
 */

export interface AllocCandidate {
  id: string;
  appliedAt: number;
  prefs: number[];
  needsGround: boolean;
}

export interface AllocSeat {
  id: number;
  centreId: string;
  centreCode: string;
  district: number;
  shift: number;
  seatNo: number;
  ground: boolean;
}

export interface Assignment {
  applicantId: string;
  seat: AllocSeat;
  outsidePreference: boolean;
  preferenceRank: number;
}

export interface AllocResult {
  assignments: Assignment[];
  unallocated: { applicantId: string; reason: string }[];
}

// Total orders (no ties) on both sides are what make the output deterministic.
const byOrder = (a: AllocCandidate, b: AllocCandidate) =>
  a.appliedAt - b.appliedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const seatOrder = (a: AllocSeat, b: AllocSeat) =>
  (a.centreCode < b.centreCode ? -1 : a.centreCode > b.centreCode ? 1 : 0) || a.seatNo - b.seatNo || a.shift - b.shift;

/** Cursor over a pre-sorted seat list; O(1) take. */
class Pool {
  private i = 0;
  constructor(private seats: AllocSeat[]) {}
  get remaining() {
    return this.seats.length - this.i;
  }
  take(): AllocSeat | undefined {
    return this.i < this.seats.length ? this.seats[this.i++] : undefined;
  }
}

/**
 * Seats each candidate at most once and each seat at most once. Ground-floor
 * seats are kept in their own pool so access-needing candidates can't be pushed
 * upstairs; everyone else prefers upper floors and only spills onto ground seats
 * once a district's upper floors are full.
 */
export function allocate(candidates: AllocCandidate[], seats: AllocSeat[]): AllocResult {
  const sorted = [...seats].sort(seatOrder);
  const ground = new Map<number, Pool>();
  const upper = new Map<number, Pool>();
  const groupBy = (s: AllocSeat[], ground: boolean) => {
    const m = new Map<number, AllocSeat[]>();
    for (const x of s) if (x.ground === ground) (m.get(x.district) ?? m.set(x.district, []).get(x.district)!).push(x);
    return m;
  };
  for (const [d, list] of groupBy(sorted, true)) ground.set(d, new Pool(list));
  for (const [d, list] of groupBy(sorted, false)) upper.set(d, new Pool(list));
  const districts = [...new Set(sorted.map((s) => s.district))].sort((a, b) => a - b);

  const accessFirst = candidates.filter((c) => c.needsGround).sort(byOrder);
  const others = candidates.filter((c) => !c.needsGround).sort(byOrder);

  const assignments: Assignment[] = [];
  const unallocated: AllocResult['unallocated'] = [];

  const takeIn = (d: number, needsGround: boolean): AllocSeat | undefined =>
    needsGround ? ground.get(d)?.take() : (upper.get(d)?.take() ?? ground.get(d)?.take());

  const freeIn = (d: number, needsGround: boolean) =>
    (ground.get(d)?.remaining ?? 0) + (needsGround ? 0 : (upper.get(d)?.remaining ?? 0));

  for (const c of [...accessFirst, ...others]) {
    let placed = false;
    for (let r = 0; r < c.prefs.length && !placed; r++) {
      const seat = takeIn(c.prefs[r]!, c.needsGround);
      if (seat) {
        assignments.push({ applicantId: c.id, seat, outsidePreference: false, preferenceRank: r + 1 });
        placed = true;
      }
    }
    if (placed) continue;
    // All preferences full: pick the district with the most usable seats left (lowest id wins ties).
    let best: number | undefined;
    let bestFree = 0;
    for (const d of districts) {
      const f = freeIn(d, c.needsGround);
      if (f > bestFree) (best = d), (bestFree = f);
    }
    const seat = best !== undefined ? takeIn(best, c.needsGround) : undefined;
    if (seat) assignments.push({ applicantId: c.id, seat, outsidePreference: true, preferenceRank: 0 });
    else unallocated.push({ applicantId: c.id, reason: c.needsGround ? 'NO_GROUND_FLOOR_SEAT' : 'NO_SEAT' });
  }
  return { assignments, unallocated };
}

/** Order-independent fingerprint of an allocation; equal hashes == identical seating. */
export function resultHash(assignments: { applicantId: string; centreCode: string; shift: number; seatNo: number }[]): string {
  const lines = assignments.map((a) => `${a.applicantId}:${a.centreCode}:${a.shift}:${a.seatNo}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
