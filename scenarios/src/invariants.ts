/**
 * Cross-service invariant sweep run after every scenario: each service's
 * /_audit/invariants plus the external simulators' ledgers (no duplicate messages,
 * no double charges or double refunds at the gateway).
 */
import { call, urls } from './client';
import type { Report } from './report';

export async function checkAllInvariants(r: Report, adminToken: string) {
  const reg = await call('GET', `${urls.registration}/_audit/invariants`, { token: adminToken });
  for (const [k, v] of Object.entries<any>(reg.body ?? {})) r.check(`registration: ${k}`, v.ok, v.violations);

  const alloc = await call('GET', `${urls.allocation}/_audit/invariants`, { token: adminToken });
  for (const [k, v] of Object.entries<any>(alloc.body ?? {})) r.check(`allocation: ${k}`, v.ok, v.violations);

  const sc = await call('GET', `${urls.scoring}/_audit/invariants`, { token: adminToken });
  for (const [k, v] of Object.entries<any>(sc.body ?? {})) r.check(`scoring: ${k}`, v.ok, v.violations);

  for (const svc of ['results', 'notifications'] as const) {
    const x = await call('GET', `${urls[svc]}/_audit/invariants`, { token: adminToken });
    for (const [k, v] of Object.entries<any>(x.body ?? {})) r.check(`${svc}: ${k}`, v.ok, v.violations);
  }
  for (const v of ['sms', 'whatsapp'] as const) {
    const l = (await call('GET', `${urls[v]}/_ledger`)).body;
    r.check(`${v} vendor ledger: nobody got the same message twice`, l.duplicateMessages === 0, l.duplicateSample);
  }

  const ledger = await call('GET', `${urls.gateway}/_ledger`);
  const overcharged = (ledger.body.entries as any[]).filter(
    (e) => e.purpose === 'EXAM_FEE' && e.charges - e.refunds > 1,
  );
  r.check('gateway ledger: no applicant net-charged the exam fee twice', overcharged.length === 0, overcharged.slice(0, 10));
  const objectionOver = (ledger.body.entries as any[]).filter((e) => String(e.purpose).startsWith('OBJECTION:') && e.refunds > 1);
  r.check('gateway ledger: no objection refunded more than once', objectionOver.length === 0, objectionOver.slice(0, 10));
  r.check('gateway ledger: no payment refunded more than once', ledger.body.ordersRefundedMoreThanOnce.length === 0, ledger.body.ordersRefundedMoreThanOnce);
}
