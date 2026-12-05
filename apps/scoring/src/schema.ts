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
import { outboxTables, baseEntity, entity, publicUid } from '@ph/common';

/** Scoring service schema: answer keys, scan uploads, sheets, attendance, scores, rescoring/normalisation processes and objections. */
export const schema = pgSchema('scoring');
export const { outbox, inbox } = outboxTables(schema);

/** One immutable answer-key version for a shift; unique (shift, version) and at most one FINAL per shift. */
export const answerKeys = schema.table(
  'answer_keys',
  {
    shiftId: smallint('shift_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').notNull(),
    reason: text('reason').notNull(),
    ...entity(),
  },
  (t) => [
    unique('key_shift_version').on(t.shiftId, t.version),
    uniqueIndex('one_final_key_per_shift').on(t.shiftId).where(sql`status = 'FINAL'`),
  ],
);

/** One question of a key version; unique (key, q). */
export const answerKeyItems = schema.table(
  'answer_key_items',
  {
    keyId: uuid('key_id')
      .notNull()
      .references(() => answerKeys.id),
    q: smallint('q').notNull(),
    accepted: text('accepted').array().notNull(),
    dropped: boolean('dropped').notNull().default(false),
    ...entity(),
  },
  (t) => [unique('answer_key_items_natural_key').on(t.keyId, t.q)],
);

/** A hub's upload batch with its {sheetNo: sha256} manifest; unique (hub, batch_ref) makes opening idempotent. */
export const uploadBatches = schema.table(
  'upload_batches',
  {
    hubId: text('hub_id').notNull(),
    batchRef: text('batch_ref').notNull(),
    sheetCount: integer('sheet_count').notNull(),
    manifest: jsonb('manifest').notNull(),
    status: text('status').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [unique('batch_hub_ref').on(t.hubId, t.batchRef)],
);

/** Receipt of one sheet in a batch; unique (batch, sheet_no). Used to compute missing sheets and audit for lost uploads. */
export const uploadItems = schema.table(
  'upload_items',
  {
    batchId: uuid('batch_id').notNull(),
    sheetNo: integer('sheet_no').notNull(),
    sha256: text('sha256').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    ...entity(),
  },
  (t) => [unique('upload_items_natural_key').on(t.batchId, t.sheetNo), index('upload_items_sha').on(t.sha256)],
);

/** Images that failed integrity checks, keyed by content hash so re-uploads are rejected without re-reading. */
export const rejectedImages = schema.table('rejected_images', {
  sha256: text('sha256').notNull().unique(),
  imageKey: text('image_key').notNull(),
  reason: text('reason').notNull(),
  ...entity(),
});

/** One accepted answer sheet; unique sha256 (content) and unique application_no (one sheet per candidate). */
export const sheets = schema.table(
  'sheets',
  {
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
    ...entity(),
  },
  (t) => [index('sheets_shift_idx').on(t.shiftId, t.readStatus)],
);

/** A second, different image for a candidate who already has a sheet; held for manual investigation. */
export const sheetConflicts = schema.table('sheet_conflicts', {
  applicationNo: text('application_no').notNull(),
  existingSha: text('existing_sha').notNull(),
  newSha: text('new_sha').notNull(),
  ...entity(),
});

/** Latest PRESENT/ABSENT per candidate (unique application_no), last-writer-wins on recorded_at. */
export const attendance = schema.table('attendance', {
  applicationNo: text('application_no').notNull().unique(),
  centreCode: text('centre_code').notNull(),
  shiftId: smallint('shift_id').notNull(),
  status: text('status').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  ...entity(),
});

/** Score of a sheet against one key version; unique (sheet, key) so a sheet is never scored twice against the same key. */
export const scores = schema.table(
  'scores',
  {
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
    ...entity(),
  },
  (t) => [unique('score_sheet_key').on(t.sheetId, t.keyId), index('scores_key_idx').on(t.keyId)],
);

/** Rescoring of one shift against a new key, as part of a process. */
export const rescoreRuns = schema.table('rescore_runs', {
  processId: uuid('process_id'),
  shiftId: smallint('shift_id').notNull(),
  keyId: uuid('key_id').notNull(),
  total: integer('total').notNull(),
  status: text('status').notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ...entity(),
});

/** Durable per-sheet work item of a rescore run, grouped into chunks; unique (run, sheet). */
export const rescoreItems = schema.table(
  'rescore_items',
  {
    runId: uuid('run_id').notNull(),
    sheetId: uuid('sheet_id').notNull(),
    chunkNo: integer('chunk_no').notNull(),
    status: text('status').notNull(),
    ...entity(),
  },
  (t) => [unique('rescore_items_natural_key').on(t.runId, t.sheetId), index('rescore_chunk_idx').on(t.runId, t.chunkNo, t.status)],
);

/** A RESCORE / FINAL_KEY / RENORMALISE process and its state machine (RESCORING, NORMALISING, BLOCKED, DONE). */
export const processes = schema.table('processes', {
  kind: text('kind').notNull(),
  state: text('state').notNull(),
  reason: text('reason').notNull(),
  detail: jsonb('detail'),
  normVersionId: uuid('norm_version_id'),
  ...entity(),
});

/** An immutable published result set: unique version number, keys used, stats and the snapshot object's hash. */
export const normalisationVersions = schema.table('normalisation_versions', {
  version: integer('version').notNull().unique(),
  keys: jsonb('keys').notNull(),
  stats: jsonb('stats').notNull(),
  reason: text('reason').notNull(),
  candidates: integer('candidates').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  sha256: text('sha256').notNull(),
  ...entity(),
});

/** One candidate's normalised score within a version; unique (version, application_no), linked to the score it came from. */
export const normalisedScores = schema.table(
  'normalised_scores',
  {
    normVersionId: uuid('norm_version_id').notNull(),
    applicationNo: text('application_no').notNull(),
    scoreId: uuid('score_id').notNull(),
    raw: numeric('raw', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    normalised: numeric('normalised', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    ...entity(),
  },
  (t) => [unique('normalised_scores_natural_key').on(t.normVersionId, t.applicationNo)],
);

/** A candidate's challenge to one key question; unique (application_no, shift, q). */
export const objections = schema.table(
  'objections',
  {
    applicantId: uuid('applicant_id').notNull(),
    applicationNo: text('application_no').notNull(),
    shiftId: smallint('shift_id').notNull(),
    q: smallint('q').notNull(),
    claimedAnswer: text('claimed_answer').notNull(),
    status: text('status').notNull(),
    paymentId: uuid('payment_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [unique('one_objection_per_question').on(t.applicationNo, t.shiftId, t.q), index('objections_q_idx').on(t.shiftId, t.q, t.status)],
);

/** The single expert decision for a (shift, q), applied to all objections on that question. */
export const objectionDecisions = schema.table(
  'objection_decisions',
  {
    shiftId: smallint('shift_id').notNull(),
    q: smallint('q').notNull(),
    decision: text('decision').notNull(),
    accepted: text('accepted').array(),
    dropped: boolean('dropped').notNull().default(false),
    decidedBy: text('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
    ...entity(),
  },
  (t) => [unique('objection_decisions_natural_key').on(t.shiftId, t.q)],
);
