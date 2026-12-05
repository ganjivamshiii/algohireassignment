import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import {
  clock,
  EVENT_TYPES,
  logger,
  PermanentError,
  storage,
  type ApplicantPhotoUpdatedV1,
  type EventHandler,
  type RegistrationClosedV1,
} from '@ph/common';
import { enqueueUrgentCard, reissueCard } from './cards';

/**
 * Allocation's inbound events: import the frozen registration snapshot into a
 * local candidates table, and react to photo changes by re-issuing admit cards.
 */

// Card ids re-issued inside a handler tx; flushed to the card queue only after commit (see worker).
const afterCommit: string[] = [];

export const handlers: Record<string, EventHandler> = {
  [EVENT_TYPES.RegistrationClosed]: {
    version: 1,
    async handle(event, tx) {
      // Import is idempotent (ON CONFLICT DO NOTHING everywhere), so a retry after a partial failure is safe.
      const p = event.payload as RegistrationClosedV1;
      const body = await storage.get(p.snapshotKey);
      const sha = createHash('sha256').update(body).digest('hex');
      // Tampered/corrupt snapshot will never fix itself: skip retries, dead-letter and alert.
      if (sha !== p.sha256) throw new PermanentError(`snapshot ${p.snapshotId} hash mismatch`);
      const rows = gunzipSync(body)
        .toString('utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const BATCH = 10_000;
      for (let i = 0; i < rows.length; i += BATCH) {
        const part = rows.slice(i, i + BATCH);
        const col = <T>(f: (r: any) => T) => sql.param(part.map(f));
        await tx.execute(sql`
          insert into allocation.candidates
            (applicant_id, snapshot_id, application_no, name, dob, district_prefs, pwd, needs_scribe, applied_at, photo_key, photo_version)
          select id, ${p.snapshotId}, no, name, dob, array[p1, p2, p3], pwd, scribe, applied, photo, pv
          from unnest(${col((r) => r.id)}::uuid[], ${col((r) => r.applicationNo)}::text[], ${col((r) => r.name)}::text[],
                      ${col((r) => r.dob)}::date[], ${col((r) => r.districtPrefs[0])}::smallint[], ${col((r) => r.districtPrefs[1])}::smallint[],
                      ${col((r) => r.districtPrefs[2])}::smallint[], ${col((r) => r.pwd)}::bool[], ${col((r) => r.needsScribe)}::bool[],
                      ${col((r) => r.appliedAt)}::timestamptz[], ${col((r) => r.photoKey)}::text[], ${col((r) => r.photoVersion)}::int[])
            as t(id, no, name, dob, p1, p2, p3, pwd, scribe, applied, photo, pv)
          on conflict (applicant_id) do nothing`);
      }
      // Photo events can arrive before the snapshot; apply any newer photo we buffered in photo_updates.
      await tx.execute(sql`
        update allocation.candidates c set photo_key = u.photo_key, photo_version = u.photo_version
        from allocation.photo_updates u where u.applicant_id = c.applicant_id and u.photo_version > c.photo_version`);
      await tx.execute(sql`
        insert into allocation.snapshots_imported (snapshot_id, sha256, count, imported_at)
        values (${p.snapshotId}, ${p.sha256}, ${rows.length}, ${await clock.now()}) on conflict do nothing`);
      logger.info({ snapshotId: p.snapshotId, count: rows.length }, 'registration snapshot imported');
    },
  },

  [EVENT_TYPES.ApplicantPhotoUpdated]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as ApplicantPhotoUpdatedV1;
      // Version-guarded upserts: out-of-order photo events can never roll a photo back.
      await tx.execute(sql`
        insert into allocation.photo_updates (applicant_id, photo_key, photo_version) values (${p.applicantId}, ${p.photoKey}, ${p.photoVersion})
        on conflict (applicant_id) do update set photo_key = excluded.photo_key, photo_version = excluded.photo_version
        where allocation.photo_updates.photo_version < excluded.photo_version`);
      const res = await tx.execute(sql`
        update allocation.candidates set photo_key = ${p.photoKey}, photo_version = ${p.photoVersion}
        where applicant_id = ${p.applicantId} and photo_version < ${p.photoVersion} returning applicant_id`);
      // Not yet imported or already newer: nothing to re-issue.
      if (res.rows.length === 0) return;
      const cardId = await reissueCard(tx, p.applicantId, `photo updated to version ${p.photoVersion}`);
      if (cardId) afterCommit.push(cardId);
    },
  },
};

/** Called on job completion; enqueues re-issued cards at urgent priority. */
export async function flushAfterCommit() {
  while (afterCommit.length) await enqueueUrgentCard(afterCommit.shift()!);
}
