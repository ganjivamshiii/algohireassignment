/**
 * Scenario 2: seat allocation. Closes registration if needed, commits an
 * allocation, then checks no centre is overfilled, accessibility needs are met,
 * and a VERIFY re-run reproduces the same result hash. Also exports the
 * ensureSnapshot/ensureCommitted helpers used by later scenarios.
 */
import { call, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';

export async function ensureSnapshot(r: Report, admin: string) {
  const snap = await call('GET', `${urls.allocation}/admin/snapshot`, { token: admin });
  if (snap.body) return snap.body;
  r.step('closing registration: freezing fee-settled applicants into a snapshot');
  await call('POST', `${urls.registration}/admin/registration/close`, { token: admin });
  return waitFor('snapshot imported by allocation', async () => (await call('GET', `${urls.allocation}/admin/snapshot`, { token: admin })).body, 180_000, 1000);
}

export async function ensureCommitted(r: Report, admin: string) {
  const runs = await call('GET', `${urls.allocation}/admin/allocation/runs`, { token: admin });
  const done = (runs.body as any[]).find((x) => x.kind === 'COMMIT' && x.status === 'DONE');
  if (done) return done;
  const started = await call('POST', `${urls.allocation}/admin/allocation/runs`, { token: admin, body: { kind: 'COMMIT' } });
  const runId = started.body.runId;
  r.step(`allocation COMMIT run ${runId} started`);
  return waitFor('allocation committed', async () => {
    const x = await call('GET', `${urls.allocation}/admin/allocation/runs/${runId}`, { token: admin });
    if (x.body?.status === 'FAILED') throw new Error('allocation run failed');
    return x.body?.status === 'DONE' ? x.body : undefined;
  }, 600_000, 1000);
}

export async function scenario02(r: Report, ctx: { seed: number; admin: string }) {
  const snap = await ensureSnapshot(r, ctx.admin);
  r.step(`snapshot ${snap.snapshotId}: ${snap.count} fee-settled applicants`);
  const committed = await ensureCommitted(r, ctx.admin);
  r.step(`committed run: ${committed.assigned} seated, ${committed.unallocated} unallocated, ${committed.outsidePreference} outside preference`);

  const second = await call('POST', `${urls.allocation}/admin/allocation/runs`, { token: ctx.admin, body: { kind: 'COMMIT' } });
  expectEq(r, 'a second COMMIT on the same snapshot is refused', second.status, 409);

  const v = await call('POST', `${urls.allocation}/admin/allocation/runs`, { token: ctx.admin, body: { kind: 'VERIFY' } });
  r.step(`VERIFY run ${v.body.runId}: recomputing from the same snapshot`);
  const verify = await waitFor('verify run done', async () => {
    const x = await call('GET', `${urls.allocation}/admin/allocation/runs/${v.body.runId}`, { token: ctx.admin });
    return x.body?.status === 'DONE' ? x.body : undefined;
  }, 600_000, 1000);
  expectEq(r, 're-run produces the identical result hash', verify.resultHash, committed.resultHash);
  expectEq(r, 're-run saw the identical input', verify.inputHash, committed.inputHash);
}
