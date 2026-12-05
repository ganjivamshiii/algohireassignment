import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, numeric, pgSchema, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { outboxTables, baseEntity, entity, publicUid } from '@ph/common';

/** Results service schema: candidate identity, imported normalisation versions, revisions, merit lists, the lookup read model and department deliveries. */
export const schema = pgSchema('results');
export const { outbox, inbox } = outboxTables(schema);

/** Candidate identity from the registration snapshot (name/DOB for display and tie-breaks); unique application_no. */
export const candidates = schema.table('candidates', {
  applicationNo: text('application_no').notNull().unique(),
  applicantId: uuid('applicant_id').notNull(),
  name: text('name').notNull(),
  dob: date('dob').notNull(),
  ...entity(),
});

/** A normalisation version announced by scoring (pointer to its snapshot + hash); unique norm_version_id. */
export const normImports = schema.table('norm_imports', {
  normVersionId: uuid('norm_version_id').notNull().unique(),
  version: integer('version').notNull(),
  reason: text('reason').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  sha256: text('sha256').notNull(),
  count: integer('count').notNull(),
  keys: jsonb('keys').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull(),
  ...entity(),
});

/** A recruiting department (business key id) with vacancies and its signed webhook endpoint. */
export const departments = schema.table('departments', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  vacancies: integer('vacancies').notNull(),
  webhookUrl: text('webhook_url').notNull(),
  secret: text('secret').notNull(),
  ...publicUid(),
  ...baseEntity(),
});

/** One published or scheduled result revision; unique revision_no and at most one SCHEDULED revision at a time. */
export const revisions = schema.table(
  'revisions',
  {
    revisionNo: integer('revision_no').notNull().unique(),
    normVersionId: uuid('norm_version_id').notNull(),
    reason: text('reason').notNull(),
    publishAt: timestamp('publish_at', { withTimezone: true }).notNull(),
    status: text('status').notNull(),
    meritHash: text('merit_hash').notNull(),
    candidates: integer('candidates').notNull(),
    changed: integer('changed'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [uniqueIndex('one_scheduled_revision').on(t.status).where(sql`status = 'SCHEDULED'`)],
);

/** A candidate's rank and selection within a revision; unique (revision, application_no). */
export const merit = schema.table(
  'merit',
  {
    revisionId: uuid('revision_id').notNull(),
    applicationNo: text('application_no').notNull(),
    rank: integer('rank').notNull(),
    raw: numeric('raw', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    normalised: numeric('normalised', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    wrong: smallint('wrong').notNull(),
    departmentId: text('department_id'),
    ...entity(),
  },
  (t) => [unique('merit_natural_key').on(t.revisionId, t.applicationNo), index('merit_rank_idx').on(t.revisionId, t.rank)],
);

/** Precomputed candidate-facing result document per revision, hidden until visible_from; unique (application_no, revision_no). */
export const resultLookup = schema.table(
  'result_lookup',
  {
    applicationNo: text('application_no').notNull(),
    revisionNo: integer('revision_no').notNull(),
    visibleFrom: timestamp('visible_from', { withTimezone: true }).notNull(),
    dob: date('dob').notNull(),
    payload: jsonb('payload').notNull(),
    ...entity(),
  },
  (t) => [unique('result_lookup_natural_key').on(t.applicationNo, t.revisionNo)],
);

/** Outbound webhook delivery to a department; unique (department, seq) gives each department a gap-free ordered stream. */
export const deliveries = schema.table(
  'department_deliveries',
  {
    departmentId: text('department_id').notNull(),
    seq: integer('seq').notNull(),
    revisionNo: integer('revision_no').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [unique('delivery_dept_seq').on(t.departmentId, t.seq), index('delivery_due_idx').on(t.status, t.nextAttemptAt)],
);
