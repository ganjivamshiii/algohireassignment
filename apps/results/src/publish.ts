import { createHash, createHmac, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { desc, eq, sql } from 'drizzle-orm';
import { clock, emit, EVENT_TYPES, HttpError, logger, raiseAlert, redis, storage, type ResultPublishedV1 } from '@ph/common';
import { cacheKey, db, pool } from './db';
import { buildMerit, meritHash, type MeritRow } from './merit';
import { departments, normImports, outbox, revisions } from './schema';

/**
 * Results publication.
 *
 * A revision is a complete, immutable merit list built from one normalisation
 * version. It is computed and stored ahead of time as SCHEDULED, then flipped to
 * PUBLISHED by a 1s tick once publish_at passes, so the reveal itself is a tiny
 * transaction regardless of candidate count. Candidate lookups are pre-built per
 * revision and gated by visible_from, so nobody can see a result early.
 * Corrections are new revisions with a mandatory reason; candidates see the diff.
 * Department selection lists are pushed to department webhooks in strict
 * per-department sequence with retries.
 */

/** Loads a normalisation snapshot and verifies its hash against what scoring announced. */
export async function loadNormRows(normVersionId: string) {
  const [imp] = await db.select().from(normImports).where(eq(normImports.normVersionId, normVersionId));
  if (!imp) throw new HttpError(404, 'normalisation version not imported');
  const body = await storage.get(imp.snapshotKey);
  if (createHash('sha256').update(body).digest('hex') !== imp.sha256) throw new HttpError(500, 'normalisation snapshot hash mismatch');
  const rows = gunzipSync(body).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { imp, rows };
}

/** Joins scored rows with registration data (for DOB tie-breaks/names). Refuses if any scored candidate is unknown here. */
async function computeMerit(normVersionId: string) {
  const { imp, rows } = await loadNormRows(normVersionId);
  const dobs = new Map(((await pool.query('select application_no, dob::text as dob, name from results.candidates')).rows as any[]).map((r) => [r.application_no, r]));
  const missing = rows.filter((r) => !dobs.has(r.applicationNo));
  if (missing.length) throw new HttpError(409, `${missing.length} scored candidates unknown to results; registration snapshot not imported?`);
  const depts = await db.select().from(departments);
  const merit = buildMerit(
    rows.map((r) => ({ applicationNo: r.applicationNo, normalised: r.normalised, raw: r.raw, wrong: r.wrong, dob: dobs.get(r.applicationNo)!.dob })),
    depts,
  );
  return { imp, rows, merit, hash: meritHash(merit), dobs };
}

/** Per-candidate result document: marks, rank, selection, the change vs previous revision, and full traceability to sheet/key/normalisation. */
function lookupPayload(revisionNo: number, reason: string, imp: any, r: any, m: MeritRow, name: string, prev: any) {
  return {
    applicationNo: r.applicationNo,
    name,
    revisionNo,
    reason,
    raw: r.raw,
    normalised: r.normalised,
    rank: m.rank,
    correct: r.correct,
    wrong: r.wrong,
    blank: r.blank,
    selectedFor: m.departmentId,
    provisionalRaw: r.provisionalRaw,
    keyChanges: r.keyChanges,
    previous: prev ? { revisionNo: prev.revisionNo, raw: prev.raw, normalised: prev.normalised, rank: prev.rank, selectedFor: prev.selectedFor } : null,
    trace: { sheetId: r.sheetId, imageKey: r.imageKey, keyId: r.keyId, keyVersion: r.keyVersion, scoreId: r.scoreId, normVersionId: imp.normVersionId, normVersion: imp.version },
  };
}

/**
 * Precomputes revision N+1 and stores it SCHEDULED for `publishAt`. Only allowed
 * from FINAL keys. For a correction, the notification audience is only the
 * candidates whose outcome actually changed. The audience list is written to
 * object storage (it can be large) and referenced from the ResultPublished event.
 */
export async function scheduleRevision(o: { normVersionId?: string; publishAt: Date; reason: string; by: string }) {
  const [latestImp] = await db.select().from(normImports).orderBy(desc(normImports.version)).limit(1);
  const normVersionId = o.normVersionId ?? latestImp?.normVersionId;
  if (!normVersionId) throw new HttpError(409, 'no normalisation received from scoring yet');
  const { imp, rows, merit, hash, dobs } = await computeMerit(normVersionId);
  const notFinal = (imp.keys as any[]).filter((k) => k.status !== 'FINAL');
  if (notFinal.length) throw new HttpError(409, 'results can only be published from final answer keys', { error: 'keys_not_final', shifts: notFinal });

  const [prevRev] = await db.select().from(revisions).where(eq(revisions.status, 'PUBLISHED')).orderBy(desc(revisions.revisionNo)).limit(1);
  if (prevRev && !o.reason) throw new HttpError(400, 'a correction needs a reason');
  const prev = new Map<string, any>();
  if (prevRev) {
    const p = await pool.query('select application_no, payload from results.result_lookup where revision_no = $1', [prevRev.revisionNo]);
    for (const x of p.rows as any[]) prev.set(x.application_no, x.payload);
  }
  const byNo = new Map(rows.map((r: any) => [r.applicationNo, r]));
  const id = randomUUID();
  const now = await clock.now();
  const revisionNo = (prevRev?.revisionNo ?? 0) + 1;
  const reason = o.reason || 'result published';
  const changed: string[] = [];
  const payloads = merit.map((m) => {
    const p = lookupPayload(revisionNo, reason, imp, byNo.get(m.applicationNo), m, dobs.get(m.applicationNo)!.name, prev.get(m.applicationNo));
    const pv = prev.get(m.applicationNo);
    if (!pv || pv.raw !== p.raw || pv.normalised !== p.normalised || pv.rank !== p.rank || pv.selectedFor !== p.selectedFor) changed.push(m.applicationNo);
    return p;
  });
  const audience = prevRev ? changed : merit.map((m) => m.applicationNo);
  const audienceKey = `results/${id}/audience.json`;
  await storage.put(audienceKey, JSON.stringify(audience), 'application/json');

  await db.transaction(async (tx) => {
    // Unique revision_no plus one_scheduled_revision make a concurrent second schedule fail here instead of forking history.
    await tx.insert(revisions).values({
      id, revisionNo, normVersionId, reason, publishAt: o.publishAt, status: 'SCHEDULED', meritHash: hash,
      candidates: merit.length, changed: prevRev ? changed.length : null, createdBy: o.by, createdAt: now,
    });
    for (let i = 0; i < merit.length; i += 5000) {
      const part = merit.slice(i, i + 5000);
      const pl = payloads.slice(i, i + 5000);
      await tx.execute(sql`
        insert into results.merit (revision_id, application_no, rank, raw, normalised, wrong, department_id)
        select ${id}, a, r, w, n, wr, d from unnest(${sql.param(part.map((m) => m.applicationNo))}::text[], ${sql.param(part.map((m) => m.rank))}::int[],
          ${sql.param(part.map((m) => m.raw))}::numeric[], ${sql.param(part.map((m) => m.normalised))}::numeric[], ${sql.param(part.map((m) => m.wrong))}::smallint[],
          ${sql.param(part.map((m) => m.departmentId))}::text[]) as t(a, r, w, n, wr, d)`);
      await tx.execute(sql`
        insert into results.result_lookup (application_no, revision_no, visible_from, dob, payload)
        select a, ${revisionNo}, ${o.publishAt}, d::date, p::jsonb from unnest(${sql.param(part.map((m) => m.applicationNo))}::text[],
          ${sql.param(part.map((m) => m.dob))}::text[], ${sql.param(pl.map((p) => JSON.stringify(p)))}::text[]) as t(a, d, p)`);
    }
  });
  await warmCache(merit.map((m) => m.applicationNo));
  logger.info({ revisionNo, candidates: merit.length, changed: changed.length, publishAt: o.publishAt }, 'result revision scheduled');
  return { revisionId: id, revisionNo, publishAt: o.publishAt, candidates: merit.length, changed: prevRev ? changed.length : undefined, meritHash: hash };
}

/** Preloads per-candidate lookup docs (all revisions) into Redis ahead of the result-day traffic spike. */
export async function warmCache(applicationNos: string[]) {
  for (let i = 0; i < applicationNos.length; i += 2000) {
    const part = applicationNos.slice(i, i + 2000);
    const rows = (
      await pool.query(
        `select application_no, dob::text as dob, json_agg(json_build_object('revisionNo', revision_no, 'visibleFrom', visible_from, 'payload', payload) order by revision_no) as revs
         from results.result_lookup where application_no = any($1::text[]) group by application_no, dob`,
        [part],
      )
    ).rows as any[];
    const m = redis().multi();
    for (const r of rows) m.set(cacheKey(r.application_no), JSON.stringify({ dob: r.dob, revisions: r.revs }));
    await m.exec();
  }
}

/**
 * Candidate result read path: Redis first, DB fallback, and Redis failures are
 * tolerated (degrades to DB rather than erroring). Visibility is filtered at read
 * time against the platform clock, so cached future revisions stay hidden.
 */
export async function lookup(applicationNo: string) {
  let cached: any;
  try {
    const raw = await redis().get(cacheKey(applicationNo));
    if (raw) cached = JSON.parse(raw);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'cache unavailable, reading database');
  }
  if (!cached) {
    const r = await pool.query(
      `select dob::text as dob, json_agg(json_build_object('revisionNo', revision_no, 'visibleFrom', visible_from, 'payload', payload) order by revision_no) as revs
       from results.result_lookup where application_no = $1 group by dob`,
      [applicationNo],
    );
    if (!r.rows[0]) return undefined;
    cached = { dob: r.rows[0].dob, revisions: r.rows[0].revs };
    await redis().set(cacheKey(applicationNo), JSON.stringify(cached)).catch(() => undefined);
  }
  const now = (await clock.now()).getTime();
  const visible = (cached.revisions as any[]).filter((v) => Date.parse(v.visibleFrom) <= now);
  return { dob: cached.dob as string, visible };
}

/** Publishes every SCHEDULED revision whose time has come. Called every second by the results tick. */
export async function publishDue() {
  const now = await clock.now();
  const due = await db.execute(sql`select id from results.revisions where status = 'SCHEDULED' and publish_at <= ${now}`);
  for (const d of due.rows as { id: string }[]) await publishRevision(d.id);
  return due.rows.length;
}

/**
 * SCHEDULED -> PUBLISHED under a row lock (idempotent: concurrent ticks no-op).
 * In the same tx: emit ResultPublished and enqueue one department delivery per
 * department whose selection list changed vs the previous published revision.
 * publishedAt is set to the scheduled time, not wall time, so it's what was announced.
 */
async function publishRevision(id: string) {
  await db.transaction(async (tx) => {
    const [rev] = await tx.select().from(revisions).where(eq(revisions.id, id)).for('update');
    if (!rev || rev.status !== 'SCHEDULED') return;
    await tx.update(revisions).set({ status: 'PUBLISHED', publishedAt: rev.publishAt }).where(eq(revisions.id, id));
    const audience = JSON.parse((await storage.get(`results/${id}/audience.json`)).toString()) as string[];
    await emit<ResultPublishedV1>(tx, outbox, {
      type: EVENT_TYPES.ResultPublished,
      version: 1,
      aggregateId: id,
      payload: { revisionId: id, revisionNo: rev.revisionNo, reason: rev.reason, publishedAt: rev.publishAt.toISOString(), audienceKey: `results/${id}/audience.json`, audienceCount: audience.length, correction: rev.revisionNo > 1 },
    });
    const prev = await tx.execute(sql`select id from results.revisions where status = 'PUBLISHED' and revision_no < ${rev.revisionNo} order by revision_no desc limit 1`);
    const prevId = (prev.rows[0] as any)?.id;
    const lists = await tx.execute(sql`
      select department_id, json_agg(json_build_object('applicationNo', application_no, 'rank', rank) order by rank) as sel
      from results.merit where revision_id = ${id} and department_id is not null group by department_id`);
    const prevLists = prevId
      ? new Map(((await tx.execute(sql`
          select department_id, json_agg(json_build_object('applicationNo', application_no, 'rank', rank) order by rank) as sel
          from results.merit where revision_id = ${prevId} and department_id is not null group by department_id`)).rows as any[]).map((r) => [r.department_id, r.sel]))
      : new Map();
    const depts = await tx.select().from(departments);
    for (const d of depts) {
      const sel = ((lists.rows as any[]).find((r) => r.department_id === d.id)?.sel ?? []) as { applicationNo: string; rank: number }[];
      const before = (prevLists.get(d.id) ?? []) as { applicationNo: string; rank: number }[];
      if (prevId && JSON.stringify(sel) === JSON.stringify(before)) continue;
      const beforeSet = new Set(before.map((x) => x.applicationNo));
      const afterSet = new Set(sel.map((x) => x.applicationNo));
      const seq = Number(((await tx.execute(sql`select coalesce(max(seq), 0) + 1 as s from results.department_deliveries where department_id = ${d.id}`)).rows[0] as any).s);
      const payload = {
        deliveryId: randomUUID(),
        departmentId: d.id,
        seq,
        revisionNo: rev.revisionNo,
        reason: rev.reason,
        publishedAt: rev.publishAt.toISOString(),
        selections: sel,
        added: sel.filter((x) => !beforeSet.has(x.applicationNo)).map((x) => x.applicationNo),
        removed: before.filter((x) => !afterSet.has(x.applicationNo)).map((x) => x.applicationNo),
      };
      await tx.execute(sql`
        insert into results.department_deliveries (id, department_id, seq, revision_no, payload, status, next_attempt_at, created_at)
        values (${payload.deliveryId}, ${d.id}, ${seq}, ${rev.revisionNo}, ${JSON.stringify(payload)}::jsonb, 'PENDING', ${rev.publishAt}, ${await clock.now()})`);
    }
  });
}

/** HMAC-SHA256 signature header so departments can verify deliveries came from us. */
export function signPayload(secret: string, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

/**
 * Webhook delivery to departments. Strict per-department ordering: a delivery is
 * only attempted once every earlier seq for that department is delivered, so a
 * department can never apply revision N+1 before N. Failures back off
 * exponentially (10s doubling, capped at 1h) and alert on the 5th attempt.
 * At-least-once: departments dedupe on x-ph-delivery-id / x-ph-seq.
 */
export async function deliverDue() {
  const now = await clock.now();
  const due = await db.execute(sql`
    select d.id, d.department_id, d.seq, d.payload, d.attempts, dp.webhook_url, dp.secret
    from results.department_deliveries d join results.departments dp on dp.id = d.department_id
    where d.status = 'PENDING' and d.next_attempt_at <= ${now}
      and not exists (select 1 from results.department_deliveries e where e.department_id = d.department_id and e.status = 'PENDING' and e.seq < d.seq)
    order by d.created_at limit 50`);
  for (const d of due.rows as any[]) {
    const body = JSON.stringify(d.payload);
    let ok = false;
    let err = '';
    try {
      const res = await fetch(d.webhook_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ph-signature': signPayload(d.secret, body), 'x-ph-delivery-id': d.id, 'x-ph-seq': String(d.seq) },
        body,
        signal: AbortSignal.timeout(5000),
      });
      ok = res.status >= 200 && res.status < 300;
      if (!ok) err = `HTTP ${res.status}`;
    } catch (e) {
      err = (e as Error).message;
    }
    const attempts = d.attempts + 1;
    if (ok) {
      await db.execute(sql`update results.department_deliveries set status = 'DELIVERED', attempts = ${attempts}, delivered_at = ${await clock.now()} where id = ${d.id}`);
    } else {
      const delayMs = Math.min(10_000 * 2 ** Math.min(attempts, 10), 3600_000);
      const next = new Date((await clock.now()).getTime() + delayMs);
      await db.execute(sql`update results.department_deliveries set attempts = ${attempts}, last_error = ${err}, next_attempt_at = ${next} where id = ${d.id}`);
      if (attempts === 5) await raiseAlert('department.delivery_failing', `delivery ${d.seq} to ${d.department_id} failing: ${err}`);
    }
  }
  return due.rows.length;
}

/**
 * Disaster-recovery / audit tool: recomputes a revision's merit from its
 * normalisation snapshot. If the hash differs from what was published, it alerts
 * and changes nothing; if it matches, it rewrites the derived merit and lookup
 * rows and re-warms the cache.
 */
export async function rebuildMerit(revisionNo: number) {
  const [rev] = await db.select().from(revisions).where(eq(revisions.revisionNo, revisionNo));
  if (!rev) throw new HttpError(404, 'no such revision');
  const prevRev = (await db.execute(sql`select revision_no from results.revisions where revision_no < ${revisionNo} order by revision_no desc limit 1`)).rows[0] as any;
  const { imp, rows, merit, hash, dobs } = await computeMerit(rev.normVersionId);
  const matches = hash === rev.meritHash;
  if (!matches) {
    await raiseAlert('results.rebuild_mismatch', `rebuilt merit for revision ${revisionNo} does not match the published hash`);
    return { revisionNo, matches, rebuiltHash: hash, publishedHash: rev.meritHash };
  }
  const prev = new Map<string, any>();
  if (prevRev) {
    const p = await pool.query('select application_no, payload from results.result_lookup where revision_no = $1', [prevRev.revision_no]);
    for (const x of p.rows as any[]) prev.set(x.application_no, x.payload);
  }
  const byNo = new Map(rows.map((r: any) => [r.applicationNo, r]));
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from results.merit where revision_id = ${rev.id}`);
    await tx.execute(sql`delete from results.result_lookup where revision_no = ${revisionNo}`);
    for (let i = 0; i < merit.length; i += 5000) {
      const part = merit.slice(i, i + 5000);
      const pl = part.map((m) => lookupPayload(revisionNo, rev.reason, imp, byNo.get(m.applicationNo), m, dobs.get(m.applicationNo)!.name, prev.get(m.applicationNo)));
      await tx.execute(sql`
        insert into results.merit (revision_id, application_no, rank, raw, normalised, wrong, department_id)
        select ${rev.id}, a, r, w, n, wr, d from unnest(${sql.param(part.map((m) => m.applicationNo))}::text[], ${sql.param(part.map((m) => m.rank))}::int[],
          ${sql.param(part.map((m) => m.raw))}::numeric[], ${sql.param(part.map((m) => m.normalised))}::numeric[], ${sql.param(part.map((m) => m.wrong))}::smallint[],
          ${sql.param(part.map((m) => m.departmentId))}::text[]) as t(a, r, w, n, wr, d)`);
      await tx.execute(sql`
        insert into results.result_lookup (application_no, revision_no, visible_from, dob, payload)
        select a, ${revisionNo}, ${rev.publishAt}, d::date, p::jsonb from unnest(${sql.param(part.map((m) => m.applicationNo))}::text[],
          ${sql.param(part.map((m) => m.dob))}::text[], ${sql.param(pl.map((p) => JSON.stringify(p)))}::text[]) as t(a, d, p)`);
    }
  });
  await warmCache(merit.map((m) => m.applicationNo));
  return { revisionNo, matches, rows: merit.length, meritHash: hash };
}
