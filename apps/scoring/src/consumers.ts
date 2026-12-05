import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { EVENT_TYPES, PermanentError, storage, type EventHandler, type FeePaidV1, type RegistrationClosedV1 } from '@ph/common';
import { markPaid } from './objections';

// Only objection fee payments matter here; other fee types are ignored.

export const handlers: Record<string, EventHandler> = {
  [EVENT_TYPES.FeePaid]: {
    // Deliberately still on v1 while registration may publish v2 (scenario 17): the registered
    // downcaster hands this handler the v1 shape, so producer and consumer upgrade independently.
    version: 1,
    async handle(event, tx) {
      const p = event.payload as FeePaidV1;
      if (!p.purpose?.startsWith('OBJECTION:')) return;
      await markPaid(tx, p.purpose.slice('OBJECTION:'.length), p.paymentId);
    },
  },
  // Keeps only the applicant uuid (as id) and applicationNo, no PII; idempotent via ON CONFLICT.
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
          insert into scoring.candidates (id, application_no)
          select * from unnest(${sql.param(part.map((r) => r.id))}::uuid[], ${sql.param(part.map((r) => r.applicationNo))}::text[])
          on conflict do nothing`);
      }
    },
  },
};
