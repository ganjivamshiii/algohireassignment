import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, numeric, pgSchema, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { outboxTables, entity, keyedEntity } from '@ph/common';

export const schema = pgSchema('results');
export const { outbox, inbox } = outboxTables(schema);

// Local copy of the registration applicant: id is the registration applicant uuid, so one person has one identity.
export const candidates = schema.table('candidates', keyedEntity({
  id: uuid('id').primaryKey(),
  applicationNo: text('application_no').notNull().unique(),
  name: text('name').notNull(),
  dob: date('dob').notNull(),
}));

export const normImports = schema.table('norm_imports', entity({
  normVersionId: uuid('norm_version_id').notNull().unique(),
  version: integer('version').notNull(),
  reason: text('reason').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  sha256: text('sha256').notNull(),
  count: integer('count').notNull(),
  keys: jsonb('keys').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull(),
}));

export const departments = schema.table('departments', keyedEntity({
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  vacancies: integer('vacancies').notNull(),
  webhookUrl: text('webhook_url').notNull(),
  secret: text('secret').notNull(),
}));

// Unique revision_no plus at most one SCHEDULED revision stops concurrent schedules from forking history.
export const revisions = schema.table(
  'revisions',
  entity({
    revisionNo: integer('revision_no').notNull().unique(),
    normVersionId: uuid('norm_version_id').notNull(),
    reason: text('reason').notNull(),
    publishAt: timestamp('publish_at', { withTimezone: true }).notNull(),
    status: text('status').notNull(),
    meritHash: text('merit_hash').notNull(),
    candidates: integer('candidates').notNull(),
    changed: integer('changed'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  }),
  (t) => [uniqueIndex('one_scheduled_revision').on(t.status).where(sql`status = 'SCHEDULED'`)],
);

export const merit = schema.table(
  'merit',
  entity({
    revisionId: uuid('revision_id').notNull(),
    applicationNo: text('application_no').notNull(),
    rank: integer('rank').notNull(),
    raw: numeric('raw', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    normalised: numeric('normalised', { precision: 7, scale: 2, mode: 'number' }).notNull(),
    wrong: smallint('wrong').notNull(),
    departmentId: text('department_id'),
  }),
  (t) => [unique('merit_natural_key').on(t.revisionId, t.applicationNo), index('merit_rank_idx').on(t.revisionId, t.rank)],
);

// Hidden until visible_from, so precomputed results can't leak early.
export const resultLookup = schema.table(
  'result_lookup',
  entity({
    applicationNo: text('application_no').notNull(),
    revisionNo: integer('revision_no').notNull(),
    visibleFrom: timestamp('visible_from', { withTimezone: true }).notNull(),
    dob: date('dob').notNull(),
    payload: jsonb('payload').notNull(),
  }),
  (t) => [unique('result_lookup_natural_key').on(t.applicationNo, t.revisionNo)],
);

// Unique (department, seq) gives each department a gap-free ordered stream.
export const deliveries = schema.table(
  'department_deliveries',
  entity({
    departmentId: text('department_id').notNull(),
    seq: integer('seq').notNull(),
    revisionNo: integer('revision_no').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  }),
  (t) => [unique('delivery_dept_seq').on(t.departmentId, t.seq), index('delivery_due_idx').on(t.status, t.nextAttemptAt)],
);
