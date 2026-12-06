// Each scenario runs under a fresh trace id, then the full invariant sweep; exit code is non-zero on any failed check.
import { call, loginStaff, newTrace, urls, waitHealthy } from './client';
import { checkAllInvariants } from './invariants';
import { loadTest } from './load';
import { Report } from './report';
import { scenario01 } from './scenarios/s01-payment';
import { scenario02 } from './scenarios/s02-allocation';
import { scenario04 } from './scenarios/s04-admit-cards';
import { scenario07, scenario08, scenario09, scenario10, scenario11, scenario15, scenario16 } from './scenarios/s-scoring';
import { scenario12, scenario13, scenario14, scenario18 } from './scenarios/s-results';
import { scenario03 } from './scenarios/s03-centre-cancel';
import { scenario05, scenario06 } from './scenarios/s05-cards-priority';
import { scenario17 } from './scenarios/s17-event-versions';
import { scenario19 } from './scenarios/s19-photo-upload';

type Fn = (r: Report, ctx: { seed: number; admin: string }) => Promise<void>;
const SCENARIOS: Record<string, { title: string; fn: Fn }> = {
  '1': { title: 'Payment: gateway timeout, duplicate callback (one an hour late), missing callback', fn: scenario01 },
  '2': { title: 'Allocation: no overfill, accessibility met, identical re-run', fn: scenario02 },
  '4': { title: 'Admit cards: worker killed halfway, no gaps, no duplicates', fn: scenario04 },
  '3': { title: 'Centre cancelled after cards issued: relocate, reissue, notify once', fn: scenario03 },
  '5': { title: 'Photo changed during a bulk card run: the urgent reissue jumps the queue', fn: scenario05 },
  '6': { title: 'Card status checked under load during a bulk run', fn: scenario06 },
  '19': { title: 'Real-size photo uploaded through the web front door; retry, oversize and fake files', fn: scenario19 },
  '7': { title: 'Scanning: upload breaks halfway and resumes; a batch uploaded twice', fn: scenario07 },
  '16': { title: 'Scanning: corrupt image does not block the queue; someone is told', fn: scenario16 },
  '8': { title: 'Scanning: 3,000 unreadable sheets go to human review; scoring carries on', fn: scenario08 },
  '15': { title: 'Attendance arrives late and out of order; sheets for absentees flagged', fn: scenario15 },
  '9': { title: 'Objections: 12,000 filed and paid; upheld ones refunded exactly once', fn: scenario09 },
  '17': { title: 'Event versions side by side: FeePaid v1 and v2 in flight, old consumer unaffected', fn: scenario17 },
  '11': { title: 'Re-scoring: a scoring worker crashes halfway', fn: scenario11 },
  '10': { title: 'Revised key: 3 answers changed, 1 dropped; re-score, re-normalise, explain', fn: scenario10 },
  '12': { title: 'Publication at an announced minute; lookups survive peak with scoring stopped', fn: scenario12 },
  '13': { title: 'SMS at 100/s with 2% silent drops; WhatsApp fallback; nobody missed or messaged twice', fn: scenario13 },
  '14': { title: 'Correction after publication: revision 2, departments notified (two down for a day)', fn: scenario14 },
  '18': { title: 'Merit list deleted and rebuilt identically from history', fn: scenario18 },
};

// Explicit order because integer-like keys iterate numerically: cards before 3/5/6, objections open for 17, results before 13/14/18.
const ORDER = ['1', '2', '4', '3', '5', '6', '19', '7', '16', '8', '15', '9', '17', '11', '10', '12', '13', '14', '18'];

const args = process.argv.slice(2);
const cmd = args[0] ?? 'list';
const seedIdx = args.indexOf('--seed');
const seed = seedIdx >= 0 ? Number(args[seedIdx + 1]) : 42;
const ids = args.slice(1).filter((a, i, all) => a !== '--seed' && all[i - 1] !== '--seed');

async function run(id: string, admin: string): Promise<Report> {
  const s = SCENARIOS[id];
  if (!s) throw new Error(`unknown scenario ${id}; try: list`);
  const trace = newTrace();
  const r = new Report(`Scenario ${id}: ${s.title}`);
  console.log(`\n=== ${r.title} (seed ${seed}, trace ${trace}) ===`);
  try {
    await s.fn(r, { seed, admin });
  } catch (e) {
    r.check('scenario ran to completion', false, (e as Error).message);
  }
  console.log('  -- invariants --');
  await checkAllInvariants(r, admin);
  // The platform clock is deliberately NOT reset between scenarios: real time never runs
  // backwards, and rewinding it would hide results that were published at a future minute.
  return r;
}

async function main() {
  if (cmd === 'list') {
    for (const id of ORDER) console.log(`${id.padStart(2)}  ${SCENARIOS[id].title}`);
    return;
  }
  // The load test needs only the services it calls, so it can run with others stopped (e.g. scoring killed on purpose).
  await waitHealthy(cmd === 'load' ? ['registration', 'results', 'allocation'] : undefined);
  const admin = await loginStaff();
  if (cmd === 'invariants') {
    const r = new Report('Invariants');
    await checkAllInvariants(r, admin);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  if (cmd === 'load') {
    const [secs, conc] = ids.map(Number);
    process.exitCode = (await loadTest(admin, secs || 30, conc || 100)) ? 0 : 1;
    return;
  }
  const todo = cmd === 'all' ? ORDER : ids;
  if (cmd !== 'all' && cmd !== 'scenario') throw new Error(`unknown command ${cmd}`);
  const reports: Report[] = [];
  for (const id of todo) reports.push(await run(id, admin));
  console.log('\n=== summary ===');
  for (const r of reports) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.title}  (${r.checks.filter((c) => c.ok).length}/${r.checks.length} checks)`);
  process.exitCode = reports.every((r) => r.ok) ? 0 : 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => setTimeout(() => process.exit(), 100));
