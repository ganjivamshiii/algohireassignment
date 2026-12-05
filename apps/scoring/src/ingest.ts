import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { clock, getQueue, HttpError, PermanentError, PRIORITY, raiseAlert, readSheet, sha256, storage } from '@ph/common';
import { db, INGEST_QUEUE, SCORING_QUEUE } from './db';
import { rejectedImages, sheetConflicts, sheets, uploadBatches, uploadItems } from './schema';

/**
 * OMR scan ingestion from exam-centre hubs.
 *
 * Upload protocol: a hub opens a batch with a manifest {sheetNo: sha256}, PUTs
 * each sheet, then completes. Every step is idempotent and resumable, so a flaky
 * hub link just retries. Sheets are content-addressed by sha256, which makes
 * re-uploads and the same sheet arriving via two batches harmless.
 */

/** Idempotent on (hubId, batchRef). Reusing a ref with a different manifest is a 409, never a silent merge. */
export async function openBatch(hubId: string, batchRef: string, manifest: Record<string, string>) {
  const count = Object.keys(manifest).length;
  if (count === 0) throw new HttpError(400, 'empty manifest');
  await db
    .insert(uploadBatches)
    .values({ id: randomUUID(), hubId, batchRef, sheetCount: count, manifest, status: 'RECEIVING', createdAt: await clock.now() })
    .onConflictDoNothing();
  const [b] = await db.select().from(uploadBatches).where(and(eq(uploadBatches.hubId, hubId), eq(uploadBatches.batchRef, batchRef)));
  if (JSON.stringify(b!.manifest) !== JSON.stringify(manifest)) throw new HttpError(409, 'batch ref reused with a different manifest');
  return batchState(b!.id);
}

/** Returns which sheets are still missing so a hub can resume an interrupted upload. */
export async function batchState(batchId: string) {
  const [b] = await db.select().from(uploadBatches).where(eq(uploadBatches.id, batchId));
  if (!b) throw new HttpError(404, 'no such batch');
  const got = await db.select({ sheetNo: uploadItems.sheetNo }).from(uploadItems).where(eq(uploadItems.batchId, batchId));
  const have = new Set(got.map((g) => g.sheetNo));
  const missing = Object.keys(b.manifest as object).map(Number).filter((n) => !have.has(n)).sort((x, y) => x - y);
  return { batchId: b.id, hubId: b.hubId, batchRef: b.batchRef, status: b.status, expected: b.sheetCount, received: have.size, missing };
}

/**
 * Verifies the bytes against the manifest hash (catches truncated transfers),
 * stores them once under a content-addressed key, and enqueues ingest. Repeat
 * uploads are no-ops thanks to the content key, ON CONFLICT and jobId dedupe.
 */
export async function receiveSheet(batchId: string, sheetNo: number, body: Buffer) {
  const [b] = await db.select().from(uploadBatches).where(eq(uploadBatches.id, batchId));
  if (!b) throw new HttpError(404, 'no such batch');
  const expected = (b.manifest as Record<string, string>)[String(sheetNo)];
  if (!expected) throw new HttpError(400, `sheet ${sheetNo} not in manifest`);
  const sha = sha256(body);
  if (sha !== expected) throw new HttpError(422, 'checksum mismatch: incomplete or damaged transfer, resend');
  const imageKey = `sheets/${sha}.svg`;
  if (!(await storage.exists(imageKey))) await storage.put(imageKey, body, 'image/svg+xml');
  await db.insert(uploadItems).values({ batchId, sheetNo, sha256: sha, receivedAt: await clock.now() }).onConflictDoNothing();
  await getQueue(INGEST_QUEUE).add('ingest', { sha, imageKey }, { jobId: `ingest-${sha}` });
  return { sheetNo, sha256: sha };
}

export async function completeBatch(batchId: string) {
  const s = await batchState(batchId);
  if (s.missing.length === 0 && s.status !== 'COMPLETE') {
    await db.update(uploadBatches).set({ status: 'COMPLETE', completedAt: await clock.now() }).where(eq(uploadBatches.id, batchId));
    return { ...s, status: 'COMPLETE' };
  }
  return s;
}

/**
 * Reads a stored sheet into a `sheets` row. Outcomes:
 *  - same image seen before: return the existing sheet (idempotent);
 *  - corrupt: recorded in rejected_images, alerted, and failed permanently;
 *  - a DIFFERENT image for an already-scanned candidate: recorded as a conflict
 *    and alerted, never scored, because we can't tell which sheet is genuine;
 *  - unreadable responses: stored as NEEDS_REVIEW for a human;
 *  - otherwise READ and queued for scoring.
 */
export async function ingest(sha: string, imageKey: string) {
  const [already] = await db.select({ id: sheets.id }).from(sheets).where(eq(sheets.sha256, sha));
  if (already) return { sheetId: already.id, duplicate: true };
  const [rejected] = await db.select().from(rejectedImages).where(eq(rejectedImages.sha256, sha));
  if (rejected) return { rejected: true };

  const read = readSheet(await storage.get(imageKey));
  if (read.kind === 'corrupt') {
    await db.insert(rejectedImages).values({ sha256: sha, imageKey, reason: read.reason, createdAt: await clock.now() }).onConflictDoNothing();
    await raiseAlert('scan.corrupt_image', `corrupt sheet image ${sha.slice(0, 12)}: ${read.reason}`, { sha, imageKey });
    throw new PermanentError(`corrupt image: ${read.reason}`);
  }

  const [existing] = await db.select().from(sheets).where(eq(sheets.applicationNo, read.applicationNo));
  if (existing) {
    await db.insert(sheetConflicts).values({ applicationNo: read.applicationNo, existingSha: existing.sha256, newSha: sha, createdAt: await clock.now() });
    await raiseAlert('scan.conflicting_sheet', `second, different sheet for ${read.applicationNo}; not scored`, { existing: existing.sha256, sha });
    return { conflict: true };
  }
  const id = randomUUID();
  await db
    .insert(sheets)
    .values({
      id,
      sha256: sha,
      imageKey,
      applicationNo: read.applicationNo,
      shiftId: read.shiftId,
      centreCode: read.centreCode,
      readStatus: read.kind === 'read' ? 'READ' : 'NEEDS_REVIEW',
      responses: read.kind === 'read' ? read.responses : null,
      readBy: read.kind === 'read' ? 'MACHINE' : null,
      createdAt: await clock.now(),
    })
    .onConflictDoNothing({ target: sheets.sha256 });
  if (read.kind === 'read') await enqueueScore(id);
  return { sheetId: id, status: read.kind === 'read' ? 'READ' : 'NEEDS_REVIEW' };
}

/** `suffix` forces a new job when a sheet must be rescored after its earlier job already ran. */
export async function enqueueScore(sheetId: string, suffix = '') {
  await getQueue(SCORING_QUEUE).add('sheet', { sheetId }, { jobId: `score-${sheetId}${suffix}`, priority: PRIORITY.normal });
}

export async function reviewQueue(limit: number) {
  const r = await db.execute(sql`
    select id, application_no, shift_id, centre_code, image_key, created_at
    from scoring.sheets where read_status = 'NEEDS_REVIEW' order by created_at limit ${limit}`);
  const total = (await db.execute(sql`select count(*)::int as n from scoring.sheets where read_status = 'NEEDS_REVIEW'`)).rows[0] as any;
  return { total: total.n, items: r.rows };
}

/** Human transcription for a NEEDS_REVIEW sheet. The status guard makes concurrent reviewers race safely: only one wins. */
export async function submitReview(sheetId: string, responses: string, reviewer: string) {
  if (!/^[ABCD-]{150}$/.test(responses)) throw new HttpError(400, 'responses must be 150 chars of A-D or -');
  const res = await db
    .update(sheets)
    .set({ readStatus: 'READ', responses, readBy: 'HUMAN', reviewedBy: reviewer })
    .where(and(eq(sheets.id, sheetId), eq(sheets.readStatus, 'NEEDS_REVIEW')))
    .returning({ id: sheets.id });
  if (!res[0]) throw new HttpError(409, 'sheet is not awaiting review');
  await enqueueScore(sheetId, '-reviewed');
  return { sheetId, status: 'READ' };
}
