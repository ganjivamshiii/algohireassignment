/**
 * Shared exam-day setup for scoring/results scenarios: builds the hub plan with
 * the standard fault mix (EXAM_FAULTS), uploads sheets, drains the human review
 * queue, and drives scoring to completeness. Helpers are idempotent so scenarios
 * can run in any order.
 */
import { call, sleep, urls, waitFor } from '../client';
import type { Report } from '../report';
import { ensureCommitted, ensureSnapshot } from './s02-allocation';

export const EXAM_FAULTS = { unreadable: 3000, corrupt: 2, sheetsForAbsent: 5, offlineCentres: 2, breakAfter: 120 };

export async function scoringStatus(admin: string) {
  return (await call('GET', `${urls.scoring}/admin/scoring/status`, { token: admin })).body;
}

export function sheetCount(status: any, read?: string, flag?: string) {
  return (status.sheets as any[])
    .filter((s) => (!read || s.read_status === read) && (!flag || s.flag === flag))
    .reduce((a, s) => a + s.n, 0);
}

export async function hubState() {
  return (await call('GET', `${urls.hub}/_control/state`)).body;
}

export async function ensurePlan(r: Report, seed: number) {
  const st = await hubState();
  if (st.candidates) return st;
  const unreadable = EXAM_FAULTS.unreadable;
  const plan = await call('POST', `${urls.hub}/_control/exam`, {
    body: { seed, absentRate: 0.03, unreadable, corrupt: EXAM_FAULTS.corrupt, sheetsForAbsent: EXAM_FAULTS.sheetsForAbsent },
    timeoutMs: 300_000,
  });
  r.step(`exam held: ${plan.body.present} present, ${plan.body.absent} absent, ${plan.body.unreadable} faint sheets, ${plan.body.corrupt.length} corrupt images`);
  return plan.body;
}

export async function ensureUploaded(r: Report, ctx: { seed: number; admin: string }) {
  await ensureSnapshot(r, ctx.admin);
  await ensureCommitted(r, ctx.admin);
  const plan = await ensurePlan(r, ctx.seed);
  const status = await scoringStatus(ctx.admin);
  const total = (status.sheets as any[]).reduce((a, s) => a + s.n, 0) + status.rejectedImages;
  if (total > 0) return { plan, fresh: false };

  const att = await call('POST', `${urls.hub}/_control/attendance`, { body: { offlineCentres: EXAM_FAULTS.offlineCentres }, timeoutMs: 300_000 });
  r.step(`attendance sent; centres ${att.body.heldCentres.join(', ')} are offline (held back)`);

  const up = await call('POST', `${urls.hub}/_control/upload`, { body: { batchSize: 500, breakAfter: EXAM_FAULTS.breakAfter, duplicateBatch: true } });
  r.step(`hub upload started: ${up.body.sheets} sheets in ${up.body.batches} batches; connection set to drop after ${EXAM_FAULTS.breakAfter} sheets`);
  const broken = await waitFor('upload breaks', async () => {
    const s = (await call('GET', `${urls.hub}/_control/runs/${up.body.runId}`)).body;
    return s.status === 'BROKEN' || s.status === 'DONE' ? s : undefined;
  }, 120_000);
  r.check('upload broke halfway through the first batch', broken.status === 'BROKEN', broken);
  r.step(`hub resumes upload: ${broken.error}`);
  await call('POST', `${urls.hub}/_control/runs/${up.body.runId}/resume`);
  const done = await waitFor('upload finished', async () => {
    const s = (await call('GET', `${urls.hub}/_control/runs/${up.body.runId}`)).body;
    if (s.status === 'BROKEN') throw new Error(s.error);
    return s.status === 'DONE' ? s : undefined;
  }, 900_000, 1000);
  r.step(`upload complete (${done.uploaded} transfers incl. the duplicate batch)`);
  await waitIngested(ctx.admin, up.body.sheets);
  return { plan, fresh: true, sheets: up.body.sheets };
}

export async function waitIngested(admin: string, expected: number) {
  return waitFor(`${expected} images ingested`, async () => {
    const s = await scoringStatus(admin);
    const n = (s.sheets as any[]).reduce((a, x) => a + x.n, 0) + s.rejectedImages;
    return n >= expected ? s : undefined;
  }, 900_000, 1500);
}

export function parseFaintSheet(svg: string): string {
  const out: string[] = Array(150).fill('-');
  const rows = [...svg.matchAll(/<text x="(\d+)" y="(\d+)">(\d+) A B C D<\/text>(?:<circle cx="(\d+)")?/g)];
  for (const m of rows) {
    if (!m[4]) continue;
    const q = Number(m[3]);
    const i = Math.round((Number(m[4]) - Number(m[1]) - 33) / 12);
    out[q - 1] = 'ABCD'[i]!;
  }
  return out.join('');
}

export async function clearReviewQueue(r: Report, admin: string) {
  let reviewed = 0;
  for (;;) {
    const q = (await call('GET', `${urls.scoring}/admin/review-queue?limit=200`, { token: admin })).body;
    if (!q.items.length) break;
    await Promise.all(
      q.items.map(async (it: any) => {
        const img = await call('GET', `${urls.scoring}/admin/sheets/${it.id}/image?raw=1`, { token: admin });
        await call('POST', `${urls.scoring}/admin/review/${it.id}`, { token: admin, body: { responses: parseFaintSheet(String(img.body)) } });
      }),
    );
    reviewed += q.items.length;
  }
  if (reviewed) r.step(`reviewers keyed in ${reviewed} sheets by reading the faint bubbles`);
  return reviewed;
}

export async function makeComplete(r: Report, admin: string) {
  await clearReviewQueue(r, admin);
  const hub = await hubState();
  await call('POST', `${urls.hub}/_control/attendance/release`, { timeoutMs: 300_000 });
  const status = await scoringStatus(admin);
  const missing = status.completeness.shifts.reduce((a: number, s: any) => a + s.presentWithoutSheet, 0);
  if (missing > 0 && hub.corrupt?.length) {
    await call('POST', `${urls.hub}/_control/rescan`, { body: { applicationNos: hub.corrupt }, timeoutMs: 120_000 });
    r.step(`corrupt sheets rescanned at the hub: ${hub.corrupt.join(', ')}`);
  }
  return waitFor('every present candidate scored against the current key', async () => {
    const s = await scoringStatus(admin);
    const shifts = s.completeness.shifts as any[];
    const ok = shifts.every((x) => x.needsReview === 0 && x.awaitingAttendance === 0 && x.presentWithoutSheet === 0 && x.unscored === 0);
    return ok ? s : undefined;
  }, 600_000, 2000);
}

export async function waitProcess(admin: string, processId: string, timeoutMs = 900_000) {
  return waitFor(`process ${processId} done`, async () => {
    const p = (await call('GET', `${urls.scoring}/admin/processes/${processId}`, { token: admin })).body;
    return p.state === 'DONE' ? p : undefined;
  }, timeoutMs, 2000);
}

export { sleep };
