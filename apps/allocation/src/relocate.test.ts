import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { planRelocation, type FreeSeat, type RelocCandidate } from './relocate';

const seat = (n: number, district: number, shift: number, ground: boolean): FreeSeat => ({ id: `s${n}`, centreId: `c${district}`, centreCode: `D${district}C`, district, shift, seatNo: n, ground });
const cand = (id: string, o: Partial<RelocCandidate> = {}): RelocCandidate => ({ applicantId: id, shift: 1, district: 1, prefs: [1], needsGround: false, appliedAt: 0, ...o });

describe('planRelocation', () => {
  it('keeps the shift, prefers the same district and saves ground seats for those who need them', () => {
    const { moves } = planRelocation(
      [cand('a'), cand('b', { needsGround: true, appliedAt: 5 })],
      [seat(1, 1, 1, true), seat(2, 1, 1, false), seat(3, 2, 1, false), seat(4, 1, 2, false)],
    );
    const by = Object.fromEntries(moves.map((m) => [m.applicantId, m.seat.id]));
    expect(by).toEqual({ b: 's1', a: 's2' });
  });

  it('never double-books a seat, never puts an accessibility candidate upstairs, and is deterministic', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ d: fc.integer({ min: 1, max: 3 }), sh: fc.integer({ min: 1, max: 2 }), g: fc.boolean(), t: fc.integer({ min: 0, max: 50 }) }), { maxLength: 40 }),
        fc.array(fc.record({ d: fc.integer({ min: 1, max: 3 }), sh: fc.integer({ min: 1, max: 2 }), g: fc.boolean() }), { maxLength: 40 }),
        (cs, ss) => {
          const candidates = cs.map((c, i) => cand(`p${i}`, { district: c.d, shift: c.sh, needsGround: c.g, appliedAt: c.t, prefs: [c.d] }));
          const seats = ss.map((s, i) => seat(i + 1, s.d, s.sh, s.g));
          const a = planRelocation(candidates, seats);
          const b = planRelocation([...candidates].reverse(), [...seats].reverse());
          expect(JSON.stringify(a)).toBe(JSON.stringify(b));
          expect(new Set(a.moves.map((m) => m.seat.id)).size).toBe(a.moves.length);
          expect(a.moves.length + a.unplaced.length).toBe(candidates.length);
          for (const m of a.moves) {
            const c = candidates.find((x) => x.applicantId === m.applicantId)!;
            expect(m.seat.shift).toBe(c.shift);
            if (c.needsGround) expect(m.seat.ground).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
