// Results scenarios 12 (publish with scoring down), 13 (SMS throttling and WhatsApp fallback), 14 (correction with departments down), 18 (rebuild merit list).
import { call, sleep, urls, waitFor, waitHealthy } from '../client';
import { dockerAvailable, startService, stopService } from '../docker';
import { expectEq, type Report } from '../report';
import { ensureUploaded, makeComplete, scoringStatus, waitProcess } from './exam';

type Ctx = { seed: number; admin: string };
const SCORING_SERVICES = ['scoring-api', 'scoring-worker', 'scan-worker'];

async function clockNow(admin: string) {
  return new Date((await call('GET', `${urls.registration}/_test/clock`, { token: admin })).body.now);
}

async function setClock(admin: string, at: Date) {
  await call('POST', `${urls.registration}/_test/clock`, { token: admin, body: { now: at.toISOString() } });
}

async function replays(admin: string) {
  await call('POST', `${urls.registration}/admin/events/replay`, { token: admin, body: { service: 'results', types: ['registration.RegistrationClosed'] } });
  await call('POST', `${urls.registration}/admin/events/replay`, { token: admin, body: { service: 'notifications', types: ['registration.RegistrationClosed'] } });
  await call('POST', `${urls.scoring}/admin/events/replay`, { token: admin, body: { service: 'results', types: ['scoring.NormalisationCompleted'] } });
}

async function samplePeople(admin: string, n: number) {
  return (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=${n}`, { token: admin })).body as any[];
}

function lookupAll(people: any[]) {
  return Promise.all(people.map((p) => call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`)));
}

export async function ensureNormalised(r: Report, ctx: Ctx) {
  await ensureUploaded(r, ctx);
  const key1 = (await call('GET', `${urls.scoring}/keys/1`)).body;
  if (key1.status !== 'FINAL') {
    await makeComplete(r, ctx.admin);
    const res = await call('POST', `${urls.scoring}/admin/keys/final`, { token: ctx.admin, body: { reason: 'final key' } });
    await waitProcess(ctx.admin, res.body.processId);
  }
  return scoringStatus(ctx.admin);
}

export async function ensurePublished(r: Report, ctx: Ctx) {
  const revs = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  if (revs.some((x) => x.status === 'PUBLISHED')) return revs;
  await ensureNormalised(r, ctx);
  await replays(ctx.admin);
  await call('POST', `${urls.scoring}/_test/faults/normalisation`, { token: ctx.admin, body: { skewShift: 2 } });
  const p = await call('POST', `${urls.scoring}/admin/normalisation`, { token: ctx.admin, body: { reason: 'normalisation for publication' } });
  const done = await waitProcess(ctx.admin, p.body.processId);
  r.step(`normalisation ${done.normVersionId} prepared for publication (shift 2's statistics are silently wrong; found later in scenario 14)`);
  const now = await clockNow(ctx.admin);
  const publishAt = new Date(Math.ceil((now.getTime() + 10 * 60_000) / 60_000) * 60_000);
  const sched = await waitFor('revision scheduled', async () => {
    const s = await call('POST', `${urls.results}/admin/results/revisions`, { token: ctx.admin, body: { normVersionId: done.normVersionId, publishAt: publishAt.toISOString(), reason: 'result published' } });
    if (s.status === 404 || s.status === 409) return undefined;
    if (s.status !== 201) throw new Error(JSON.stringify(s.body));
    return s.body;
  }, 120_000, 2000);
  r.step(`revision ${sched.revisionNo} (${sched.candidates} candidates) scheduled for ${publishAt.toISOString()}`);
  return [{ ...sched, publishAt, status: 'SCHEDULED' }];
}

export async function scenario12(r: Report, ctx: Ctx) {
  const before = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  const fresh = !before.some((x) => x.status === 'PUBLISHED');
  const revs = await ensurePublished(r, ctx);
  const people = await samplePeople(ctx.admin, 200);
  const canDocker = await dockerAvailable();
  if (fresh) {
    const publishAt = new Date(revs[0].publishAt);
    let res = await lookupAll(people);
    expectEq(r, 'before the announced minute nobody sees a result', res.filter((x) => x.status === 200).length, 0);
    await setClock(ctx.admin, new Date(publishAt.getTime() - 1000));
    await sleep(500);
    res = await lookupAll(people);
    expectEq(r, 'one second before the minute: still nothing', res.filter((x) => x.status === 200).length, 0);
    if (canDocker) {
      for (const s of SCORING_SERVICES) await stopService(s);
      r.step(`scoring services stopped: ${SCORING_SERVICES.join(', ')}`);
    }
    await setClock(ctx.admin, publishAt);
    r.step(`clock reaches ${publishAt.toISOString()}`);
    await sleep(400);
  } else if (canDocker) {
    for (const s of SCORING_SERVICES) await stopService(s);
    r.step(`result already published; scoring services stopped: ${SCORING_SERVICES.join(', ')}`);
  }
  const res = await lookupAll(people);
  const found = res.filter((x) => x.status === 200);
  const notFound = res.filter((x) => x.status === 404).length;
  r.check('at the minute, results are visible to everyone at once', found.length > 0 && found.length + notFound === res.length, { found: found.length, notFound });

  const t0 = Date.now();
  let errors = 0;
  let done = 0;
  const queue = Array.from({ length: 5000 }, (_, i) => people[i % people.length]);
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      while (queue.length) {
        const p = queue.shift()!;
        const x = await call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`).catch(() => ({ status: 0 }));
        if (x.status !== 200 && x.status !== 404) errors++;
        done++;
      }
    }),
  );
  const secs = (Date.now() - t0) / 1000;
  r.step(`peak burst: ${done} lookups in ${secs.toFixed(1)}s (${Math.round(done / secs)}/s) with scoring ${canDocker ? 'stopped' : 'running (no docker access)'}`);
  expectEq(r, 'no lookup failed during the burst', errors, 0);
  const wrongDob = await call('GET', `${urls.results}/results/${people[0].applicationNo}?dob=1900-01-01`);
  expectEq(r, "a wrong date of birth reveals nothing (invariant 10)", wrongDob.status, 404);
  if (canDocker) {
    for (const s of SCORING_SERVICES) await startService(s);
    await waitHealthy();
    r.step('scoring services restarted');
  }
  const pub = await waitFor('revision marked published', async () => {
    const x = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
    return x.find((v) => v.revisionNo === 1 && v.status === 'PUBLISHED');
  }, 60_000);
  r.check('revision 1 is published', Boolean(pub));
}

export async function scenario13(r: Report, ctx: Ctx) {
  await ensurePublished(r, ctx);
  const revs = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  const first = revs.find((x) => x.revisionNo === 1);
  if (first.status !== 'PUBLISHED') {
    await setClock(ctx.admin, new Date(first.publishAt));
    r.step('clock moved to the announced minute');
  }
  const reach = async () => (await call('GET', `${urls.notifications}/admin/notifications/reach?kind=RESULT&ref=1`, { token: ctx.admin })).body;
  await waitFor('notifications created', async () => ((await reach()).audience > 0 ? true : undefined), 120_000, 1000);
  const t0 = Date.now();
  await waitFor('every SMS handed to the vendor', async () => {
    const s = (await call('GET', `${urls.notifications}/admin/notifications/summary`, { token: ctx.admin })).body as any[];
    const pending = s.filter((x) => x.kind === 'RESULT' && x.channel === 'SMS' && ['QUEUED', 'ENQUEUED'].includes(x.status)).reduce((a, x) => a + x.n, 0);
    return pending === 0 ? s : undefined;
  }, 1_800_000, 3000);
  const secs = (Date.now() - t0) / 1000;
  await sleep(3000);
  const smsLedger = (await call('GET', `${urls.sms}/_ledger`)).body;
  r.step(`SMS: ${smsLedger.accepted} accepted in ~${secs.toFixed(0)}s at the vendor's 100/s limit; vendor silently dropped ${smsLedger.dropped}`);
  const now = await clockNow(ctx.admin);
  await setClock(ctx.admin, new Date(now.getTime() + 11 * 60_000));
  r.step('10 minutes pass without delivery receipts for the dropped messages: they are now unconfirmed');
  // Messages retried after a 429 were sent after the jump above, so keep time moving the way
  // it would in reality until their own 10-minute confirmation window has passed too.
  const final = await waitFor('everyone reached', async () => {
    const x = await reach();
    if (x.reachedCandidates >= x.audience) return x;
    const t = await clockNow(ctx.admin);
    await setClock(ctx.admin, new Date(t.getTime() + 5 * 60_000));
    return undefined;
  }, 600_000, 5000);
  r.step(`reached ${final.reachedCandidates}/${final.audience} candidates; ${final.viaFallback} via WhatsApp fallback`);
  expectEq(r, 'every candidate reached on at least one channel', final.reachedCandidates, final.audience);
  // The vendor ledger also counts drops of earlier admit-card SMS, so compare on our side: every
  // result SMS that was never confirmed must have its WhatsApp fallback.
  const summary = (await call('GET', `${urls.notifications}/admin/notifications/summary`, { token: ctx.admin })).body as any[];
  const n = (ch: string, st: string[]) => summary.filter((x) => x.kind === 'RESULT' && x.ref === '1' && x.channel === ch && st.includes(x.status)).reduce((a, x) => a + x.n, 0);
  const unconfirmed = n('SMS', ['UNCONFIRMED', 'FAILED']);
  const fallbacks = n('WHATSAPP', ['QUEUED', 'ENQUEUED', 'SENT', 'DELIVERED', 'UNCONFIRMED', 'FAILED']);
  r.check('every unconfirmed result SMS was resent on WhatsApp', unconfirmed > 0 && fallbacks === unconfirmed, { unconfirmed, fallbacks, vendorDroppedAllTime: smsLedger.dropped });
  const wa = (await call('GET', `${urls.whatsapp}/_ledger`)).body;
  expectEq(r, 'no duplicate SMS', smsLedger.duplicateMessages, 0);
  expectEq(r, 'no duplicate WhatsApp message', wa.duplicateMessages, 0);
}

export async function scenario14(r: Report, ctx: Ctx) {
  await ensurePublished(r, ctx);
  let revs = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  const first = revs.find((x) => x.revisionNo === 1);
  if (first.status !== 'PUBLISHED') await setClock(ctx.admin, new Date(first.publishAt));
  await waitFor('revision 1 published', async () => ((await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[]).find((x) => x.revisionNo === 1 && x.status === 'PUBLISHED'), 60_000);
  await call('POST', `${urls.results}/admin/departments/deliveries/retry`, { token: ctx.admin, body: {} });
  await waitFor('departments got revision 1', async () => {
    const d = (await call('GET', `${urls.dept}/_received`)).body;
    return Object.keys(d.departments).length >= 40 ? d : undefined;
  }, 120_000, 2000);
  revs = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  const latest = revs[revs.length - 1];

  await call('POST', `${urls.dept}/_faults`, { body: { down: ['DEPT05', 'DEPT17'] } });
  r.step('DEPT05 and DEPT17 endpoints go down');
  await call('POST', `${urls.scoring}/_test/faults/normalisation`, { token: ctx.admin, body: { skewShift: 0 } });
  const p = await call('POST', `${urls.scoring}/admin/normalisation`, { token: ctx.admin, body: { reason: 'correction: shift 2 normalisation used wrong statistics' } });
  const done = await waitProcess(ctx.admin, p.body.processId);
  r.step(`corrected normalisation ${done.normVersionId} computed`);
  const sched = await waitFor('correction scheduled', async () => {
    const s = await call('POST', `${urls.results}/admin/results/revisions`, {
      token: ctx.admin,
      body: { normVersionId: done.normVersionId, reason: 'Correction: shift 2 normalisation used wrong statistics', publishAt: (await clockNow(ctx.admin)).toISOString() },
    });
    if (s.status === 404) return undefined;
    if (s.status !== 201) throw new Error(JSON.stringify(s.body));
    return s.body;
  }, 120_000, 2000);
  r.step(`revision ${sched.revisionNo} published: ${sched.changed} candidates' marks or ranks changed`);
  r.check('the correction is a new numbered revision', sched.revisionNo === latest.revisionNo + 1, sched);
  r.check('some ranks changed', sched.changed > 0, sched.changed);

  const merit = (await call('GET', `${urls.results}/admin/results/revisions/${sched.revisionNo}/merit?limit=5000`, { token: ctx.admin })).body.rows as any[];
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=5000`, { token: ctx.admin })).body as any[];
  const dobs = new Map(people.map((x) => [x.applicationNo, x.dob]));
  const changedOne = merit.find((m) => dobs.has(m.applicationNo));
  if (changedOne) {
    const look = await waitFor('candidate sees revision', async () => {
      const x = await call('GET', `${urls.results}/results/${changedOne.applicationNo}?dob=${dobs.get(changedOne.applicationNo)}`);
      return x.body?.current?.revisionNo === sched.revisionNo ? x.body : undefined;
    }, 60_000, 1000);
    r.check('the candidate sees every revision and its reason', look.revisions.length >= 2 && look.current.reason.startsWith('Correction'), look.revisions);
  }

  const deliveredExceptDown = await waitFor('reachable departments notified', async () => {
    const d = (await call('GET', `${urls.dept}/_received`)).body;
    const lagging = Object.entries<any>(d.departments).filter(([k, v]) => !['DEPT05', 'DEPT17'].includes(k) && v.revisions[v.revisions.length - 1] !== sched.revisionNo);
    return lagging.length === 0 ? d : undefined;
  }, 120_000, 2000);
  r.check('departments that are up got the correction', true, deliveredExceptDown.departments.DEPT01);
  const pending = (await call('GET', `${urls.results}/admin/departments/deliveries`, { token: ctx.admin })).body as any[];
  r.check('deliveries to the down departments are pending, not lost', pending.some((x) => x.departmentId === 'DEPT05' && x.status === 'PENDING'), pending.filter((x) => x.status === 'PENDING'));

  const now = await clockNow(ctx.admin);
  await setClock(ctx.admin, new Date(now.getTime() + 24 * 3600_000));
  r.step('a day passes; the endpoints are still down, retries keep backing off');
  await sleep(3000);
  await call('POST', `${urls.dept}/_reset`);
  const later = await clockNow(ctx.admin);
  await setClock(ctx.admin, new Date(later.getTime() + 2 * 3600_000));
  r.step('endpoints back up');
  const final = await waitFor('down departments caught up', async () => {
    const d = (await call('GET', `${urls.dept}/_received`)).body;
    const ok = ['DEPT05', 'DEPT17'].every((k) => d.departments[k]?.revisions.includes(sched.revisionNo));
    return ok ? d : undefined;
  }, 120_000, 2000);
  r.check('DEPT05 received the correction after a day down', final.departments.DEPT05.revisions.includes(sched.revisionNo), final.departments.DEPT05);
  r.check('no department missed a notification or got them out of order', Object.values<any>(final.departments).every((v) => !v.gaps), final.departments);
  expectEq(r, 'every notification signature verified', final.badSignatures, 0);
  const reach = await waitFor('affected candidates notified', async () => {
    const x = (await call('GET', `${urls.notifications}/admin/notifications/reach?kind=RESULT_REVISED&ref=${sched.revisionNo}`, { token: ctx.admin })).body;
    return x.audience > 0 ? x : undefined;
  }, 120_000, 2000);
  expectEq(r, 'exactly the affected candidates are told about the revision', reach.audience, sched.changed);
}

export async function scenario18(r: Report, ctx: Ctx) {
  await ensurePublished(r, ctx);
  const revs = (await call('GET', `${urls.results}/admin/results/revisions`, { token: ctx.admin })).body as any[];
  const published = revs.filter((x) => x.status === 'PUBLISHED');
  if (!published.length) {
    await setClock(ctx.admin, new Date(revs[0].publishAt));
    await sleep(2000);
  }
  const latest = revs[revs.length - 1];
  const before = (await call('GET', `${urls.results}/admin/results/revisions/${latest.revisionNo}/merit?limit=100000`, { token: ctx.admin })).body;
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=50`, { token: ctx.admin })).body as any[];
  const p = people.find((x) => before.rows.some((m: any) => m.applicationNo === x.applicationNo)) ?? people[0];
  const lookBefore = await call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`);
  await call('POST', `${urls.results}/_test/results/wipe`, { token: ctx.admin });
  r.step(`merit list and read model deleted (${before.rows.length} rows in revision ${latest.revisionNo})`);
  const gone = await call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`);
  expectEq(r, 'lookups are gone after the wipe', gone.status, 404);
  const rebuilt = await call('POST', `${urls.results}/admin/merit/rebuild`, { token: ctx.admin, body: {} });
  r.step(`rebuilt ${rebuilt.body.length} revision(s) from the normalisation history`);
  r.check('every rebuilt revision matches its published hash', (rebuilt.body as any[]).every((x) => x.matches), rebuilt.body);
  const after = (await call('GET', `${urls.results}/admin/results/revisions/${latest.revisionNo}/merit?limit=100000`, { token: ctx.admin })).body;
  expectEq(r, 'rebuilt merit list is identical row for row', JSON.stringify(after.rows), JSON.stringify(before.rows));
  const lookAfter = await call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`);
  expectEq(r, 'candidate lookup identical after rebuild', JSON.stringify(lookAfter.body), JSON.stringify(lookBefore.body));
}

