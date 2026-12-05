/**
 * Exam-day scan hub simulator. Builds a deterministic exam plan from the
 * allocation roster (seeded responses, absentees), sends attendance and uploads
 * OMR sheets to scoring using the batch/manifest protocol.
 *
 * Faults (via /_control/* request bodies):
 *  - exam: absentRate, unreadable (illegible sheets -> human review), corrupt
 *    (garbage images), sheetsForAbsent (sheets for candidates marked absent);
 *  - attendance: offlineCentres holds those centres' attendance, then
 *    /attendance/release sends it late, reversed, with a stale ABSENT copy
 *    (tests last-writer-wins by recordedAt);
 *  - upload: breakAfter drops the connection mid-batch (resume via
 *    /runs/:id/resume), duplicateBatch re-uploads the first batch under a new ref;
 *  - rescan: re-uploads corrected images for previously corrupt sheets.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import { OPTIONS, QUESTIONS, renderSheet, rng, sha256 } from '@ph/common';

const PORT = Number(process.env.PORT ?? 4002);
const REG = process.env.REGISTRATION_URL ?? 'http://localhost:3001';
const ALLOC = process.env.ALLOCATION_URL ?? 'http://localhost:3002';
const SCORING = process.env.SCORING_URL ?? 'http://localhost:3003';

interface Cand {
  applicationNo: string;
  centreCode: string;
  shiftId: number;
  present: boolean;
  legible: boolean;
  corrupt: boolean;
  responses: string;
}

let plan: { seed: number; cands: Cand[]; sheetsForAbsent: string[] } | undefined;
const runs = new Map<string, { id: string; status: string; hubId: string; batches: { ref: string; nos: string[] }[]; uploaded: number; error?: string; duplicate?: boolean }>();
let heldAttendance: { centre: string; shiftId: number; records: any[] }[] = [];

const hashStr = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);

async function login(username: string, password: string) {
  const r = await fetch(`${REG}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  if (!r.ok) throw new Error(`login ${username} failed ${r.status}`);
  return ((await r.json()) as any).token as string;
}

async function api(method: string, url: string, token: string, body?: unknown, raw?: Buffer) {
  const r = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': raw ? 'image/svg+xml' : 'application/json' },
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : undefined;
}

function sheetBytes(c: Cand): Buffer {
  if (c.corrupt) {
    const r = rng(hashStr(c.applicationNo));
    return Buffer.from(`<?xml version="1.0"?><svg>${Array.from({ length: 400 }, () => r.int(0, 9)).join('')}</svg>`);
  }
  return Buffer.from(renderSheet({ applicationNo: c.applicationNo, shiftId: c.shiftId, centreCode: c.centreCode, responses: c.responses, legible: c.legible }));
}

async function buildPlan(o: { seed: number; absentRate: number; unreadable: number; corrupt: number; sheetsForAbsent: number; limit?: number }) {
  const admin = await login('admin', 'admin123');
  const roster: any[] = [];
  let after = '';
  for (;;) {
    const page = await api('GET', `${ALLOC}/admin/roster?limit=5000&after=${after}`, admin);
    if (!page.length) break;
    roster.push(...page);
    after = page[page.length - 1].application_no;
    if (o.limit && roster.length >= o.limit) break;
  }
  const keys = new Map<number, string[]>();
  for (const s of [1, 2, 3]) keys.set(s, (await api('GET', `${SCORING}/keys/${s}`, admin)).items.map((i: any) => i.accepted[0]));
  const cands: Cand[] = roster.slice(0, o.limit ?? roster.length).map((x) => {
    const r = rng(o.seed ^ hashStr(x.application_no));
    const ability = 0.25 + r.next() * 0.65 - (x.shift_id === 2 ? 0.08 : 0);
    const key = keys.get(x.shift_id)!;
    let responses = '';
    for (let q = 0; q < QUESTIONS; q++) {
      if (r.chance(0.08)) responses += '-';
      else if (r.chance(ability)) responses += key[q];
      else responses += r.pick(OPTIONS.filter((op) => op !== key[q]));
    }
    return { applicationNo: x.application_no, centreCode: x.centre_code, shiftId: x.shift_id, present: !r.chance(o.absentRate), legible: true, corrupt: false, responses };
  });
  const pr = rng(o.seed + 99);
  const present = cands.filter((c) => c.present);
  for (const c of pr.sample(present, Math.min(o.unreadable, present.length))) c.legible = false;
  for (const c of pr.sample(present.filter((c) => c.legible), Math.min(o.corrupt, present.length))) c.corrupt = true;
  const absent = cands.filter((c) => !c.present);
  plan = { seed: o.seed, cands, sheetsForAbsent: pr.sample(absent, Math.min(o.sheetsForAbsent, absent.length)).map((c) => c.applicationNo) };
  return summary();
}

function summary() {
  if (!plan) return { plan: null };
  const c = plan.cands;
  return {
    seed: plan.seed,
    candidates: c.length,
    present: c.filter((x) => x.present).length,
    absent: c.filter((x) => !x.present).length,
    unreadable: c.filter((x) => !x.legible).map((x) => x.applicationNo).length,
    corrupt: c.filter((x) => x.corrupt).map((x) => x.applicationNo),
    sheetsForAbsent: plan.sheetsForAbsent,
  };
}

async function sendAttendance(o: { offlineCentres: number }) {
  if (!plan) throw new Error('no exam plan');
  const hub = await login('hub01', 'hub123');
  const groups = new Map<string, { centre: string; shiftId: number; records: any[] }>();
  const t0 = Date.parse('2027-01-16T04:30:00Z');
  for (const c of plan.cands) {
    const k = `${c.centreCode}|${c.shiftId}`;
    const g = groups.get(k) ?? { centre: c.centreCode, shiftId: c.shiftId, records: [] };
    g.records.push({ applicationNo: c.applicationNo, status: c.present ? 'PRESENT' : 'ABSENT', recordedAt: new Date(t0 + 30 * 60_000).toISOString() });
    groups.set(k, g);
  }
  const all = [...groups.values()].sort((a, b) => (a.centre < b.centre ? -1 : 1));
  const offline = new Set(all.slice(0, o.offlineCentres).map((g) => g.centre));
  heldAttendance = [];
  let sent = 0;
  for (const g of all) {
    if (offline.has(g.centre)) {
      heldAttendance.push(g);
      heldAttendance.push({ ...g, records: g.records.map((r) => ({ ...r, status: 'ABSENT', recordedAt: new Date(t0).toISOString() })) });
      continue;
    }
    for (let i = 0; i < g.records.length; i += 1000) {
      await api('POST', `${SCORING}/centres/${g.centre}/attendance`, hub, { shiftId: g.shiftId, records: g.records.slice(i, i + 1000) });
    }
    sent += g.records.length;
  }
  return { sent, heldCentres: [...offline] };
}

async function releaseAttendance() {
  const hub = await login('hub01', 'hub123');
  const toSend = heldAttendance;
  heldAttendance = [];
  for (const g of toSend) {
    const shuffled = [...g.records].reverse();
    for (let i = 0; i < shuffled.length; i += 1000) {
      await api('POST', `${SCORING}/centres/${g.centre}/attendance`, hub, { shiftId: g.shiftId, records: shuffled.slice(i, i + 1000) });
    }
  }
  return { releasedGroups: toSend.length };
}

/** Opens (or resumes) a batch and uploads only the sheets the server reports missing, with bounded concurrency. */
async function uploadBatch(run: NonNullable<ReturnType<typeof runs.get>>, hubToken: string, ref: string, nos: string[], breakAfter?: number, concurrency = 16) {
  const byNo = new Map(plan!.cands.map((c) => [c.applicationNo, c]));
  const bytes = new Map(nos.map((n, i) => [i + 1, sheetBytes(byNo.get(n)!)]));
  const manifest = Object.fromEntries([...bytes].map(([i, b]) => [String(i), sha256(b)]));
  const state = await api('POST', `${SCORING}/hub/batches`, hubToken, { batchRef: ref, manifest });
  const missing: number[] = state.missing;
  let sentThisCall = 0;
  let broken = false;
  const queue = [...missing];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length && !broken) {
        const i = queue.shift()!;
        if (breakAfter !== undefined && sentThisCall >= breakAfter) {
          broken = true;
          return;
        }
        sentThisCall++;
        await api('PUT', `${SCORING}/hub/batches/${state.batchId}/sheets/${i}`, hubToken, undefined, bytes.get(i)!);
        run.uploaded++;
      }
    }),
  );
  if (broken) throw new Error(`connection lost after ${sentThisCall} sheets of batch ${ref}`);
  return api('POST', `${SCORING}/hub/batches/${state.batchId}/complete`, hubToken);
}

async function executeRun(id: string, breakAfter?: number) {
  const run = runs.get(id)!;
  run.status = 'UPLOADING';
  try {
    const token = await login('hub01', 'hub123');
    for (let b = 0; b < run.batches.length; b++) {
      const batch = run.batches[b]!;
      await uploadBatch(run, token, batch.ref, batch.nos, b === 0 ? breakAfter : undefined);
    }
    if (run.duplicate) {
      const first = run.batches[0]!;
      await uploadBatch(run, token, `${first.ref}-again`, first.nos);
    }
    run.status = 'DONE';
  } catch (e) {
    run.status = 'BROKEN';
    run.error = (e as Error).message;
  }
}

const app = express();
app.use(express.json());
app.get('/health', (_req, res) => void res.json({ ok: true, service: 'scan-hub-sim' }));
app.get('/_control/state', (_req, res) => void res.json({ ...summary(), runs: [...runs.values()].map(({ batches, ...r }) => ({ ...r, batches: batches.length })) }));

app.post('/_control/exam', async (req, res) => {
  const b = req.body ?? {};
  res.json(await buildPlan({ seed: Number(b.seed ?? 42), absentRate: Number(b.absentRate ?? 0.03), unreadable: Number(b.unreadable ?? 0), corrupt: Number(b.corrupt ?? 0), sheetsForAbsent: Number(b.sheetsForAbsent ?? 0), limit: b.limit }));
});

app.post('/_control/attendance', async (req, res) => {
  res.json(await sendAttendance({ offlineCentres: Number(req.body?.offlineCentres ?? 0) }));
});

app.post('/_control/attendance/release', async (_req, res) => {
  res.json(await releaseAttendance());
});

app.post('/_control/upload', (req, res) => {
  if (!plan) return void res.status(409).json({ error: 'create an exam plan first' });
  const size = Number(req.body?.batchSize ?? 500);
  const nos = [...plan.cands.filter((c) => c.present).map((c) => c.applicationNo), ...plan.sheetsForAbsent];
  const id = randomUUID();
  const prefix = String(req.body?.batchPrefix ?? `hub01-${plan.seed}`);
  const batches = [];
  for (let i = 0; i < nos.length; i += size) batches.push({ ref: `${prefix}-${i / size}`, nos: nos.slice(i, i + size) });
  runs.set(id, { id, status: 'QUEUED', hubId: 'HUB01', batches, uploaded: 0, duplicate: Boolean(req.body?.duplicateBatch) });
  void executeRun(id, req.body?.breakAfter === undefined ? undefined : Number(req.body.breakAfter));
  res.status(202).json({ runId: id, sheets: nos.length, batches: batches.length });
});

app.post('/_control/runs/:id/resume', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return void res.status(404).json({ error: 'no run' });
  void executeRun(run.id);
  res.status(202).json({ runId: run.id });
});

app.get('/_control/runs/:id', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return void res.status(404).json({ error: 'no run' });
  const { batches, ...rest } = run;
  res.json({ ...rest, batches: batches.length });
});

app.post('/_control/rescan', async (req, res) => {
  if (!plan) return void res.status(409).json({ error: 'no plan' });
  const nos: string[] = req.body?.applicationNos ?? [];
  for (const n of nos) {
    const c = plan.cands.find((x) => x.applicationNo === n);
    if (c) c.corrupt = false;
  }
  const id = randomUUID();
  runs.set(id, { id, status: 'QUEUED', hubId: 'HUB01', batches: [{ ref: `rescan-${id.slice(0, 8)}`, nos }], uploaded: 0 });
  await executeRun(id);
  res.json(runs.get(id));
});

app.listen(PORT, () => console.log(JSON.stringify({ msg: 'scan hub simulator listening', port: PORT })));
