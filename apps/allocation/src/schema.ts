import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { outboxTables, baseEntity, entity, publicUid } from '@ph/common';

/** Allocation service schema: local copy of candidates, exam venues/seats, seat assignments and admit cards. */
export const schema = pgSchema('allocation');
export const { outbox, inbox } = outboxTables(schema);

/** One row per applicant imported from the registration snapshot (local read model); unique on applicant_id. */
export const candidates = schema.table('candidates', {
  applicantId: uuid('applicant_id').notNull().unique(),
  snapshotId: uuid('snapshot_id').notNull(),
  applicationNo: text('application_no').notNull(),
  name: text('name').notNull(),
  dob: date('dob').notNull(),
  districtPrefs: smallint('district_prefs').array().notNull(),
  pwd: boolean('pwd').notNull(),
  needsScribe: boolean('needs_scribe').notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
  photoKey: text('photo_key'),
  photoVersion: integer('photo_version').notNull(),
  ...entity(),
});

/** Marker that a registration snapshot was fully imported; unique snapshot_id makes the import idempotent. */
export const snapshotsImported = schema.table('snapshots_imported', {
  snapshotId: uuid('snapshot_id').notNull().unique(),
  sha256: text('sha256').notNull(),
  count: integer('count').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull(),
  ...entity(),
});

/** Exam shift (business-keyed by small int id). */
export const shifts = schema.table('shifts', {
  id: smallint('id').primaryKey(),
  label: text('label').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  ...publicUid(),
  ...baseEntity(),
});

/** Exam centre in a district; unique code. Only ACTIVE centres contribute seats and keep their admit cards valid. */
export const centres = schema.table('centres', {
  code: text('code').notNull().unique(),
  districtId: smallint('district_id').notNull(),
  name: text('name').notNull(),
  address: text('address').notNull(),
  status: text('status').notNull().default('ACTIVE'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  ...entity(),
});

/** One physical seat for one shift at a centre; unique (centre, shift, seat_no). */
export const seats = schema.table(
  'seats',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    centreId: uuid('centre_id')
      .notNull()
      .references(() => centres.id),
    shiftId: smallint('shift_id')
      .notNull()
      .references(() => shifts.id),
    seatNo: integer('seat_no').notNull(),
    groundFloor: boolean('ground_floor').notNull(),
    ...publicUid(),
    ...baseEntity(),
  },
  (t) => [unique('seats_centre_shift_no').on(t.centreId, t.shiftId, t.seatNo)],
);

/** Latest known photo per applicant, buffered so photo events arriving before the snapshot import aren't lost. */
export const photoUpdates = schema.table('photo_updates', {
  applicantId: uuid('applicant_id').notNull().unique(),
  photoKey: text('photo_key').notNull(),
  photoVersion: integer('photo_version').notNull(),
  ...entity(),
});

/** One COMMIT or VERIFY run over a snapshot; partial unique index allows only one non-FAILED COMMIT per snapshot. */
export const allocationRuns = schema.table(
  'allocation_runs',
  {
    kind: text('kind').notNull(),
    snapshotId: uuid('snapshot_id').notNull(),
    inputHash: text('input_hash'),
    resultHash: text('result_hash'),
    status: text('status').notNull(),
    assigned: integer('assigned'),
    unallocated: integer('unallocated'),
    outsidePreference: integer('outside_preference'),
    detail: jsonb('detail'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [uniqueIndex('one_commit_per_snapshot').on(t.snapshotId).where(sql`kind = 'COMMIT' and status <> 'FAILED'`)],
);

/** Candidate -> seat binding; partial unique indexes enforce one ACTIVE seat per applicant and one ACTIVE applicant per seat. */
export const seatAssignments = schema.table(
  'seat_assignments',
  {
    applicantId: uuid('applicant_id').notNull(),
    seatId: bigint('seat_id', { mode: 'number' })
      .notNull()
      .references(() => seats.id),
    centreId: uuid('centre_id').notNull(),
    shiftId: smallint('shift_id').notNull(),
    runId: uuid('run_id').notNull(),
    preferenceRank: smallint('preference_rank').notNull(),
    status: text('status').notNull(),
    ...entity(),
  },
  (t) => [
    uniqueIndex('assign_one_seat_per_applicant').on(t.applicantId).where(sql`status = 'ACTIVE'`),
    uniqueIndex('assign_one_applicant_per_seat').on(t.seatId).where(sql`status = 'ACTIVE'`),
    index('assign_centre_idx').on(t.centreId, t.status),
  ],
);

/** Candidates a run could not seat, with the reason, so every candidate is either seated or reported. */
export const unallocated = schema.table('unallocated', {
  runId: uuid('run_id').notNull(),
  applicantId: uuid('applicant_id').notNull(),
  reason: text('reason').notNull(),
  ...entity(),
});

/** One bulk admit-card generation run; DONE once no card in it remains QUEUED. */
export const cardRuns = schema.table('card_runs', {
  status: text('status').notNull(),
  total: integer('total').notNull(),
  chunks: integer('chunks').notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ...entity(),
});

/** One versioned admit card; unique (applicant, version) and at most one non-REVOKED card per applicant. qr_token is the public verify key. */
export const admitCards = schema.table(
  'admit_cards',
  {
    applicantId: uuid('applicant_id').notNull(),
    assignmentId: uuid('assignment_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').notNull(),
    runId: uuid('run_id'),
    chunkNo: integer('chunk_no'),
    photoVersion: integer('photo_version'),
    pdfKey: text('pdf_key'),
    qrToken: text('qr_token').notNull().unique(),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReason: text('revoke_reason'),
    ...entity(),
  },
  (t) => [
    unique('card_applicant_version').on(t.applicantId, t.version),
    uniqueIndex('card_one_live_per_applicant').on(t.applicantId).where(sql`status <> 'REVOKED'`),
    index('card_run_chunk_idx').on(t.runId, t.chunkNo, t.status),
    index('card_status_idx').on(t.status, t.createdAt),
  ],
);
