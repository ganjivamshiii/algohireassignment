/**
 * CLI load test (`runner load [seconds] [concurrency]`): the numbers quoted in the docs.
 *
 * Closed-loop: `concurrency` virtual users each send the next request as soon as the previous
 * one answers, against a pool of real candidates, so the measured throughput is what the
 * service sustains rather than what we chose to offer. The same flows exist as a Postman
 * folder for the Performance runner.
 */
import { call, urls } from './client';

interface Result {
  name: string;
  requests: number;
  rps: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  errors: number;
  statuses: Record<string, number>;
}

async function phase(name: string, seconds: number, concurrency: number, next: () => Promise<number>): Promise<Result> {
  const lat: number[] = [];
  const statuses: Record<string, number> = {};
  let errors = 0;
  const until = Date.now() + seconds * 1000;
  const t0 = Date.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (Date.now() < until) {
        const t = performance.now();
        const status = await next().catch(() => 0);
        lat.push(performance.now() - t);
        statuses[status] = (statuses[status] ?? 0) + 1;
        if (status === 0 || status >= 500) errors++;
      }
    }),
  );
  const secs = (Date.now() - t0) / 1000;
  lat.sort((a, b) => a - b);
  const pct = (q: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * q))]);
  return { name, requests: lat.length, rps: Math.round(lat.length / secs), p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: Math.round(lat[lat.length - 1]), errors, statuses };
}

export async function loadTest(admin: string, seconds = 30, concurrency = 100) {
  const pool = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=5000`, { token: admin })).body as any[];
  const pick = () => pool[Math.floor(Math.random() * pool.length)];
  console.log(`\nload test: ${concurrency} concurrent users, ${seconds}s per phase, pool of ${pool.length} real candidates\n`);
  const results = [
    await phase('result lookup (application no + DOB)', seconds, concurrency, async () => {
      const p = pick();
      return (await call('GET', `${urls.results}/results/${p.applicationNo}?dob=${p.dob}`)).status;
    }),
    await phase('result lookup, wrong DOB (abuse)', Math.max(5, Math.round(seconds / 3)), concurrency, async () => {
      return (await call('GET', `${urls.results}/results/${pick().applicationNo}?dob=1900-01-01`)).status;
    }),
    await phase('admit card status', seconds, concurrency, async () => {
      return (await call('GET', `${urls.allocation}/applicants/${pick().id}/admit-card`, { token: admin })).status;
    }),
  ];
  console.log('| Flow | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | Errors | Status codes |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const r of results) {
    console.log(`| ${r.name} | ${r.requests} | ${r.rps} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.max} | ${r.errors} | ${JSON.stringify(r.statuses)} |`);
  }
  return results.every((r) => r.errors === 0);
}
