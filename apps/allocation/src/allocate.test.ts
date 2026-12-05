import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate, resultHash, type AllocCandidate, type AllocSeat } from './allocate';

function seatsFor(spec: { district: number; centres: number; perShift: number; groundEvery: number }[]): AllocSeat[] {
  const out: AllocSeat[] = [];
  let id = 1;
  for (const d of spec)
    for (let c = 0; c < d.centres; c++)
      for (let shift = 1; shift <= 3; shift++)
        for (let n = 1; n <= d.perShift; n++)
          out.push({ id: `s${id++}`, centreId: `c${d.district}-${c}`, centreCode: `D${d.district}C${c}`, district: d.district, shift, seatNo: n, ground: n % d.groundEvery === 0 });
  return out;
}

const hashOf = (r: ReturnType<typeof allocate>) =>
  resultHash(r.assignments.map((a) => ({ applicantId: a.applicantId, centreCode: a.seat.centreCode, shift: a.seat.shift, seatNo: a.seat.seatNo })));

function checkInvariants(cands: AllocCandidate[], seats: AllocSeat[], r: ReturnType<typeof allocate>) {
  const seatIds = new Set<string>();
  for (const a of r.assignments) {
    expect(seatIds.has(a.seat.id), 'seat used twice').toBe(false);
    seatIds.add(a.seat.id);
  }
  const perApplicant = new Map<string, number>();
  for (const a of r.assignments) perApplicant.set(a.applicantId, (perApplicant.get(a.applicantId) ?? 0) + 1);
  for (const n of perApplicant.values()) expect(n).toBe(1);
  const cap = new Map<string, number>();
  for (const s of seats) cap.set(`${s.centreId}|${s.shift}`, (cap.get(`${s.centreId}|${s.shift}`) ?? 0) + 1);
  const used = new Map<string, number>();
  for (const a of r.assignments) used.set(`${a.seat.centreId}|${a.seat.shift}`, (used.get(`${a.seat.centreId}|${a.seat.shift}`) ?? 0) + 1);
  for (const [k, n] of used) expect(n).toBeLessThanOrEqual(cap.get(k)!);
  const byId = new Map(cands.map((c) => [c.id, c]));
  for (const a of r.assignments) if (byId.get(a.applicantId)!.needsGround) expect(a.seat.ground).toBe(true);
  expect(r.assignments.length + r.unallocated.length).toBe(cands.length);
  if (seats.length >= cands.length && r.unallocated.length > 0) {
    for (const u of r.unallocated) expect(u.reason).toBe('NO_GROUND_FLOOR_SEAT');
  }
}

describe('allocate', () => {
  const seats = seatsFor([
    { district: 1, centres: 1, perShift: 2, groundEvery: 2 },
    { district: 2, centres: 1, perShift: 2, groundEvery: 2 },
  ]);

  it('gives earlier applicants their first preference', () => {
    const cands: AllocCandidate[] = Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, appliedAt: i, prefs: [1, 2, 3], needsGround: false }));
    const r = allocate(cands, seats);
    expect(r.assignments.filter((a) => a.seat.district === 1).map((a) => a.applicantId).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
    expect(r.assignments.find((a) => a.applicantId === 'a6')!.preferenceRank).toBe(2);
  });

  it('seats accessibility candidates on the ground floor even when they applied last', () => {
    const cands: AllocCandidate[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, appliedAt: i, prefs: [1, 2, 3], needsGround: false })),
      { id: 'pwd', appliedAt: 100, prefs: [1, 2, 3], needsGround: true },
    ];
    const r = allocate(cands, seats);
    const p = r.assignments.find((a) => a.applicantId === 'pwd')!;
    expect(p.seat.ground).toBe(true);
    expect(p.seat.district).toBe(1);
    checkInvariants(cands, seats, r);
  });

  it('breaks application-time ties by id, independent of input order', () => {
    const cands: AllocCandidate[] = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, appliedAt: 5, prefs: [2, 1, 3], needsGround: false }));
    const a = allocate(cands, seats);
    const b = allocate([...cands].reverse(), [...seats].reverse());
    expect(hashOf(a)).toBe(hashOf(b));
  });

  it('holds invariants 2 and 3 for random inputs', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ district: fc.integer({ min: 1, max: 4 }), centres: fc.integer({ min: 1, max: 2 }), perShift: fc.integer({ min: 1, max: 6 }), groundEvery: fc.integer({ min: 1, max: 4 }) }), { minLength: 1, maxLength: 4 }),
        fc.array(fc.record({ appliedAt: fc.integer({ min: 0, max: 20 }), prefs: fc.uniqueArray(fc.integer({ min: 1, max: 5 }), { minLength: 3, maxLength: 3 }), needsGround: fc.boolean() }), { maxLength: 80 }),
        fc.integer(),
        (layout, raw, shuffleSeed) => {
          const uniqueLayout = [...new Map(layout.map((l) => [l.district, l])).values()];
          const seats = seatsFor(uniqueLayout);
          const cands = raw.map((c, i) => ({ ...c, id: `c${String(i).padStart(3, '0')}` }));
          const r1 = allocate(cands, seats);
          checkInvariants(cands, seats, r1);
          const shuffled = [...cands].sort((a, b) => ((a.id.charCodeAt(3) * 31 + shuffleSeed) % 7) - ((b.id.charCodeAt(3) * 31 + shuffleSeed) % 7));
          const r2 = allocate(shuffled, [...seats].reverse());
          expect(hashOf(r2)).toBe(hashOf(r1));
        },
      ),
      { numRuns: 300 },
    );
  });
});
