import { createHash } from 'node:crypto';

/**
 * Pure merit-list construction: ranking with deterministic tie-breaks, department
 * selection, and a hash that lets a rebuilt list be compared to a published one.
 */
export interface MeritInput {
  applicationNo: string;
  normalised: number;
  raw: number;
  wrong: number;
  dob: string;
}

export interface MeritRow extends MeritInput {
  rank: number;
  departmentId: string | null;
}

/**
 * Tie-break order: higher normalised score, then fewer wrong answers, then
 * older candidate (earlier DOB), then application number. The last key is unique,
 * so the ranking is a total order and fully reproducible.
 */
export function rankCandidates(rows: MeritInput[]): MeritInput[] {
  return [...rows].sort(
    (a, b) =>
      b.normalised - a.normalised ||
      a.wrong - b.wrong ||
      (a.dob < b.dob ? -1 : a.dob > b.dob ? 1 : 0) ||
      (a.applicationNo < b.applicationNo ? -1 : a.applicationNo > b.applicationNo ? 1 : 0),
  );
}

/**
 * Assigns ranks 1..n and distributes selections across departments in merit
 * order, round-robin over departments sorted by id, skipping any that are full.
 * Candidates beyond total vacancies get departmentId = null.
 */
export function buildMerit(rows: MeritInput[], depts: { id: string; vacancies: number }[]): MeritRow[] {
  const ranked = rankCandidates(rows);
  const left = new Map(depts.map((d) => [d.id, d.vacancies]));
  const order = [...depts].sort((a, b) => (a.id < b.id ? -1 : 1)).map((d) => d.id);
  let cursor = 0;
  return ranked.map((r, i) => {
    let departmentId: string | null = null;
    for (let tries = 0; tries < order.length; tries++) {
      const d = order[(cursor + tries) % order.length]!;
      if ((left.get(d) ?? 0) > 0) {
        left.set(d, left.get(d)! - 1);
        departmentId = d;
        cursor = (cursor + tries + 1) % order.length;
        break;
      }
    }
    return { ...r, rank: i + 1, departmentId };
  });
}

/** Fingerprint of rank, candidate, score and selection for every row, in rank order. */
export function meritHash(rows: MeritRow[]): string {
  const h = createHash('sha256');
  for (const r of rows) h.update(`${r.rank}|${r.applicationNo}|${r.normalised.toFixed(2)}|${r.departmentId ?? '-'}\n`);
  return h.digest('hex');
}
