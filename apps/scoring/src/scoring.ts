import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { eq, sql } from 'drizzle-orm';
import {
  chaosPoint,
  clock,
  emit,
  EVENT_TYPES,
  getQueue,
  logger,
  PRIORITY,
  raiseAlert,
  redis,
  sha256,
  storage,
  type NormalisationCompletedV1,
} from '@ph/common';
import { db, NORMALISE_QUEUE, pool, RESCORE_CHUNK, SCORING_QUEUE, SHIFTS } from './db';
import { enqueueScore } from './ingest';
import { keyItems, keyVersion, latestKey } from './keys';
import { normalisationVersions, outbox, processes, rescoreRuns, scores, sheets } from './schema';
import { explainChange, normalise, scoreSheet, stats } from './score';

/**
 * Scoring pipeline orchestration: per-sheet scoring gated on attendance,
 * key-change rescoring in chunks, and the normalisation process that publishes
 * a versioned, immutable result set to the results service.
 *
 * Process state machine (processes table):
 *   RESCORING -> NORMALISING -> DONE, with BLOCKED when scoring is incomplete.
 * Every step is driven by DB state, and a 15s sweep re-enqueues anything stuck,
 * so queue loss or worker crashes delay work but never drop it.
 */

/**
 * Scores one sheet against `keyId` (default: the shift's latest key). Only sheets
 * of candidates marked PRESENT are scored; others are flagged and wait, since a
 * sheet for an absent candidate is a red flag. The score row is unique per
 * (sheet, key), so re-scoring with the same key is a no-op.
 */
export async function scoreOne(sheetId: string, keyId?: string) {
  const [s] = await db.select().from(sheets).where(eq(sheets.id, sheetId));
  if (!s || s.readStatus !== 'READ' || !s.responses) return 'not-readable';
  const att = (await db.execute(sql`select status from scoring.attendance where application_no = ${s.applicationNo}`)).rows[0] as any;
  if (!att || att.status !== 'PRESENT') {
    const flag = !att ? 'AWAITING_ATTENDANCE' : 'ABSENT';
    if (s.flag !== flag) {
      await db.update(sheets).set({ flag }).where(eq(sheets.id, sheetId));
      if (flag === 'ABSENT') await raiseAlert('scan.sheet_for_absent', `sheet uploaded for ${s.applicationNo}, marked absent; flagged, not scored`, { sheetId });
    }
    return flag;
  }
  const kid = keyId ?? (await latestKey(s.shiftId))!.id;
  const b = scoreSheet(s.responses, await keyItems(kid));
  await db.transaction(async (tx) => {
    await tx
      .insert(scores)
      .values({ id: randomUUID(), sheetId, applicationNo: s.applicationNo, shiftId: s.shiftId, keyId: kid, ...b, computedAt: await clock.now() })
      .onConflictDoNothing();
    if (s.flag) await tx.update(sheets).set({ flag: null }).where(eq(sheets.id, sheetId));
  });
  return 'scored';
}

/**
 * Upserts attendance from a centre. Last-writer-wins by the centre's own
 * `recordedAt`, so late or replayed uploads can't overwrite a newer correction.
 * Sheets whose attendance actually changed are re-queued for scoring.
 */
export async function recordAttendance(centreCode: string, shiftId: number, records: { applicationNo: string; status: string; recordedAt: string }[]) {
  const now = await clock.now();
  const changed: string[] = [];
  for (const r of records) {
    if (r.status !== 'PRESENT' && r.status !== 'ABSENT') continue;
    const res = await db.execute(sql`
      insert into scoring.attendance (application_no, centre_code, shift_id, status, recorded_at, received_at)
      values (${r.applicationNo}, ${centreCode}, ${shiftId}, ${r.status}, ${r.recordedAt}, ${now})
      on conflict (application_no) do update set status = excluded.status, recorded_at = excluded.recorded_at,
        received_at = excluded.received_at, centre_code = excluded.centre_code, shift_id = excluded.shift_id
      where scoring.attendance.recorded_at < excluded.recorded_at
      returning application_no`);
    if (res.rows.length) changed.push(r.applicationNo);
  }
  if (changed.length) {
    const affected = await db.execute(sql`select id from scoring.sheets where application_no = any(${sql.param(changed)}::text[]) and read_status = 'READ'`);
    for (const s of affected.rows as { id: string }[]) await enqueueScore(s.id, `-att-${now.getTime()}`);
  }
  return { received: records.length, applied: changed.length };
}

/** Starts a RESCORE or normalisation process. With key changes it first rescores the affected shifts; otherwise it normalises straight away. */
export async function startProcess(kind: string, reason: string, shiftKeys: { shiftId: number; keyId: string }[]) {
  const id = randomUUID();
  const now = await clock.now();
  await db.insert(processes).values({ id, kind, state: shiftKeys.length ? 'RESCORING' : 'NORMALISING', reason, createdAt: now, lastModifiedAt: now });
  for (const sk of shiftKeys) await startRescore(id, sk.shiftId, sk.keyId);
  if (!shiftKeys.length) await enqueueNormalise(id);
  return id;
}

/** Materialises one rescore item per READ sheet in the shift (chunked), so progress is durable and resumable. */
async function startRescore(processId: string, shiftId: number, keyId: string) {
  const runId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(rescoreRuns).values({ id: runId, processId, shiftId, keyId, total: 0, status: 'RUNNING', createdAt: await clock.now() });
    const r = await tx.execute(sql`
      insert into scoring.rescore_items (run_id, sheet_id, chunk_no, status)
      select ${runId}, id, ((row_number() over (order by id)) - 1) / ${RESCORE_CHUNK}, 'QUEUED'
      from scoring.sheets where shift_id = ${shiftId} and read_status = 'READ'`);
    await tx.update(rescoreRuns).set({ total: r.rowCount ?? 0, status: r.rowCount ? 'RUNNING' : 'DONE' }).where(eq(rescoreRuns.id, runId));
  });
  await enqueueRescoreChunks(runId);
  await maybeAdvance(processId);
}

export async function enqueueRescoreChunks(runId: string, suffix = '') {
  const chunks = await db.execute(sql`select distinct chunk_no from scoring.rescore_items where run_id = ${runId} and status = 'QUEUED'`);
  await getQueue(SCORING_QUEUE).addBulk(
    (chunks.rows as { chunk_no: number }[]).map((c) => ({
      name: 'chunk',
      data: { runId, chunkNo: c.chunk_no },
      opts: { jobId: `rescore-${runId}-${c.chunk_no}${suffix}`, priority: PRIORITY.bulk },
    })),
  );
  return chunks.rows.length;
}

/**
 * Rescores the QUEUED items of a chunk, marking each DONE individually so a
 * crash mid-chunk (chaos point) resumes where it left off. The last chunk to
 * finish flips the run to DONE via a guarded UPDATE and advances the process.
 */
export async function processRescoreChunk(runId: string, chunkNo: number) {
  const [run] = await db.select().from(rescoreRuns).where(eq(rescoreRuns.id, runId));
  if (!run) return 'no-run';
  const items = await db.execute(sql`
    select sheet_id from scoring.rescore_items where run_id = ${runId} and chunk_no = ${chunkNo} and status = 'QUEUED' order by sheet_id`);
  let i = 0;
  for (const it of items.rows as { sheet_id: string }[]) {
    await scoreOne(it.sheet_id, run.keyId);
    await db.execute(sql`update scoring.rescore_items set status = 'DONE' where run_id = ${runId} and sheet_id = ${it.sheet_id}`);
    if (++i === Math.floor(items.rows.length / 2)) await chaosPoint('scoring.mid_chunk');
  }
  const left = await db.execute(sql`select 1 from scoring.rescore_items where run_id = ${runId} and status = 'QUEUED' limit 1`);
  if (left.rows.length === 0) {
    const done = await db.execute(sql`update scoring.rescore_runs set status = 'DONE', finished_at = ${await clock.now()} where id = ${runId} and status = 'RUNNING' returning id`);
    if (done.rows.length && run.processId) await maybeAdvance(run.processId);
  }
  return { chunkNo, rescored: items.rows.length };
}

/** Advances the process once all its rescore runs are DONE. Guarded on state = RESCORING so concurrent callers advance it exactly once. */
async function maybeAdvance(processId: string) {
  const open = await db.execute(sql`select 1 from scoring.rescore_runs where process_id = ${processId} and status <> 'DONE' limit 1`);
  if (open.rows.length) return;
  const r = await db.execute(sql`
    update scoring.processes set state = case when kind = 'RESCORE' then 'DONE' else 'NORMALISING' end, last_modified_at = now()
    where id = ${processId} and state = 'RESCORING' returning state`);
  if ((r.rows[0] as any)?.state === 'NORMALISING') await enqueueNormalise(processId);
}

async function enqueueNormalise(processId: string, suffix = '') {
  await getQueue(NORMALISE_QUEUE).add('normalise', { processId }, { jobId: `normalise-${processId}${suffix}` });
}

/**
 * Gate for normalisation. A shift is ready only when its key is FINAL, no sheet
 * awaits human review or attendance, every PRESENT candidate has a sheet, and
 * every eligible sheet is scored against the latest key. Normalising early would
 * publish ranks that later shift.
 */
export async function completeness() {
  const shifts = [];
  let complete = true;
  for (const shiftId of SHIFTS) {
    const key = await latestKey(shiftId);
    const q = async (s: ReturnType<typeof sql>) => Number(((await db.execute(s)).rows[0] as any).n);
    const present = await q(sql`select count(*) as n from scoring.attendance where shift_id = ${shiftId} and status = 'PRESENT'`);
    const scored = key ? await q(sql`select count(*) as n from scoring.scores where key_id = ${key.id}`) : 0;
    const needsReview = await q(sql`select count(*) as n from scoring.sheets where shift_id = ${shiftId} and read_status = 'NEEDS_REVIEW'`);
    const awaitingAttendance = await q(sql`select count(*) as n from scoring.sheets where shift_id = ${shiftId} and flag = 'AWAITING_ATTENDANCE'`);
    const presentWithoutSheet = await q(sql`
      select count(*) as n from scoring.attendance a where a.shift_id = ${shiftId} and a.status = 'PRESENT'
        and not exists (select 1 from scoring.sheets s where s.application_no = a.application_no)`);
    const unscored = key
      ? await q(sql`
          select count(*) as n from scoring.sheets s join scoring.attendance a on a.application_no = s.application_no and a.status = 'PRESENT'
          where s.shift_id = ${shiftId} and s.read_status = 'READ'
            and not exists (select 1 from scoring.scores sc where sc.sheet_id = s.id and sc.key_id = ${key.id})`)
      : 0;
    const finalKey = key?.status === 'FINAL';
    const ok = finalKey && needsReview === 0 && awaitingAttendance === 0 && presentWithoutSheet === 0 && unscored === 0 && present > 0;
    if (!ok) complete = false;
    shifts.push({ shiftId, keyVersion: key?.version, keyStatus: key?.status, present, scored, needsReview, awaitingAttendance, presentWithoutSheet, unscored, ready: ok });
  }
  return { complete, shifts };
}

/**
 * Computes normalised scores for all PRESENT candidates and publishes them as a
 * new normalisation version: immutable NDJSON snapshot in object storage, rows
 * in normalised_scores, and NormalisationCompleted in the outbox, in one tx.
 * If scoring is incomplete the process is parked as BLOCKED (the sweep retries).
 */
export async function runNormalisation(processId: string) {
  const [proc] = await db.select().from(processes).where(eq(processes.id, processId));
  if (!proc || proc.state === 'DONE') return 'done';
  const c = await completeness();
  if (!c.complete) {
    await db.update(processes).set({ state: 'BLOCKED', detail: c, lastModifiedAt: await clock.now() }).where(eq(processes.id, processId));
    logger.warn({ processId }, 'normalisation blocked: scoring incomplete');
    return { blocked: true, completeness: c };
  }
  const keys: NormalisationCompletedV1['keys'] = [];
  for (const shiftId of SHIFTS) {
    const k = (await latestKey(shiftId))!;
    keys.push({ shiftId, keyId: k.id, version: k.version, status: k.status });
  }
  const rows = (
    await pool.query(
      `select s.id as sheet_id, s.application_no, s.shift_id, s.image_key, s.responses, sc.id as score_id, sc.raw::float8 as raw,
              sc.correct, sc.wrong, sc.blank, prov.raw::float8 as provisional_raw
       from scoring.scores sc
       join scoring.sheets s on s.id = sc.sheet_id
       join scoring.attendance a on a.application_no = s.application_no and a.status = 'PRESENT'
       left join scoring.answer_keys pk on pk.shift_id = s.shift_id and pk.version = 1
       left join scoring.scores prov on prov.sheet_id = s.id and prov.key_id = pk.id
       where sc.key_id = any($1::uuid[])
       order by s.application_no`,
      [keys.map((k) => k.keyId)],
    )
  ).rows as any[];

  // Test-only fault injection: skews one shift's mean so scenarios can check that bad
  // normalisation is caught. One-shot: the flag is deleted after use.
  const skew = Number((await redis().get('fault:normalisation:skew_shift')) ?? 0);
  const perShift = new Map<number, ReturnType<typeof stats>>();
  for (const shiftId of SHIFTS) {
    const st = stats(rows.filter((r) => r.shift_id === shiftId).map((r) => r.raw));
    perShift.set(shiftId, skew === shiftId ? { ...st, mean: st.mean + 5 } : st);
  }
  if (skew) await redis().del('fault:normalisation:skew_shift');
  const overall = stats(rows.map((r) => r.raw));

  const provisional = new Map<number, Awaited<ReturnType<typeof keyItems>>>();
  const final = new Map<number, Awaited<ReturnType<typeof keyItems>>>();
  for (const k of keys) {
    final.set(k.shiftId, await keyItems(k.keyId));
    const p = await keyVersion(k.shiftId, 1);
    if (p) provisional.set(k.shiftId, await keyItems(p.id));
  }
  // keyChanges explains per question how the provisional -> final key changed this candidate's marks.
  const out = rows.map((r) => ({
    applicationNo: r.application_no,
    shiftId: r.shift_id,
    sheetId: r.sheet_id,
    imageKey: r.image_key,
    scoreId: r.score_id,
    keyId: keys.find((k) => k.shiftId === r.shift_id)!.keyId,
    keyVersion: keys.find((k) => k.shiftId === r.shift_id)!.version,
    raw: r.raw,
    correct: r.correct,
    wrong: r.wrong,
    blank: r.blank,
    provisionalRaw: r.provisional_raw,
    normalised: normalise(r.raw, perShift.get(r.shift_id)!, overall),
    keyChanges: provisional.has(r.shift_id) ? explainChange(r.responses, provisional.get(r.shift_id)!, final.get(r.shift_id)!) : [],
  }));

  const statsJson = { overall, shifts: Object.fromEntries([...perShift].map(([k, v]) => [k, v])), skewInjected: skew || undefined };
  const id = randomUUID();
  const body = gzipSync(Buffer.from(out.map((o) => JSON.stringify(o)).join('\n')));
  const sha = sha256(body);
  const snapshotKey = `normalisation/${id}.ndjson.gz`;
  await storage.put(snapshotKey, body, 'application/gzip');

  await db.transaction(async (tx) => {
    // The snapshot was uploaded before this tx; a crash here leaves an orphan object but no published version.
    const v = (await tx.execute(sql`select coalesce(max(version), 0) + 1 as v from scoring.normalisation_versions`)).rows[0] as any;
    const version = Number(v.v);
    await tx.insert(normalisationVersions).values({ id, version, keys, stats: statsJson, reason: proc.reason, candidates: out.length, snapshotKey, sha256: sha, createdAt: await clock.now() });
    for (let i = 0; i < out.length; i += 10_000) {
      const part = out.slice(i, i + 10_000);
      await tx.execute(sql`
        insert into scoring.normalised_scores (norm_version_id, application_no, score_id, raw, normalised)
        select ${id}, a, s, r, n from unnest(${sql.param(part.map((p) => p.applicationNo))}::text[], ${sql.param(part.map((p) => p.scoreId))}::uuid[],
          ${sql.param(part.map((p) => p.raw))}::numeric[], ${sql.param(part.map((p) => p.normalised))}::numeric[]) as t(a, s, r, n)`);
    }
    await tx.update(processes).set({ state: 'DONE', normVersionId: id, detail: { version }, lastModifiedAt: await clock.now() }).where(eq(processes.id, processId));
    await emit<NormalisationCompletedV1>(tx, outbox, {
      type: EVENT_TYPES.NormalisationCompleted,
      version: 1,
      aggregateId: id,
      payload: { normVersionId: id, version, reason: proc.reason, snapshotKey, sha256: sha, count: out.length, keys },
    });
  });
  logger.info({ processId, normVersionId: id, candidates: out.length }, 'normalisation published');
  return { normVersionId: id, candidates: out.length };
}

/**
 * Periodic repair (every 15s): scores sheets missing a score for the latest key
 * (skipped while a rescore run for that shift is in progress), re-enqueues stuck
 * rescore runs, and retries BLOCKED/NORMALISING processes.
 */
export async function sweepScoring() {
  const bucket = Math.floor(Date.now() / 30_000);
  let n = 0;
  for (const shiftId of SHIFTS) {
    const key = await latestKey(shiftId);
    if (!key) continue;
    const missing = await db.execute(sql`
      select s.id from scoring.sheets s join scoring.attendance a on a.application_no = s.application_no and a.status = 'PRESENT'
      where s.shift_id = ${shiftId} and s.read_status = 'READ'
        and not exists (select 1 from scoring.scores sc where sc.sheet_id = s.id and sc.key_id = ${key.id})
        and not exists (select 1 from scoring.rescore_runs r where r.shift_id = ${shiftId} and r.status = 'RUNNING')
      limit 2000`);
    for (const r of missing.rows as { id: string }[]) await enqueueScore(r.id, `-sweep-${bucket}`);
    n += missing.rows.length;
  }
  const stuck = await db.execute(sql`select id from scoring.rescore_runs where status = 'RUNNING' and created_at < now() - interval '1 minute'`);
  for (const r of stuck.rows as { id: string }[]) await enqueueRescoreChunks(r.id, `-s${bucket}`);
  // 20s debounce: a BLOCKED process is retried periodically until completeness passes.
  const blocked = await db.execute(sql`select id from scoring.processes where state in ('BLOCKED', 'NORMALISING') and last_modified_at < now() - interval '20 seconds'`);
  for (const p of blocked.rows as { id: string }[]) {
    await db.execute(sql`update scoring.processes set state = 'NORMALISING', last_modified_at = now() where id = ${p.id} and state = 'BLOCKED'`);
    await enqueueNormalise(p.id, `-s${bucket}`);
  }
  return { rescoreSheets: n, stuckRuns: stuck.rows.length, retriedProcesses: blocked.rows.length };
}
