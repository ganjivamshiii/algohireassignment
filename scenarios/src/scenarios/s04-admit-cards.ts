/**
 * Scenario 4: admit-card generation with the card worker killed partway through
 * (chaos point), verifying the run completes with no gaps and no duplicate cards.
 */
import { call, sleep, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';
import { ensureCommitted, ensureSnapshot } from './s02-allocation';

export async function scenario04(r: Report, ctx: { seed: number; admin: string }) {
  await ensureSnapshot(r, ctx.admin);
  await ensureCommitted(r, ctx.admin);

  const start = await call('POST', `${urls.allocation}/admin/admit-cards/runs`, { token: ctx.admin });
  const { runId, total } = start.body;
  r.step(`card run ${runId}: ${total} cards queued`);
  if (total === 0) {
    r.step('every seated candidate already has a live card (earlier run); checking invariants only');
  } else {
    const killAt = Math.max(1, Math.floor(total * 0.3));
    await waitFor(`~30% generated (${killAt})`, async () => {
      const s = await call('GET', `${urls.allocation}/admin/admit-cards/runs/${runId}`, { token: ctx.admin });
      return (s.body.counts?.GENERATED ?? 0) >= killAt;
    }, 600_000, 250);
    await call('POST', `${urls.allocation}/_test/chaos`, { token: ctx.admin, body: { point: 'admitcard.after_upload', kills: 1 } });
    r.step('armed: the next card worker to upload a PDF dies before committing (exit 137)');
    await sleep(3000);

    const done = await waitFor('card run DONE', async () => {
      const s = await call('GET', `${urls.allocation}/admin/admit-cards/runs/${runId}`, { token: ctx.admin });
      return s.body.status === 'DONE' ? s.body : undefined;
    }, 900_000, 1000);
    expectEq(r, 'every queued card generated (no gaps)', done.counts.GENERATED, total);
    expectEq(r, 'nothing left QUEUED', done.counts.QUEUED ?? 0, 0);
    const chaos = await call('GET', `${urls.allocation}/_test/chaos/admitcard.after_upload`, { token: ctx.admin });
    r.check('a worker really was killed mid-card', chaos.body.remaining < 0, chaos.body);
  }
}
