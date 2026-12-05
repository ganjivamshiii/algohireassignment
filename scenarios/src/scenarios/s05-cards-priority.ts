// Scenarios 5 and 6: urgent photo change and status polling during a bulk run; a re-render backlog keeps the queue deep.
// A fresh random photo each run, so re-running on the same stack is still a real change.
import { call, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';
import { noisePng } from '../png';
import { ensureCommitted } from './s02-allocation';

type Ctx = { seed: number; admin: string };

async function ensureCards(admin: string) {
  const run = (await call('POST', `${urls.allocation}/admin/admit-cards/runs`, { token: admin })).body;
  await waitFor('admit cards generated', async () => {
    const s = (await call('GET', `${urls.allocation}/admin/admit-cards/runs/${run.id}`, { token: admin })).body;
    return s.status === 'DONE' ? s : undefined;
  }, 600_000, 2000);
}

const cardOf = async (admin: string, id: string) => (await call('GET', `${urls.allocation}/applicants/${id}/admit-card`, { token: admin })).body;
const runOf = async (admin: string, id: string) => (await call('GET', `${urls.allocation}/admin/admit-cards/runs/${id}`, { token: admin })).body;

async function waitRunDone(admin: string, runId: string) {
  return waitFor('backlog run finished', async () => {
    const s = await runOf(admin, runId);
    return s.status === 'DONE' ? s : undefined;
  }, 900_000, 2000);
}

export async function scenario05(r: Report, ctx: Ctx) {
  await ensureCommitted(r, ctx.admin);
  await ensureCards(ctx.admin);
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=500`, { token: ctx.admin })).body as any[];
  let target: any;
  let before: any;
  for (const p of people) {
    before = await cardOf(ctx.admin, p.id);
    if (before.state === 'READY') {
      target = p;
      break;
    }
  }
  r.step(`candidate ${target.applicationNo} holds card version ${before.version}`);

  const backlog = (await call('POST', `${urls.allocation}/_test/admit-cards/backlog`, { token: ctx.admin, body: { exclude: [target.id] } })).body;
  r.step(`bulk backlog: ${backlog.total} cards in ${backlog.chunks} chunks queued at bulk priority`);
  const t0 = Date.now();
  const photo = await call('POST', `${urls.registration}/applicants/${target.id}/photo`, { token: ctx.admin, body: { imageBase64: noisePng(8, 10).toString('base64'), contentType: 'image/png' } });
  r.step(`candidate uploads a new photo (version ${photo.body.photoVersion})`);

  const fresh = await waitFor('urgent card ready', async () => {
    const c = await cardOf(ctx.admin, target.id);
    return c.state === 'READY' && c.version > before.version ? c : undefined;
  }, 300_000, 250);
  const urgentSecs = (Date.now() - t0) / 1000;
  const mid = await runOf(ctx.admin, backlog.id);
  const stillQueued = mid.counts?.QUEUED ?? 0;
  r.step(`new card v${fresh.version} ready after ${urgentSecs.toFixed(1)}s while ${stillQueued} bulk cards were still waiting`);
  r.check('the urgent card overtook the bulk backlog', stillQueued > 0, { stillQueued, backlog: backlog.total });
  r.check('the urgent card was ready within 15 seconds', urgentSecs < 15, urgentSecs);

  const done = await waitRunDone(ctx.admin, backlog.id);
  const bulkSecs = (Date.now() - t0) / 1000;
  r.step(`bulk backlog finished after ${bulkSecs.toFixed(0)}s`);
  r.check('urgent card finished well before the backlog', urgentSecs < bulkSecs / 2, { urgentSecs, bulkSecs });
  expectEq(r, 'backlog completed with no card left behind', done.counts?.QUEUED ?? 0, 0);

  const oldV = (await call('GET', `${urls.allocation}/verify/admit-card/${before.verifyToken}`)).body;
  const newV = (await call('GET', `${urls.allocation}/verify/admit-card/${fresh.verifyToken}`)).body;
  expectEq(r, 'the card with the old photo no longer verifies', oldV.valid, false);
  expectEq(r, 'the new card verifies', newV.valid, true);
  const msgs = await waitFor('reissue message', async () => {
    const n = ((await call('GET', `${urls.notifications}/admin/notifications/candidate/${target.applicationNo}`, { token: ctx.admin })).body as any[]).filter(
      (x) => x.kind === 'ADMIT_CARD' && x.ref === `v${fresh.version}` && x.channel === 'SMS',
    );
    return n.length ? n : undefined;
  }, 60_000, 1000);
  expectEq(r, 'the candidate is told exactly once', msgs.length, 1);
}

export async function scenario06(r: Report, ctx: Ctx) {
  await ensureCommitted(r, ctx.admin);
  await ensureCards(ctx.admin);
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=5000`, { token: ctx.admin })).body as any[];
  const backlog = (await call('POST', `${urls.allocation}/_test/admit-cards/backlog`, { token: ctx.admin, body: {} })).body;
  r.step(`bulk run of ${backlog.total} cards started; ${people.length} candidates start checking their status`);

  const start = await runOf(ctx.admin, backlog.id);
  const tracked = people[people.length - 1];
  const aheadSeen: number[] = [];
  const lat: number[] = [];
  let errors = 0;
  let wrong = 0;
  const until = Date.now() + 20_000;
  await Promise.all(
    Array.from({ length: 50 }, async (_, w) => {
      let i = w;
      while (Date.now() < until) {
        const p = people[i % people.length];
        i += 50;
        const t = performance.now();
        const res = await call('GET', `${urls.allocation}/applicants/${p.id}/admit-card`, { token: ctx.admin }).catch(() => ({ status: 0, body: null }) as any);
        lat.push(performance.now() - t);
        if (res.status !== 200) errors++;
        else if (res.body.state === 'READY' && !res.body.downloadUrl) wrong++;
        else if (res.body.state === 'QUEUED' && typeof res.body.cardsAhead !== 'number') wrong++;
        if (p === tracked && res.body?.state === 'QUEUED') aheadSeen.push(res.body.cardsAhead);
      }
    }),
  );
  const mid = await runOf(ctx.admin, backlog.id);
  lat.sort((a, b) => a - b);
  const pct = (q: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * q))].toFixed(0);
  r.step(`${lat.length} status checks in 20s (${Math.round(lat.length / 20)}/s): p50 ${pct(0.5)}ms, p95 ${pct(0.95)}ms, p99 ${pct(0.99)}ms`);
  expectEq(r, 'no status check failed', errors, 0);
  expectEq(r, 'every answer was consistent (READY has a link, QUEUED has a position)', wrong, 0);
  r.check('p95 status latency under 500ms', Number(pct(0.95)) < 500, pct(0.95));
  const generatedDuring = (start.counts?.QUEUED ?? backlog.total) - (mid.counts?.QUEUED ?? 0);
  r.check('generation kept going under the polling load', generatedDuring > 0, { generatedDuring });
  r.check("a waiting candidate's position only moves forward", aheadSeen.every((v, i) => i === 0 || v <= aheadSeen[i - 1]), aheadSeen.slice(0, 10));
  const done = await waitRunDone(ctx.admin, backlog.id);
  expectEq(r, 'run finished with every card generated', done.counts?.QUEUED ?? 0, 0);
}
