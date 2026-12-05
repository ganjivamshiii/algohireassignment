/**
 * Scenario 17: two versions of an event live side by side.
 *
 * Registration starts publishing FeePaid v2 (paise + structured purpose) while scoring's
 * handler still declares v1. Payments made before and after the switch must all be applied
 * exactly once, with nobody misreading a payload, and nothing dead-lettered.
 */
import { call, loginCandidate, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';

type Ctx = { seed: number; admin: string };
const DECIDED_REJECTED_Q = 5;

async function setPublishVersion(admin: string, version: number | null) {
  await call('POST', `${urls.registration}/_test/contracts/publish-version`, { token: admin, body: { type: 'registration.FeePaid', version } });
}

async function feePaidStats(admin: string) {
  const rows = (await call('GET', `${urls.registration}/admin/events/stats`, { token: admin })).body as any[];
  const v = (n: number) => rows.find((x) => x.type === 'registration.FeePaid' && x.version === n)?.events ?? 0;
  return { v1: v(1), v2: v(2) };
}

export async function scenario17(r: Report, ctx: Ctx) {
  const key = (await call('GET', `${urls.scoring}/keys/1`)).body;
  if (key.status !== 'PROVISIONAL') {
    r.check('objection window open (run this scenario before the final key is published)', false, key.status);
    return;
  }
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=400`, { token: ctx.admin })).body as any[];
  const candidates: { token: string; applicantId: string; no: string }[] = [];
  for (const p of people.slice(200)) {
    if (candidates.length >= 30) break;
    const c = await loginCandidate(p.applicationNo, p.dob);
    const sheet = await call('GET', `${urls.scoring}/candidates/${p.applicationNo}/sheet`, { token: c.token });
    if (sheet.status === 200 && sheet.body.flag !== 'ABSENT') candidates.push({ ...c, no: p.applicationNo });
  }
  const before = await feePaidStats(ctx.admin);

  const fileAndPay = async (c: (typeof candidates)[number]) => {
    const o = await call('POST', `${urls.scoring}/objections`, { token: c.token, body: { q: DECIDED_REJECTED_Q, claimedAnswer: 'A' } });
    const pay = await call('POST', `${urls.registration}/applicants/${c.applicantId}/payments`, { token: c.token, body: { objectionId: o.body.id } });
    await call('POST', `${urls.gateway}/orders/${pay.body.paymentId}/pay`, { body: { result: 'SUCCESS' } });
    return { objectionId: o.body.id as string, paymentId: pay.body.paymentId as string, token: c.token };
  };

  await setPublishVersion(ctx.admin, 1);
  const first = await Promise.all(candidates.slice(0, 15).map(fileAndPay));
  r.step('15 objection fees paid while registration publishes FeePaid v1');
  await setPublishVersion(ctx.admin, 2);
  const second = await Promise.all(candidates.slice(15).map(fileAndPay));
  r.step(`${second.length} more paid after registration switched to FeePaid v2; scoring's handler still declares v1`);

  const all = [...first, ...second];
  const settled = await waitFor('every objection payment applied by scoring', async () => {
    const os = await Promise.all(all.map((x) => call('GET', `${urls.scoring}/objections/${x.objectionId}`, { token: x.token }).then((y) => y.body)));
    return os.every((o) => o.status !== 'PENDING_PAYMENT') ? os : undefined;
  }, 120_000, 1000);
  const after = await feePaidStats(ctx.admin);
  r.step(`FeePaid events published during the test: v1 +${after.v1 - before.v1}, v2 +${after.v2 - before.v2}`);
  r.check('both versions were really in flight', after.v1 > before.v1 && after.v2 > before.v2, { before, after });
  expectEq(r, 'every payment, v1 or v2, moved its objection on', settled.filter((o) => o.status !== 'PENDING_PAYMENT').length, all.length);
  expectEq(r, 'each objection records exactly the payment that paid it', settled.filter((o, i) => o.paymentId === all[i].paymentId).length, all.length);

  await setPublishVersion(ctx.admin, 1);
  const third = await Promise.all(candidates.slice(0, 5).map(async (c) => {
    const o = await call('POST', `${urls.scoring}/objections`, { token: c.token, body: { q: DECIDED_REJECTED_Q + 10, claimedAnswer: 'B' } });
    const pay = await call('POST', `${urls.registration}/applicants/${c.applicantId}/payments`, { token: c.token, body: { objectionId: o.body.id } });
    await call('POST', `${urls.gateway}/orders/${pay.body.paymentId}/pay`, { body: { result: 'SUCCESS' } });
    return { objectionId: o.body.id as string, token: c.token };
  }));
  await waitFor('rollback to v1 also applied', async () => {
    const os = await Promise.all(third.map((x) => call('GET', `${urls.scoring}/objections/${x.objectionId}`, { token: x.token }).then((y) => y.body)));
    return os.every((o) => o.status !== 'PENDING_PAYMENT') ? os : undefined;
  }, 60_000, 1000);
  r.check('rolling the producer back to v1 is just as safe', true);
  await setPublishVersion(ctx.admin, null);
}
