import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildMerit, meritHash, meritRowId, rankCandidates } from './merit';

describe('merit', () => {
  it('breaks ties by fewer wrong answers, then earlier date of birth', () => {
    const r = rankCandidates([
      { applicationNo: 'A', normalised: 50, raw: 50, wrong: 5, dob: '2000-01-01' },
      { applicationNo: 'B', normalised: 50, raw: 50, wrong: 3, dob: '2001-01-01' },
      { applicationNo: 'C', normalised: 50, raw: 50, wrong: 3, dob: '1999-01-01' },
      { applicationNo: 'D', normalised: 60, raw: 40, wrong: 9, dob: '2002-01-01' },
    ]);
    expect(r.map((x) => x.applicationNo)).toEqual(['D', 'C', 'B', 'A']);
  });

  it('never selects more than the vacancies and is independent of input order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ normalised: fc.integer({ min: 0, max: 20 }), wrong: fc.integer({ min: 0, max: 5 }), y: fc.integer({ min: 1990, max: 1995 }) }), { maxLength: 60 }),
        fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 1, maxLength: 4 }),
        (raw, vac) => {
          const rows = raw.map((x, i) => ({ applicationNo: `P${String(i).padStart(3, '0')}`, normalised: x.normalised, raw: x.normalised, wrong: x.wrong, dob: `${x.y}-01-01` }));
          const depts = vac.map((v, i) => ({ id: `D${i}`, vacancies: v }));
          const a = buildMerit(rows, depts);
          const b = buildMerit([...rows].reverse(), [...depts].reverse());
          expect(meritHash(a)).toBe(meritHash(b));
          for (const d of depts) expect(a.filter((x) => x.departmentId === d.id).length).toBeLessThanOrEqual(d.vacancies);
          const selected = a.filter((x) => x.departmentId);
          expect(selected.length).toBe(Math.min(rows.length, vac.reduce((s, v) => s + v, 0)));
          if (selected.length) expect(Math.max(...selected.map((s) => s.rank))).toBe(selected.length);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('gives a merit row the same uuid every time it is rebuilt', () => {
    const id = meritRowId('7d0c5b8e-2f1a-4c3d-9e8f-0a1b2c3d4e5f', 'PH000001');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(meritRowId('7d0c5b8e-2f1a-4c3d-9e8f-0a1b2c3d4e5f', 'PH000001')).toBe(id);
    expect(meritRowId('7d0c5b8e-2f1a-4c3d-9e8f-0a1b2c3d4e5f', 'PH000002')).not.toBe(id);
  });
});
