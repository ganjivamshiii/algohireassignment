import { createHash } from 'node:crypto';

// Pure and deterministic so a rebuilt list can be hash-compared to a published one.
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

// The final key (application number) is unique, so ranking is a total order and fully reproducible.
export function rankCandidates(rows: MeritInput[]): MeritInput[] {
  return [...rows].sort(
    (a, b) =>
      b.normalised - a.normalised ||
      a.wrong - b.wrong ||
      (a.dob < b.dob ? -1 : a.dob > b.dob ? 1 : 0) ||
      (a.applicationNo < b.applicationNo ? -1 : a.applicationNo > b.applicationNo ? 1 : 0),
  );
}

// Round-robin over departments sorted by id, skipping full ones; candidates beyond total vacancies get null.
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

export function meritHash(rows: MeritRow[]): string {
  const h = createHash('sha256');
  for (const r of rows) h.update(`${r.rank}|${r.applicationNo}|${r.normalised.toFixed(2)}|${r.departmentId ?? '-'}\n`);
  return h.digest('hex');
}

// Derived from (revision, application) so a rebuilt merit row keeps the id it was published with.
export function meritRowId(revisionId: string, applicationNo: string): string {
  const h = createHash('sha256').update(`results.merit|${revisionId}|${applicationNo}`).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
