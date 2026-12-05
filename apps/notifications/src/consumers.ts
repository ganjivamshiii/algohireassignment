import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { EVENT_TYPES, PermanentError, storage, type AdmitCardIssuedV1, type EventHandler, type RegistrationClosedV1, type ResultPublishedV1 } from '@ph/common';
import { createNotifications } from './notify';

/**
 * Notifications' inbound events: import phone contacts from the registration
 * snapshot, and turn ResultPublished / admit-card re-issues into queued messages.
 * Rows are only created here; sending happens asynchronously via dispatch().
 */
export const handlers: Record<string, EventHandler> = {
  [EVENT_TYPES.RegistrationClosed]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as RegistrationClosedV1;
      const body = await storage.get(p.snapshotKey);
      if (createHash('sha256').update(body).digest('hex') !== p.sha256) throw new PermanentError('snapshot hash mismatch');
      const rows = gunzipSync(body).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      for (let i = 0; i < rows.length; i += 10_000) {
        const part = rows.slice(i, i + 10_000);
        await tx.execute(sql`
          insert into notifications.contacts (application_no, applicant_id, phone)
          select * from unnest(${sql.param(part.map((r) => r.applicationNo))}::text[], ${sql.param(part.map((r) => r.id))}::uuid[], ${sql.param(part.map((r) => r.phone ?? ''))}::text[])
          on conflict (application_no) do update set phone = excluded.phone where excluded.phone <> ''`);
      }
    },
  },
  [EVENT_TYPES.ResultPublished]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as ResultPublishedV1;
      const audience = JSON.parse((await storage.get(p.audienceKey)).toString()) as string[];
      const kind = p.correction ? 'RESULT_REVISED' : 'RESULT';
      const text = p.correction
        ? () => `ParikshaHub: your result was revised (revision ${p.revisionNo}): ${p.reason}. Check the results site.`
        : () => `ParikshaHub: results are out. Check your marks and rank on the results site (revision ${p.revisionNo}).`;
      await createNotifications(tx, audience, kind, String(p.revisionNo), 'SMS', text);
    },
  },
  [EVENT_TYPES.AdmitCardIssued]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as AdmitCardIssuedV1;
      // First issue is announced with the bulk run; only re-issues warrant a personal SMS.
      if (p.reason === 'initial') return;
      const c = (await tx.execute(sql`select application_no from notifications.contacts where applicant_id = ${p.applicantId}`)).rows[0] as any;
      if (!c) return;
      await createNotifications(tx, [c.application_no], 'ADMIT_CARD', `v${p.version}`, 'SMS', () => `ParikshaHub: your admit card was reissued (version ${p.version}, ${p.reason}). Download the new one; the old card is no longer valid.`);
    },
  },
};
