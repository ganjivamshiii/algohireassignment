import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { outboxTables, baseEntity, entity, publicUid } from '@ph/common';

/** Registration service schema: applicants, fee payments and refunds, and the closing snapshot. */
export const schema = pgSchema('registration');
export const { outbox, inbox } = outboxTables(schema);

// Human-facing application numbers (PH0000001...) come from a sequence, not the uuid id.
export const applicationNoSeq = schema.sequence('application_no_seq', { startWith: 1 });

/** One registered candidate; unique application_no. fee_status: UNPAID | PAID | WAIVED. Photos are versioned keys in object storage. */
export const applicants = schema.table(
  'applicants',
  {
    applicationNo: text('application_no').notNull().unique(),
    name: text('name').notNull(),
    dob: date('dob').notNull(),
    phone: text('phone').notNull(),
    email: text('email').notNull(),
    districtPrefs: smallint('district_prefs').array().notNull(),
    pwd: boolean('pwd').notNull().default(false),
    needsScribe: boolean('needs_scribe').notNull().default(false),
    feeWaiver: boolean('fee_waiver').notNull().default(false),
    feeStatus: text('fee_status').notNull().default('UNPAID'),
    photoKey: text('photo_key'),
    photoVersion: integer('photo_version').notNull().default(0),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
    ...entity(),
  },
  (t) => [index('applicants_applied_idx').on(t.appliedAt, t.id)],
);

/** One payment attempt (id doubles as the gateway orderId). Partial unique index: at most one CREATED/PENDING/SUCCESS row per (applicant, purpose). */
export const payments = schema.table(
  'payments',
  {
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    purpose: text('purpose').notNull(),
    amount: integer('amount').notNull(),
    status: text('status').notNull(),
    gatewayTxnId: text('gateway_txn_id'),
    ...entity(),
  },
  (t) => [
    uniqueIndex('payments_one_live_per_purpose')
      .on(t.applicantId, t.purpose)
      .where(sql`status in ('CREATED','PENDING','SUCCESS')`),
    index('payments_status_idx').on(t.status, t.lastModifiedAt),
  ],
);

/** Append-only audit log of every gateway signal received, whether or not it changed state. */
export const paymentSignals = schema.table('payment_signals', {
  paymentId: uuid('payment_id').notNull(),
  source: text('source').notNull(),
  outcome: text('outcome').notNull(),
  applied: boolean('applied').notNull(),
  note: text('note'),
  raw: jsonb('raw'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  ...entity(),
});

/** Refund for a payment; unique payment_id guarantees a payment is refunded at most once. id doubles as the gateway refund key. */
export const refunds = schema.table('refunds', {
  paymentId: uuid('payment_id')
    .notNull()
    .unique()
    .references(() => payments.id),
  amount: integer('amount').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull(),
  gatewayRefundId: text('gateway_refund_id'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...entity(),
});

/** The frozen list of fee-settled applicants written when registration closes; its existence means registration is closed. */
export const snapshots = schema.table('snapshots', {
  key: text('key').notNull(),
  sha256: text('sha256').notNull(),
  count: integer('count').notNull(),
  ...entity(),
});
