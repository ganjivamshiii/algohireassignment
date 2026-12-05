/**
 * Scanning and scoring scenarios: interrupted/duplicate uploads (7), mass human
 * review (8), late/out-of-order attendance (15), corrupt images (16), objections
 * and refunds (9), revised keys with explanation (10), and a worker crash during
 * rescoring (11).
 */
import { rng } from '@ph/common';
import { call, loginCandidate, sleep, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';
import { clearReviewQueue, EXAM_FAULTS, ensureUploaded, hubState, makeComplete, scoringStatus, sheetCount, waitProcess } from './exam';

type Ctx = { seed: number; admin: string };

export async function scenario07(r: Report, ctx: Ctx) {
  const up = await ensureUploaded(r, ctx);
  const st = await scoringStatus(ctx.admin);
  const hub = await hubState();
  const expected = hub.present + hub.sheetsForAbsent.length - hub.corrupt.length;
  if (!up.fresh) {
    r.step('sheets already uploaded; the hub re-sends a batch under a new reference and drops halfway again');
    const again = await call('POST', `${urls.hub}/_control/upload`, { body: { batchSize: 500, breakAfter: 50, batchPrefix: `replay-${Date.now()}` } });
    await waitFor('replay broke', async () => ((await call('GET', `${urls.hub}/_control/runs/${again.body.runId}`)).body.status === 'BROKEN' ? true : undefined), 120_000);
    await call('POST', `${urls.hub}/_control/runs/${again.body.runId}/resume`);
    await waitFor('replay done', async () => ((await call('GET', `${urls.hub}/_control/runs/${again.body.runId}`)).body.status === 'DONE' ? true : undefined), 900_000, 1000);
    await sleep(5000);
  }
  const after = await scoringStatus(ctx.admin);
  const sheets = (after.sheets as any[]).reduce((a, s) => a + s.n, 0);
  expectEq(r, 'one sheet per uploaded image: nothing lost, nothing doubled', sheets, expected);
  r.check('re-uploads did not add sheets', sheets === (st.sheets as any[]).reduce((a: number, s: any) => a + s.n, 0) || up.fresh, { before: st.sheets, after: after.sheets });
}

export async function scenario08(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const st = await scoringStatus(ctx.admin);
  const inReview = sheetCount(st, 'NEEDS_REVIEW');
  const scoredBefore = st.completeness.shifts.reduce((a: number, s: any) => a + s.scored, 0);
  r.step(`${inReview} sheets in the human review queue, ${scoredBefore} sheets already scored`);
  if (inReview > 0) {
    expectEq(r, 'unreadable sheets went to the review queue', inReview, EXAM_FAULTS.unreadable);
    r.check('the rest were scored without waiting for review', scoredBefore > 0, scoredBefore);
    r.check('normalisation is blocked while sheets await review', st.completeness.complete === false);
  }
  await clearReviewQueue(r, ctx.admin);
  const after = await waitFor('reviewed sheets scored', async () => {
    const s = await scoringStatus(ctx.admin);
    return sheetCount(s, 'NEEDS_REVIEW') === 0 && s.completeness.shifts.every((x: any) => x.unscored === 0) ? s : undefined;
  }, 300_000, 2000);
  expectEq(r, 'review queue empty', sheetCount(after, 'NEEDS_REVIEW'), 0);
}

export async function scenario15(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const hub = await hubState();
  let st = await scoringStatus(ctx.admin);
  const awaiting = sheetCount(st, 'READ', 'AWAITING_ATTENDANCE');
  r.step(`${awaiting} sheets wait for attendance from offline centres (not scored)`);
  await call('POST', `${urls.hub}/_control/attendance/release`, { timeoutMs: 300_000 });
  r.step('offline centres come back: attendance arrives hours late, newest records first, then stale ones');
  st = await waitFor('attendance applied', async () => {
    const s = await scoringStatus(ctx.admin);
    return sheetCount(s, 'READ', 'AWAITING_ATTENDANCE') === 0 ? s : undefined;
  }, 300_000, 2000);
  expectEq(r, 'no sheet left waiting for attendance', sheetCount(st, 'READ', 'AWAITING_ATTENDANCE'), 0);
  const absentFlagged = sheetCount(st, undefined, 'ABSENT');
  expectEq(r, 'sheets for absent candidates are flagged, not scored', absentFlagged, hub.sheetsForAbsent.length);
  const sample = hub.sheetsForAbsent[0];
  if (sample) {
    const sh = await call('GET', `${urls.scoring}/candidates/${sample}/sheet`, { token: ctx.admin });
    expectEq(r, `absent candidate ${sample} has no score`, sh.body.scores.length, 0);
  }
  const alerts = await call('GET', `${urls.scoring}/_ops/alerts`, { token: ctx.admin });
  r.check('someone was told about sheets for absent candidates', (alerts.body as any[]).some((a) => a.kind === 'scan.sheet_for_absent'));
}

export async function scenario16(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const hub = await hubState();
  const st = await scoringStatus(ctx.admin);
  r.step(`${st.rejectedImages} corrupt image(s) rejected while ${sheetCount(st)} sheets flowed past them`);
  r.check('corrupt images were rejected, not stuck', st.rejectedImages >= hub.corrupt.length, st.rejectedImages);
  r.check('everything behind them was ingested', sheetCount(st) >= hub.present - hub.corrupt.length);
  const alerts = await call('GET', `${urls.scoring}/_ops/alerts`, { token: ctx.admin });
  r.check('an alert was raised for the corrupt image', (alerts.body as any[]).some((a) => a.kind === 'scan.corrupt_image'));
  r.check('the failed job is in the dead-letter queue (alert)', (alerts.body as any[]).some((a) => a.kind === 'job.dead_lettered'));
  if (hub.corrupt.length) {
    await call('POST', `${urls.hub}/_control/rescan`, { body: { applicationNos: hub.corrupt }, timeoutMs: 120_000 });
    r.step('hub rescans the damaged sheets');
    await waitFor('rescans ingested', async () => {
      for (const no of hub.corrupt) {
        const s = await call('GET', `${urls.scoring}/candidates/${no}/sheet`, { token: ctx.admin });
        if (s.status !== 200) return undefined;
      }
      return true;
    }, 120_000, 1000);
    r.check('rescanned sheets are now on record', true);
  }
}

const UPHELD = [
  { shiftId: 1, q: 10, kind: 'answer' },
  { shiftId: 1, q: 20, kind: 'answer' },
  { shiftId: 2, q: 30, kind: 'answer' },
  { shiftId: 3, q: 40, kind: 'drop' },
];
const REJECTED_QS = [5, 15, 25, 35];

export async function scenario09(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const key1 = (await call('GET', `${urls.scoring}/keys/1`)).body;
  if (key1.status !== 'PROVISIONAL') {
    r.step('final key already published: the objection window is closed; checking refunds only');
    await checkObjectionRefunds(r, ctx);
    return;
  }
  const target = Number(process.env.OBJECTIONS ?? 12000);
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=5000`, { token: ctx.admin })).body as any[];
  const perPerson = 3;
  const chosen = people.slice(0, Math.ceil((target / perPerson) * 1.1));
  await call('POST', `${urls.gateway}/_faults`, { body: { callbackCount: 2 } });
  r.step(`${chosen.length} candidates file ${perPerson} objections each (gateway sends every callback twice)`);
  const rand = rng(ctx.seed + 9);
  let filed = 0;
  let skipped = 0;
  const queue = [...chosen];
  await Promise.all(
    Array.from({ length: 24 }, async () => {
      while (queue.length) {
        const p = queue.shift()!;
        const c = await loginCandidate(p.applicationNo, p.dob);
        const sheet = await call('GET', `${urls.scoring}/candidates/${p.applicationNo}/sheet`, { token: c.token });
        if (sheet.status !== 200) {
          skipped++;
          continue;
        }
        const shiftId = sheet.body.shiftId;
        const qs = [...UPHELD.filter((u) => u.shiftId === shiftId).map((u) => u.q), ...REJECTED_QS].slice(0, perPerson);
        while (qs.length < perPerson) qs.push(50 + qs.length);
        for (const q of qs) {
          if (filed >= target) return;
          const o = await call('POST', `${urls.scoring}/objections`, { token: c.token, body: { q, claimedAnswer: rand.pick(['A', 'B', 'C', 'D']) } });
          if (o.status !== 201) continue;
          const pay = await call('POST', `${urls.registration}/applicants/${c.applicantId}/payments`, { token: c.token, body: { objectionId: o.body.id } });
          if (pay.status >= 300) continue;
          await call('POST', `${urls.gateway}/orders/${pay.body.paymentId}/pay`, { body: { result: 'SUCCESS' } });
          filed++;
        }
      }
    }),
  );
  r.step(`${filed} objections filed and paid (${skipped} candidates had no sheet)`);
  await waitFor('all objection payments recorded', async () => {
    const s = await scoringStatus(ctx.admin);
    return (s.objections.PENDING_PAYMENT ?? 0) === 0 ? s : undefined;
  }, 300_000, 2000);
  await call('POST', `${urls.gateway}/_reset`);

  const key = async (s: number) => (await call('GET', `${urls.scoring}/keys/${s}`)).body.items;
  for (const u of UPHELD) {
    const items = await key(u.shiftId);
    const cur = items[u.q - 1].accepted[0];
    const body = u.kind === 'drop' ? { shiftId: u.shiftId, q: u.q, decision: 'UPHELD', dropped: true } : { shiftId: u.shiftId, q: u.q, decision: 'UPHELD', accepted: ['ABCD'[('ABCD'.indexOf(cur) + 1) % 4]] };
    await call('POST', `${urls.scoring}/admin/objections/decisions`, { token: ctx.admin, body });
  }
  for (const s of [1, 2, 3]) for (const q of REJECTED_QS) await call('POST', `${urls.scoring}/admin/objections/decisions`, { token: ctx.admin, body: { shiftId: s, q, decision: 'REJECTED' } });
  const again = await call('POST', `${urls.scoring}/admin/objections/decisions`, { token: ctx.admin, body: { shiftId: 1, q: 10, decision: 'UPHELD', accepted: ['A'] } });
  expectEq(r, 'a question cannot be decided twice', again.status, 409);
  r.step('experts upheld 3 answer changes and 1 drop; rejected the rest');
  await checkObjectionRefunds(r, ctx);
}

async function checkObjectionRefunds(r: Report, ctx: Ctx) {
  const st = await scoringStatus(ctx.admin);
  const upheld = st.objections.UPHELD ?? 0;
  const ledger = await waitFor('refunds settled at the gateway', async () => {
    const l = (await call('GET', `${urls.gateway}/_ledger`)).body;
    const refunds = (l.entries as any[]).filter((e) => String(e.purpose).startsWith('OBJECTION:')).reduce((a, e) => a + e.refunds, 0);
    return refunds >= upheld ? { l, refunds } : undefined;
  }, 300_000, 2000);
  expectEq(r, `every upheld objection refunded (${upheld})`, ledger.refunds, upheld);
  const multi = (ledger.l.entries as any[]).filter((e) => String(e.purpose).startsWith('OBJECTION:') && e.refunds > 1);
  expectEq(r, 'no objection refunded twice', multi.length, 0);
  const rejectedRefunded = (ledger.l.entries as any[]).filter((e) => String(e.purpose).startsWith('OBJECTION:') && e.refunds > 0).length;
  expectEq(r, 'only upheld objections were refunded', rejectedRefunded, upheld);
}

async function publishFinal(r: Report, ctx: Ctx, chaos: boolean) {
  const key1 = (await call('GET', `${urls.scoring}/keys/1`)).body;
  if (key1.status === 'FINAL') return undefined;
  await makeComplete(r, ctx.admin);
  const decided = (await scoringStatus(ctx.admin)).objections.UPHELD ?? 0;
  const body = decided
    ? { reason: 'revised key after objections' }
    : {
        reason: 'revised key: 3 answers changed, 1 question dropped',
        changes: {
          '1': [{ q: 10, accepted: ['A', 'B', 'C', 'D'].filter((x) => x !== key1.items[9].accepted[0]).slice(0, 1) }, { q: 20, accepted: ['A', 'C'] }],
          '2': [{ q: 30, accepted: ['D'] }],
          '3': [{ q: 40, dropped: true }],
        },
      };
  if (chaos) {
    await call('POST', `${urls.scoring}/_test/chaos`, { token: ctx.admin, body: { point: 'scoring.mid_chunk', kills: 1 } });
    r.step('armed: a scoring worker dies halfway through a re-scoring chunk');
  }
  const res = await call('POST', `${urls.scoring}/admin/keys/final`, { token: ctx.admin, body });
  r.check('final key published', res.status === 202, res.body);
  r.step(`final keys v${res.body.keys?.map((k: any) => k.version).join('/')}; process ${res.body.processId}: re-score -> re-normalise`);
  return res.body.processId as string;
}

async function checkRescore(r: Report, ctx: Ctx, processId: string) {
  const p = await waitProcess(ctx.admin, processId);
  for (const run of p.runs) expectEq(r, `shift ${run.shift_id}: all ${run.total} sheets re-scored`, run.done, run.total);
  const st = await scoringStatus(ctx.admin);
  r.check('every present candidate scored against the final key', st.completeness.complete, st.completeness.shifts);
  return { p, st };
}

export async function scenario10(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const processId = await publishFinal(r, ctx, false);
  if (processId) await checkRescore(r, ctx, processId);
  const st = await scoringStatus(ctx.admin);
  r.check('a normalisation version exists', st.normalisationVersions.length > 0, st.normalisationVersions);

  const k = async (s: number, v: number) => (await call('GET', `${urls.scoring}/keys/${s}?version=${v}`)).body.items as any[];
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=60`, { token: ctx.admin })).body as any[];
  let checked = 0;
  for (const p of people) {
    const sh = await call('GET', `${urls.scoring}/candidates/${p.applicationNo}/sheet`, { token: ctx.admin });
    if (sh.status !== 200 || sh.body.scores.length < 2) continue;
    const [prov, fin] = [sh.body.scores[0], sh.body.scores[sh.body.scores.length - 1]];
    const before = await k(sh.body.shiftId, prov.key_version);
    const after = await k(sh.body.shiftId, fin.key_version);
    let delta = 0;
    const val = (item: any, a: string) => (item.dropped ? 1 : a === '-' ? 0 : item.accepted.includes(a) ? 1 : -0.25);
    for (let i = 0; i < 150; i++) delta += val(after[i], sh.body.responses[i]) - val(before[i], sh.body.responses[i]);
    if (Math.abs(fin.raw - prov.raw - delta) > 1e-9) {
      r.check(`marks change for ${p.applicationNo} explained by the key change`, false, { prov: prov.raw, fin: fin.raw, delta });
      return;
    }
    checked++;
  }
  r.check(`for ${checked} sampled candidates, final - provisional marks = the effect of the changed questions`, checked > 0);
}

export async function scenario11(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  let processId = await publishFinal(r, ctx, true);
  if (!processId) {
    await call('POST', `${urls.scoring}/_test/chaos`, { token: ctx.admin, body: { point: 'scoring.mid_chunk', kills: 1 } });
    const res = await call('POST', `${urls.scoring}/admin/rescore`, { token: ctx.admin, body: { reason: 'scenario 11: verification re-score with a crash' } });
    processId = res.body.processId as string;
    r.step(`final key already out: verification re-score ${processId} with a worker crash armed`);
  }
  await checkRescore(r, ctx, processId);
  const chaos = await call('GET', `${urls.scoring}/_test/chaos/scoring.mid_chunk`, { token: ctx.admin });
  r.check('a scoring worker really was killed mid-chunk', chaos.body.remaining < 0, chaos.body);
}
