/**
 * Scenario 3: a centre is cancelled after admit cards were issued.
 * Everyone seated there is moved (accessibility respected, shift kept), old cards stop
 * verifying, new cards are generated urgently, and each person gets exactly one message.
 */
import { call, sleep, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';
import { ensureCommitted } from './s02-allocation';

type Ctx = { seed: number; admin: string };

async function ensureCards(r: Report, admin: string) {
  const run = (await call('POST', `${urls.allocation}/admin/admit-cards/runs`, { token: admin })).body;
  await waitFor('admit cards generated', async () => {
    const s = (await call('GET', `${urls.allocation}/admin/admit-cards/runs/${run.runId}`, { token: admin })).body;
    return s.status === 'DONE' ? s : undefined;
  }, 600_000, 2000);
  if (run.total) r.step(`${run.total} admit cards generated first`);
}

async function rosterOf(admin: string, centre: string) {
  const all: any[] = [];
  let after = '';
  for (;;) {
    const page = (await call('GET', `${urls.allocation}/admin/roster?limit=5000&centre=${centre}&after=${after}`, { token: admin })).body as any[];
    all.push(...page);
    if (page.length < 5000) return all;
    after = page[page.length - 1].application_no;
  }
}

export async function scenario03(r: Report, ctx: Ctx) {
  await ensureCommitted(r, ctx.admin);
  await ensureCards(r, ctx.admin);

  const occ = (await call('GET', `${urls.allocation}/admin/centres/occupancy`, { token: ctx.admin })).body as any[];
  const byCentre = new Map<string, number>();
  for (const o of occ) if (o.status === 'ACTIVE') byCentre.set(o.code, (byCentre.get(o.code) ?? 0) + o.assigned);
  const [code, seated] = [...byCentre.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const before = await rosterOf(ctx.admin, code);
  r.step(`cancelling centre ${code}, which seats ${seated} candidates across all shifts`);

  const sample = before.slice(0, 40);
  const oldTokens = new Map<string, string>();
  for (const p of sample) {
    const c = (await call('GET', `${urls.allocation}/applicants/${p.applicant_id}/admit-card`, { token: ctx.admin })).body;
    oldTokens.set(p.applicant_id, c.verifyToken);
  }

  const res = await call('POST', `${urls.allocation}/admin/centres/${code}/cancel`, { token: ctx.admin, body: { reason: 'building declared unsafe' } });
  r.step(`relocation: ${res.body.moved} moved, ${res.body.unplaced} could not be placed, ${res.body.cardsQueued} new cards queued`);
  expectEq(r, 'everyone at the centre was moved or reported', res.body.moved + res.body.unplaced, before.length);
  const again = await call('POST', `${urls.allocation}/admin/centres/${code}/cancel`, { token: ctx.admin, body: { reason: 'building declared unsafe' } });
  r.check('cancelling twice changes nothing', again.body.alreadyCancelled === true && again.body.runId === res.body.runId, again.body);

  const left = await rosterOf(ctx.admin, code);
  expectEq(r, 'nobody is still seated at the cancelled centre', left.length, 0);

  const cards = await waitFor('new cards ready for everyone moved', async () => {
    const out = await Promise.all(before.map((p) => call('GET', `${urls.allocation}/applicants/${p.applicant_id}/admit-card`, { token: ctx.admin }).then((x) => x.body)));
    return out.every((c) => c.state === 'READY' || c.state === 'REVOKED') ? out : undefined;
  }, 300_000, 3000);
  const ready = cards.filter((c) => c.state === 'READY');
  expectEq(r, 'every moved candidate has a new card ready', ready.length, res.body.moved);
  r.check('new cards are a new version', ready.every((c) => c.version >= 2), ready.slice(0, 3));

  let oldValid = 0;
  let newValid = 0;
  for (const p of sample) {
    const old = (await call('GET', `${urls.allocation}/verify/admit-card/${oldTokens.get(p.applicant_id)}`)).body;
    if (old.valid) oldValid++;
    const cur = (await call('GET', `${urls.allocation}/applicants/${p.applicant_id}/admit-card`, { token: ctx.admin })).body;
    if (cur.verifyToken) {
      const v = (await call('GET', `${urls.allocation}/verify/admit-card/${cur.verifyToken}`)).body;
      if (v.valid && v.centre !== code) newValid++;
    }
  }
  expectEq(r, 'old cards no longer verify at the gate', oldValid, 0);
  expectEq(r, 'new cards verify, at a different centre', newValid, sample.filter((p) => cards[before.indexOf(p)].state === 'READY').length);

  const reach = await waitFor('reissue messages created', async () => {
    const x = (await call('GET', `${urls.notifications}/admin/notifications/reach?kind=ADMIT_CARD&ref=v2`, { token: ctx.admin })).body;
    return x.audience >= res.body.moved ? x : undefined;
  }, 120_000, 2000);
  expectEq(r, 'exactly the moved candidates are told', reach.audience, res.body.moved);
  await sleep(2000);
  let multi = 0;
  for (const p of sample) {
    const n = ((await call('GET', `${urls.notifications}/admin/notifications/candidate/${p.application_no}`, { token: ctx.admin })).body as any[]).filter((x) => x.kind === 'ADMIT_CARD' && x.channel === 'SMS');
    if (n.length !== 1) multi++;
  }
  expectEq(r, 'each sampled candidate got exactly one reissue SMS', multi, 0);
}
