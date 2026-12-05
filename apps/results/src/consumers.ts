import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { clock, EVENT_TYPES, PermanentError, storage, type EventHandler, type NormalisationCompletedV1, type RegistrationClosedV1 } from '@ph/common';

// Both handlers are idempotent (ON CONFLICT DO NOTHING); publication is a deliberate admin action, not event-driven.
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
          insert into results.candidates (id, application_no, name, dob)
          select * from unnest(${sql.param(part.map((r) => r.id))}::uuid[], ${sql.param(part.map((r) => r.applicationNo))}::text[],
            ${sql.param(part.map((r) => r.name))}::text[], ${sql.param(part.map((r) => r.dob))}::date[])
          on conflict do nothing`);
      }
    },
  },
  [EVENT_TYPES.NormalisationCompleted]: {
    version: 1,
    async handle(event, tx) {
      const p = event.payload as NormalisationCompletedV1;
      await tx.execute(sql`
        insert into results.norm_imports (norm_version_id, version, reason, snapshot_key, sha256, count, keys, imported_at)
        values (${p.normVersionId}, ${p.version}, ${p.reason}, ${p.snapshotKey}, ${p.sha256}, ${p.count}, ${JSON.stringify(p.keys)}::jsonb, ${await clock.now()})
        on conflict do nothing`);
    },
  },
};
