import express from 'express';
import { eq, sql } from 'drizzle-orm';
import { createApp, HttpError, listen, redis, requireRole, startOutboxRelay, storage, testOnly } from '@ph/common';
import { db, SCHEMA } from './db';
import { applicantIdOf, batchState, completeBatch, openBatch, receiveSheet, reviewQueue, submitReview } from './ingest';
import { keyItemRows, keyVersion, latestKey, publishFinalKeys } from './keys';
import { decide, decisionsAsKeyChanges, fileObjection, objectionSummary } from './objections';
import { sheetImagePath } from './files';
import { normalisationVersions, objections, processes, sheets } from './schema';
import { completeness, recordAttendance, startProcess } from './scoring';

// Also hosts the scoring outbox relay, so events emitted by rescoring/normalisation leave this service.

const app = createApp({ replay: { db, schema: SCHEMA } });
// Ownership by applicationNo (what the scoring data is keyed on), with admin/system bypass.
const own = (req: express.Request, applicationNo: string) =>
  req.principal?.role === 'admin' || req.principal?.role === 'system' || req.principal?.applicationNo === applicationNo;

app.post('/hub/batches', requireRole('hub', 'admin'), async (req, res) => {
  const { batchRef, manifest } = req.body ?? {};
  const hubId = req.principal?.hubId ?? String(req.body?.hubId ?? 'ADMIN');
  if (!batchRef || typeof manifest !== 'object') throw new HttpError(400, 'batchRef and manifest required');
  res.json(await openBatch(hubId, String(batchRef), manifest));
});

app.get('/hub/batches/:id', requireRole('hub', 'admin'), async (req, res) => {
  res.json(await batchState(String(req.params.id)));
});

// Raw body, not JSON: the sha256 must be computed over exactly the bytes the hub sent.

app.put(
  '/hub/batches/:id/sheets/:no',
  requireRole('hub', 'admin'),
  express.raw({ type: '*/*', limit: '2mb' }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'empty body');
    res.json(await receiveSheet(String(req.params.id), Number(req.params.no), req.body));
  },
);

app.post('/hub/batches/:id/complete', requireRole('hub', 'admin'), async (req, res) => {
  res.json(await completeBatch(String(req.params.id)));
});

app.post('/centres/:code/attendance', requireRole('hub', 'admin'), async (req, res) => {
  const { shiftId, records } = req.body ?? {};
  if (!Array.isArray(records)) throw new HttpError(400, 'records required');
  res.json(await recordAttendance(String(req.params.code), Number(shiftId), records));
});

app.get('/admin/review-queue', requireRole('admin', 'expert'), async (req, res) => {
  res.json(await reviewQueue(Math.min(Number(req.query.limit ?? 50), 500)));
});

app.get('/admin/sheets/:id/image', requireRole('admin', 'expert'), async (req, res) => {
  const [s] = await db.select().from(sheets).where(eq(sheets.id, String(req.params.id)));
  if (!s) throw new HttpError(404, 'not found');
  if (req.query.raw) {
    res.type('image/svg+xml').send(await storage.get(sheetImagePath(s.id)));
    return;
  }
  res.json({ id: s.id, applicantId: await applicantIdOf(s.applicationNo), url: await storage.signedUrl(sheetImagePath(s.id)) });
});

app.post('/admin/review/:id', requireRole('admin', 'expert'), async (req, res) => {
  res.json(await submitReview(String(req.params.id), String(req.body?.responses ?? ''), req.principal!.sub));
});

app.get('/keys/:shiftId', async (req, res) => {
  const k = req.query.version ? await keyVersion(Number(req.params.shiftId), Number(req.query.version)) : await latestKey(Number(req.params.shiftId));
  if (!k) throw new HttpError(404, 'no key');
  res.json({ id: k.id, shiftId: k.shiftId, version: k.version, status: k.status, reason: k.reason, items: await keyItemRows(k.id) });
});

// Defaults to the upheld objection decisions; kicks off rescoring + normalisation.

app.post('/admin/keys/final', requireRole('expert', 'admin'), async (req, res) => {
  const reason = String(req.body?.reason ?? 'final key after objections');
  const changes = req.body?.changes ?? (await decisionsAsKeyChanges());
  const created = await publishFinalKeys(changes, reason);
  const processId = await startProcess('FINAL_KEY', reason, created);
  res.status(202).json({ keys: created.map(({ keyId, ...k }) => ({ id: keyId, ...k })), processId });
});

app.post('/admin/rescore', requireRole('admin'), async (req, res) => {
  const reason = String(req.body?.reason ?? 'verification re-score');
  const keys = [];
  for (const shiftId of [1, 2, 3]) {
    const k = await latestKey(shiftId);
    if (k) keys.push({ shiftId, keyId: k.id });
  }
  res.status(202).json({ processId: await startProcess('RESCORE', reason, keys) });
});

// A reason is mandatory because it is recorded on the published version.

app.post('/admin/normalisation', requireRole('admin'), async (req, res) => {
  const reason = String(req.body?.reason ?? '');
  if (!reason) throw new HttpError(400, 'reason required');
  res.status(202).json({ processId: await startProcess('RENORMALISE', reason, []) });
});

app.post('/_test/faults/normalisation', testOnly, requireRole('admin'), async (req, res) => {
  await redis().set('fault:normalisation:skew_shift', String(Number(req.body?.skewShift ?? 0)));
  res.json({ ok: true });
});

app.get('/admin/processes/:id', requireRole('admin', 'expert'), async (req, res) => {
  const [p] = await db.select().from(processes).where(eq(processes.id, String(req.params.id)));
  if (!p) throw new HttpError(404, 'not found');
  const runs = await db.execute(sql`
    select r.id, r.shift_id as "shiftId", r.key_id as "keyId", r.total, r.status, count(i.*) filter (where i.status = 'DONE')::int as done
    from scoring.rescore_runs r left join scoring.rescore_items i on i.run_id = r.id
    where r.process_id = ${p.id} group by r.id`);
  res.json({ ...p, runs: runs.rows });
});

app.get('/admin/scoring/status', requireRole('admin', 'expert'), async (_req, res) => {
  const counts = await db.execute(sql`
    select read_status as "readStatus", coalesce(flag, '-') as flag, count(*)::int as n from scoring.sheets group by 1, 2`);
  const rejected = await db.execute(sql`select count(*)::int as n from scoring.rejected_images`);
  const versions = await db.select().from(normalisationVersions).orderBy(normalisationVersions.version);
  res.json({
    sheets: counts.rows,
    rejectedImages: (rejected.rows[0] as any).n,
    completeness: await completeness(),
    normalisationVersions: versions.map((v) => ({ id: v.id, version: v.version, reason: v.reason, candidates: v.candidates, computedAt: v.createdAt })),
    objections: await objectionSummary(),
  });
});

app.post('/objections', requireRole('candidate'), async (req, res) => {
  const p = req.principal!;
  const o = await fileObjection(p.applicantId!, p.applicationNo!, Number(req.body?.q), String(req.body?.claimedAnswer ?? ''));
  res.status(201).json(o);
});

// 404 instead of 403 so objection ids can't be probed.
app.get('/objections/:id', async (req, res) => {
  const [o] = await db.select().from(objections).where(eq(objections.id, String(req.params.id)));
  if (!o || !own(req, o.applicationNo)) throw new HttpError(404, 'not found');
  res.json(o);
});

app.post('/admin/objections/decisions', requireRole('expert', 'admin'), async (req, res) => {
  const { shiftId, q, decision, accepted, dropped } = req.body ?? {};
  if (decision !== 'UPHELD' && decision !== 'REJECTED') throw new HttpError(400, 'decision must be UPHELD or REJECTED');
  res.json(await decide(Number(shiftId), Number(q), decision, req.principal!.sub, accepted, Boolean(dropped)));
});

app.get('/candidates/:applicationNo/sheet', async (req, res) => {
  const no = String(req.params.applicationNo);
  if (!own(req, no)) throw new HttpError(403, 'forbidden');
  const [s] = await db.select().from(sheets).where(eq(sheets.applicationNo, no));
  if (!s) throw new HttpError(404, 'no sheet');
  const sc = await db.execute(sql`
    select sc.id, sc.key_id as "keyId", k.version as "keyVersion", k.status as "keyStatus", sc.raw::float8 as raw, sc.correct, sc.wrong, sc.blank,
           sc.dropped_awarded as "droppedAwarded", sc.computed_at as "computedAt"
    from scoring.scores sc join scoring.answer_keys k on k.id = sc.key_id where sc.sheet_id = ${s.id} order by k.version`);
  // Fallback to the caller's own token: own() already proved this sheet is theirs.
  const applicantId = (await applicantIdOf(no)) ?? (req.principal?.role === 'candidate' ? (req.principal.applicantId ?? null) : null);
  res.json({ id: s.id, applicantId, applicationNo: no, shiftId: s.shiftId, readStatus: s.readStatus, readBy: s.readBy, flag: s.flag, responses: s.responses, imageUrl: await storage.signedUrl(sheetImagePath(s.id)), scores: sc.rows });
});

// Audit: nothing lost, nothing scored twice, one sheet per candidate, every mark traceable to image + key.

app.get('/_audit/invariants', requireRole('admin'), async (_req, res) => {
  const q = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows as any[];
  const check = (rows: any[]) => ({ ok: rows.length === 0, count: rows.length, violations: rows.slice(0, 20) });
  const lost = await q(sql`
    select i.sha256 from scoring.upload_items i
    where not exists (select 1 from scoring.sheets s where s.sha256 = i.sha256)
      and not exists (select 1 from scoring.rejected_images r where r.sha256 = i.sha256)
      and i.received_at < now() - interval '2 minutes'`);
  const doubleScored = await q(sql`select sheet_id as "sheetId", key_id as "keyId" from scoring.scores group by 1, 2 having count(*) > 1`);
  const twoSheets = await q(sql`select application_no as "applicationNo" from scoring.sheets group by 1 having count(*) > 1`);
  const absentScored = await q(sql`
    select s.application_no as "applicationNo" from scoring.sheets s join scoring.attendance a on a.application_no = s.application_no
    where a.status = 'ABSENT' and (s.flag is distinct from 'ABSENT')
      and exists (select 1 from scoring.scores sc where sc.sheet_id = s.id)`);
  const untraceable = await q(sql`
    select n.application_no as "applicationNo" from scoring.normalised_scores n
    left join scoring.scores sc on sc.id = n.score_id left join scoring.sheets s on s.id = sc.sheet_id
    where s.id is null or sc.key_id is null limit 20`);
  const refundsOwed = await q(sql`select id from scoring.objections where status = 'UPHELD' and payment_id is null`);
  res.json({
    inv4_noSheetLost: check(lost),
    inv4_noSheetScoredTwiceAgainstSameKey: check(doubleScored),
    inv4_oneSheetPerCandidate: check(twoSheets),
    inv5_everyMarkTraceable: check(untraceable),
    absentSheetsNotScored: check(absentScored),
    upheldObjectionsHavePayment: check(refundsOwed),
  });
});

startOutboxRelay(db, SCHEMA);
listen(app);
