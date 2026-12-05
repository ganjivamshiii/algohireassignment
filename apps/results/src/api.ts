import { asc, desc, eq, sql } from 'drizzle-orm';
import { clock, createApp, HttpError, listen, redis, requireRole, startOutboxRelay, testOnly } from '@ph/common';
import { db, pool, SCHEMA } from './db';
import { meritHash } from './merit';
import { lookup, rebuildMerit, scheduleRevision } from './publish';
import { revisions } from './schema';

/**
 * Results HTTP API: the high-traffic candidate result lookup, revision
 * scheduling/inspection, merit rebuild, department pull endpoints (a fallback to
 * webhooks), delivery ops, and invariant audits. Also hosts the results outbox relay.
 */
const app = createApp({ replay: { db, schema: SCHEMA } });

app.get('/results/:applicationNo', async (req, res) => {
  const no = String(req.params.applicationNo);
  const p = req.principal;
  const r = await lookup(no);
  // Anonymous access by applicationNo + DOB is allowed. Every failure (unknown, wrong DOB, not yet
  // visible) returns the same 404 so the endpoint can't be used to probe numbers or DOBs.
  const authorised = p?.role === 'admin' || (p?.role === 'candidate' && p.applicationNo === no) || (r && req.query.dob === r.dob);
  if (!r || !authorised || r.visible.length === 0) {
    res.set('cache-control', 'no-store');
    return void res.status(404).json({ status: 'NOT_PUBLISHED', message: 'No published result for these details yet.' });
  }
  const current = r.visible[r.visible.length - 1];
  // Short private cache absorbs refresh storms on result day without risking a shared cache leak.
  res.set('cache-control', 'private, max-age=30');
  res.json({
    status: 'PUBLISHED',
    current: current.payload,
    revisions: r.visible.map((v: any) => ({ revisionNo: v.revisionNo, publishedAt: v.visibleFrom, reason: v.payload.reason, raw: v.payload.raw, normalised: v.payload.normalised, rank: v.payload.rank, selectedFor: v.payload.selectedFor })),
  });
});

app.post('/admin/results/revisions', requireRole('admin'), async (req, res) => {
  const publishAt = req.body?.publishAt ? new Date(req.body.publishAt) : await clock.now();
  if (Number.isNaN(publishAt.getTime())) throw new HttpError(400, 'bad publishAt');
  res.status(201).json(await scheduleRevision({ normVersionId: req.body?.normVersionId, publishAt, reason: String(req.body?.reason ?? ''), by: req.principal!.sub }));
});

app.get('/admin/results/revisions', requireRole('admin'), async (_req, res) => {
  res.json(await db.select().from(revisions).orderBy(asc(revisions.revisionNo)));
});

app.get('/admin/results/revisions/:no/merit', requireRole('admin'), async (req, res) => {
  const [rev] = await db.select().from(revisions).where(eq(revisions.revisionNo, Number(req.params.no)));
  if (!rev) throw new HttpError(404, 'no such revision');
  const limit = Math.min(Number(req.query.limit ?? 100), 100_000);
  const r = await pool.query('select application_no, rank, raw::float8, normalised::float8, wrong, department_id from results.merit where revision_id = $1 order by rank limit $2', [rev.id, limit]);
  res.json({ revisionNo: rev.revisionNo, meritHash: rev.meritHash, rows: r.rows });
});

app.post('/admin/merit/rebuild', requireRole('admin'), async (req, res) => {
  const nos = req.body?.revisionNo
    ? [Number(req.body.revisionNo)]
    : (await db.select({ n: revisions.revisionNo }).from(revisions).orderBy(asc(revisions.revisionNo))).map((r) => r.n);
  const out = [];
  for (const n of nos) out.push(await rebuildMerit(n));
  res.json(out);
});

app.get('/departments/:id/selections', requireRole('department', 'admin'), async (req, res) => {
  const id = String(req.params.id);
  if (req.principal!.role === 'department' && req.principal!.departmentId !== id) throw new HttpError(403, 'forbidden');
  const [rev] = await db.select().from(revisions).where(eq(revisions.status, 'PUBLISHED')).orderBy(desc(revisions.revisionNo)).limit(1);
  if (!rev) return void res.json({ revisionNo: null, selections: [] });
  const r = await pool.query('select application_no, rank from results.merit where revision_id = $1 and department_id = $2 order by rank', [rev.id, id]);
  res.json({ departmentId: id, revisionNo: rev.revisionNo, selections: r.rows });
});

/** Pull-based catch-up for departments by seq; only deliveries of already PUBLISHED revisions are exposed. */
app.get('/departments/:id/notifications', requireRole('department', 'admin'), async (req, res) => {
  const id = String(req.params.id);
  if (req.principal!.role === 'department' && req.principal!.departmentId !== id) throw new HttpError(403, 'forbidden');
  const after = Number(req.query.afterSeq ?? 0);
  const r = await db.execute(sql`
    select seq, payload, status from results.department_deliveries where department_id = ${id} and seq > ${after}
      and revision_no in (select revision_no from results.revisions where status = 'PUBLISHED') order by seq`);
  res.json(r.rows);
});

app.get('/admin/departments/deliveries', requireRole('admin'), async (_req, res) => {
  const r = await db.execute(sql`
    select department_id, status, count(*)::int as n, max(attempts)::int as max_attempts, max(last_error) as last_error
    from results.department_deliveries group by 1, 2 order by 1`);
  res.json(r.rows);
});

/** Ops lever: makes all PENDING deliveries (optionally one department's) due now, skipping their backoff. */
app.post('/admin/departments/deliveries/retry', requireRole('admin'), async (req, res) => {
  const dept = req.body?.departmentId ? String(req.body.departmentId) : null;
  const r = await db.execute(sql`
    update results.department_deliveries set next_attempt_at = ${await clock.now()}
    where status = 'PENDING' and (${dept}::text is null or department_id = ${dept})`);
  res.json({ rescheduled: r.rowCount ?? 0 });
});

/** Test-only: destroys the derived read models (DB + cache) so scenarios can prove /admin/merit/rebuild restores them. */
app.post('/_test/results/wipe', testOnly, requireRole('admin'), async (_req, res) => {
  await db.execute(sql`delete from results.merit`);
  await db.execute(sql`delete from results.result_lookup`);
  let cursor = '0';
  let removed = 0;
  do {
    const [next, keys] = await redis().scan(cursor, 'MATCH', 'res:*', 'COUNT', 1000);
    cursor = next;
    if (keys.length) removed += await redis().del(...keys);
  } while (cursor !== '0');
  res.json({ wiped: true, cacheKeys: removed });
});

/** Invariant checks: gap-free revision numbering with reasons, nothing visible before its announced time, stored merit matches its hash, complete read model, gap-free delivery seqs. */
app.get('/_audit/invariants', requireRole('admin'), async (_req, res) => {
  const check = (rows: any[]) => ({ ok: rows.length === 0, count: rows.length, violations: rows.slice(0, 20) });
  const revs = await db.select().from(revisions).orderBy(asc(revisions.revisionNo));
  const numbering = revs.filter((r, i) => r.revisionNo !== i + 1 || (r.revisionNo > 1 && !r.reason));
  const earlyRows = (await db.execute(sql`
    select l.application_no, l.revision_no from results.result_lookup l join results.revisions r on r.revision_no = l.revision_no
    where l.visible_from <> r.publish_at limit 20`)).rows;
  const hashMismatch = [];
  for (const r of revs) {
    const rows = (await pool.query('select application_no, rank, normalised::float8 as normalised, department_id from results.merit where revision_id = $1 order by rank', [r.id])).rows;
    if (rows.length === 0) continue;
    const h = meritHash(rows.map((x: any) => ({ applicationNo: x.application_no, rank: x.rank, normalised: x.normalised, departmentId: x.department_id, raw: 0, wrong: 0, dob: '' })));
    if (h !== r.meritHash) hashMismatch.push({ revisionNo: r.revisionNo });
  }
  const seqGaps = (await db.execute(sql`
    select department_id from results.department_deliveries group by 1 having max(seq) <> count(*)`)).rows;
  const missingRows = (await db.execute(sql`
    select r.revision_no from results.revisions r where r.candidates <> (select count(*) from results.result_lookup l where l.revision_no = r.revision_no)`)).rows;
  res.json({
    inv7_revisionsNumberedWithReasons: check(numbering),
    inv6_noRowVisibleBeforeAnnouncedMinute: check(earlyRows),
    inv7_meritMatchesPublishedHash: check(hashMismatch),
    inv7_readModelComplete: check(missingRows),
    departmentNotificationSequenceHasNoGaps: check(seqGaps),
  });
});

startOutboxRelay(db, SCHEMA);
listen(app);
