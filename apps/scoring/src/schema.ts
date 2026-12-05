import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { outboxTables, entity, keyedEntity } from '@ph/common';

// Unique constraints below are the real idempotency/dedupe guarantees; app code leans on them.

export const schema = pgSchema('scoring');
export const { outbox, inbox } = outboxTables(schema);

// Unique (shift, version), and at most one FINAL per shift.

export const answerKeys = schema.table(
  'answer_keys',
  entity({
    shiftId: smallint('shift_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').notNull(),
    reason: text('reason').notNull(),
  }),
  (t) => [
    unique('key_shift_version').on(t.shiftId, t.version),
    uniqueIndex('one_final_key_per_shift').on(t.shiftId).where(sql`status = 'FINAL'`),
  ],
);

export const answerKeyItems = schema.table(
  'answer_key_items',
  entity({
    keyId: uuid('key_id')
      .notNull()
      .references(() => answerKeys.id),
    q: smallint('q').notNull(),
    accepted: text('accepted').array().notNull(),
    dropped: boolean('dropped').notNull().default(false),
  }),
  (t) => [unique('answer_key_items_natural_key').on(t.keyId, t.q)],
);

// Unique (hub, batch_ref) makes opening a batch idempotent.

export const uploadBatches = schema.table(
  'upload_batches',
  entity({
    hubId: text('hub_id').notNull(),
    batchRef: text('batch_ref').notNull(),
    sheetCount: integer('sheet_count').notNull(),
    manifest: jsonb('manifest').notNull(),
    status: text('status').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  }),
  (t) => [unique('batch_hub_ref').on(t.hubId, t.batchRef)],
);

// Unique (batch, sheet_no); drives missing-sheet computation and the lost-upload audit.

export const uploadItems = schema.table(
  'upload_items',
  entity({
    batchId: uuid('batch_id').notNull(),
    sheetNo: integer('sheet_no').notNull(),
    sha256: text('sha256').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  }),
  (t) => [unique('upload_items_natural_key').on(t.batchId, t.sheetNo), index('upload_items_sha').on(t.sha256)],
);

// Keyed by content hash so re-uploads are rejected without re-reading.

export const rejectedImages = schema.table('rejected_images', entity({
  sha256: text('sha256').notNull().unique(),
  imageKey: text('image_key').notNull(),
  reason: text('reason').notNull(),
}));

// Local copy of the registration applicant (id = applicant uuid), so responses can carry the applicant id.
export const candidates = schema.table('candidates', keyedEntity({
  id: uuid('id').primaryKey(),
  applicationNo: text('application_no').notNull().unique(),
}));

// Unique sha256 (content) and unique application_no (one sheet per candidate).

export const sheets = schema.table(
  'sheets',
  entity({
    sha256: text('sha256').notNull().unique(),
    imageKey: text('image_key').notNull(),
    applicationNo: text('application_no').notNull().unique(),
    shiftId: smallint('shift_id').notNull(),
    centreCode: text('centre_code').notNull(),
    readStatus: text('read_status').notNull(),
    responses: text('responses'),
    readBy: text('read_by'),
    reviewedBy: text('reviewed_by'),
    flag: text('flag'),
  }),
  (t) => [index('sheets_shift_idx').on(t.shiftId, t.readStatus)],
);

// Held for manual investigation; never scored.

export const sheetConflicts = schema.table('sheet_conflicts', entity({
  applicationNo: text('application_no').notNull(),
  existingSha: text('existing_sha').notNull(),
  newSha: text('new_sha').notNull(),
}));

// Last-writer-wins on recorded_at, so replayed uploads can't overwrite a newer correction.

export const attendance = schema.table('attendance', entity({
  applicationNo: text('application_no').notNull().unique(),
  centreCode: text('centre_code').notNull(),
  shiftId: smallint('shift_id').notNull(),
  status: text('status').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
}));

// Unique (sheet, key): a sheet is never scored twice against the same key.

export const scores = schema.table(
  'scores',
  entity({
    sheetId: uuid('sheet_id')
      .notNull()
      .references(() => sheets.id),
    applicationNo: text('application_no').notNull(),
    shiftId: smallint('shift_id').notNull(),
    keyId: uuid('key_id')
      .notNull()
      .references(() => answerKeys.id),
    raw: numeric('raw', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    correct: smallint('correct').notNull(),
    wrong: smallint('wrong').notNull(),
    blank: smallint('blank').notNull(),
    droppedAwarded: smallint('dropped_awarded').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
  }),
  (t) => [unique('score_sheet_key').on(t.sheetId, t.keyId), index('scores_key_idx').on(t.keyId)],
);

export const rescoreRuns = schema.table('rescore_runs', entity({
  processId: uuid('process_id'),
  shiftId: smallint('shift_id').notNull(),
  keyId: uuid('key_id').notNull(),
  total: integer('total').notNull(),
  status: text('status').notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}));

// Durable work item so a crash mid-rescore resumes instead of restarting; unique (run, sheet).

export const rescoreItems = schema.table(
  'rescore_items',
  entity({
    runId: uuid('run_id').notNull(),
    sheetId: uuid('sheet_id').notNull(),
    chunkNo: integer('chunk_no').notNull(),
    status: text('status').notNull(),
  }),
  (t) => [unique('rescore_items_natural_key').on(t.runId, t.sheetId), index('rescore_chunk_idx').on(t.runId, t.chunkNo, t.status)],
);

// States: RESCORING, NORMALISING, BLOCKED (scoring incomplete), DONE.

export const processes = schema.table('processes', entity({
  kind: text('kind').notNull(),
  state: text('state').notNull(),
  reason: text('reason').notNull(),
  detail: jsonb('detail'),
  normVersionId: uuid('norm_version_id'),
}));

// Immutable published result set; sha256 pins the exact NDJSON that was published.

export const normalisationVersions = schema.table('normalisation_versions', entity({
  version: integer('version').notNull().unique(),
  keys: jsonb('keys').notNull(),
  stats: jsonb('stats').notNull(),
  reason: text('reason').notNull(),
  candidates: integer('candidates').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  sha256: text('sha256').notNull(),
}));

// Unique (version, application_no); linked to the score it came from for traceability.

export const normalisedScores = schema.table(
  'normalised_scores',
  entity({
    normVersionId: uuid('norm_version_id').notNull(),
    applicationNo: text('application_no').notNull(),
    scoreId: uuid('score_id').notNull(),
    raw: numeric('raw', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    normalised: numeric('normalised', { precision: 7, scale: 2, mode: 'number' }).notNull(),
  }),
  (t) => [unique('normalised_scores_natural_key').on(t.normVersionId, t.applicationNo)],
);

// Unique (application_no, shift, q): one challenge per question per candidate.

export const objections = schema.table(
  'objections',
  entity({
    applicantId: uuid('applicant_id').notNull(),
    applicationNo: text('application_no').notNull(),
    shiftId: smallint('shift_id').notNull(),
    q: smallint('q').notNull(),
    claimedAnswer: text('claimed_answer').notNull(),
    status: text('status').notNull(),
    paymentId: uuid('payment_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  }),
  (t) => [unique('one_objection_per_question').on(t.applicationNo, t.shiftId, t.q), index('objections_q_idx').on(t.shiftId, t.q, t.status)],
);

// One decision per (shift, q), applied to every objection on that question.

export const objectionDecisions = schema.table(
  'objection_decisions',
  entity({
    shiftId: smallint('shift_id').notNull(),
    q: smallint('q').notNull(),
    decision: text('decision').notNull(),
    accepted: text('accepted').array(),
    dropped: boolean('dropped').notNull().default(false),
    decidedBy: text('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
  }),
  (t) => [unique('objection_decisions_natural_key').on(t.shiftId, t.q)],
);
