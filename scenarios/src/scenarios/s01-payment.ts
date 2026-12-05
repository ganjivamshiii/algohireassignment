/**
 * Scenario 1: payment resilience. Gateway timeout on order creation, duplicate
 * callbacks with one held back and released late, and a missing callback that
 * must be recovered by reconciliation; ends with ledger checks for double charges.
 */
import { rng } from '@ph/common';
import { call, loginCandidate, sleep, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';

export async function scenario01(r: Report, ctx: { seed: number; admin: string }) {
  const rand = rng(ctx.seed);
  await call('POST', `${urls.gateway}/_reset`);

  const pickUnpaid = async (skip: number) => {
    const list = await call('GET', `${urls.registration}/admin/applicants?feeStatus=UNPAID&limit=50&offset=0`, { token: ctx.admin });
    if (!Array.isArray(list.body) || list.body.length <= skip) throw new Error('no unpaid applicants left: re-seed or raise SEED_APPLICANTS');
    return list.body[(rand.int(0, 49) + skip) % list.body.length];
  };

  const a = await pickUnpaid(0);
  r.step(`applicant ${a.applicationNo} (UNPAID) starts paying`);
  const cand = await loginCandidate(a.applicationNo, a.dob);
  await call('POST', `${urls.gateway}/_faults`, { body: { createDelayMs: 4000, callbackCount: 2, holdLastCallback: true } });

  const first = await call('POST', `${urls.registration}/applicants/${cand.applicantId}/payments`, { token: cand.token });
  r.step(`gateway timed out on order creation; platform answered ${first.status} with status ${first.body.status}`);
  r.check('payment accepted despite gateway timeout', first.status === 201 || first.status === 200, first.body);

  const retry = await call('POST', `${urls.registration}/applicants/${cand.applicantId}/payments`, { token: cand.token });
  expectEq(r, 'retrying payment resumes the same order (no second order)', retry.body.paymentId, first.body.paymentId);

  await call('POST', `${urls.gateway}/orders/${first.body.paymentId}/pay`, { body: { result: 'SUCCESS' } });
  r.step('applicant completed payment at the gateway; first callback sent, second held back');

  const paid = await waitFor('payment SUCCESS', async () => {
    const p = await call('GET', `${urls.registration}/payments/${first.body.paymentId}`, { token: cand.token });
    return p.body.status === 'SUCCESS' ? p.body : undefined;
  }, 30_000);
  r.check('payment marked SUCCESS from the first callback', paid.status === 'SUCCESS');

  await call('POST', `${urls.registration}/_test/clock`, { token: ctx.admin, body: { advanceMs: 3600_000 } });
  const released = await call('POST', `${urls.gateway}/_control/release-held`);
  r.step(`clock advanced 1 hour; late duplicate callback delivered (${released.body.released})`);
  await sleep(1500);

  const after = await call('GET', `${urls.registration}/payments/${first.body.paymentId}`, { token: cand.token });
  expectEq(r, 'payment still SUCCESS after late duplicate', after.body.status, 'SUCCESS');
  expectEq(r, 'no refund needed (one charge)', after.body.refund, null);

  const me = await call('GET', `${urls.registration}/applicants/${cand.applicantId}`, { token: cand.token });
  expectEq(r, 'applicant fee status PAID', me.body.feeStatus, 'PAID');

  const again = await call('POST', `${urls.registration}/applicants/${cand.applicantId}/payments`, { token: cand.token });
  expectEq(r, 'paying again is refused', again.status, 409);

  const ledgerA = await call('GET', `${urls.gateway}/_ledger?applicantId=${cand.applicantId}`);
  const entryA = ledgerA.body.entries.find((e: any) => e.purpose === 'EXAM_FEE');
  expectEq(r, 'gateway charged this applicant exactly once', entryA?.charges, 1);

  await call('POST', `${urls.gateway}/_reset`);
  const b = await pickUnpaid(1);
  const candB = await loginCandidate(b.applicationNo, b.dob);
  await call('POST', `${urls.gateway}/_faults`, { body: { dropCallbacks: true, statusStaysCreated: true } });
  const pb = await call('POST', `${urls.registration}/applicants/${candB.applicantId}/payments`, { token: candB.token });
  await call('POST', `${urls.gateway}/orders/${pb.body.paymentId}/pay`, { body: { result: 'SUCCESS' } });
  r.step(`applicant ${b.applicationNo} paid; gateway sends no callback and its status query still says CREATED`);
  await call('POST', `${urls.registration}/_test/clock`, { token: ctx.admin, body: { advanceMs: 5 * 60_000 } });
  await sleep(3000);
  const stillPending = await call('GET', `${urls.registration}/payments/${pb.body.paymentId}`, { token: candB.token });
  r.check('not marked paid while the gateway has not confirmed', stillPending.body.status !== 'SUCCESS', stillPending.body.status);

  await call('POST', `${urls.gateway}/_faults`, { body: { statusStaysCreated: false } });
  r.step('gateway status query catches up; reconciler must settle it');
  const settled = await waitFor('reconciler settles payment', async () => {
    const p = await call('GET', `${urls.registration}/payments/${pb.body.paymentId}`, { token: candB.token });
    return p.body.status === 'SUCCESS' ? p.body : undefined;
  }, 60_000, 1000);
  r.check('reconciler marked it SUCCESS via status query', settled.status === 'SUCCESS');

  await call('POST', `${urls.gateway}/_reset`);
}
