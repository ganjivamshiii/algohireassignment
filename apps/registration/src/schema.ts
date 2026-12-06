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
import { outboxTables, entity } from '@ph/common';

export const schema = pgSchema('registration');
export const { outbox, inbox } = outboxTables(schema);

// Human-facing application numbers (PH0000001...) come from a sequence, not the uuid id.
export const applicationNoSeq = schema.sequence('application_no_seq', { startWith: 1 });

// fee_status: UNPAID | PAID | WAIVED. Photos are versioned keys, never overwritten.
export const applicants = schema.table(
  'applicants',
  entity({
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
    photoFile: text('photo_file'),
    photoVersion: integer('photo_version').notNull().default(0),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
  }),
  (t) => [index('applicants_applied_idx').on(t.appliedAt, t.id)],
);

// id doubles as the gateway orderId; the partial unique index allows one CREATED/PENDING/SUCCESS row per (applicant, purpose).
export const payments = schema.table(
  'payments',
  entity({
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    purpose: text('purpose').notNull(),
    amount: integer('amount').notNull(),
    status: text('status').notNull(),
    gatewayTxnId: text('gateway_txn_id'),
    // Business times on the platform clock (scenarios move it); audit columns stay on real time.
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }).notNull(),
  }),
  (t) => [
    uniqueIndex('payments_one_live_per_purpose')
      .on(t.applicantId, t.purpose)
      .where(sql`status in ('CREATED','PENDING','SUCCESS')`),
    index('payments_status_idx').on(t.status, t.statusChangedAt),
  ],
);

// Append-only audit of every gateway signal, applied or not.
export const paymentSignals = schema.table('payment_signals', entity({
  paymentId: uuid('payment_id').notNull(),
  source: text('source').notNull(),
  outcome: text('outcome').notNull(),
  applied: boolean('applied').notNull(),
  note: text('note'),
  raw: jsonb('raw'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
}));

// Unique payment_id guarantees at most one refund per payment; id doubles as the gateway refund key.
export const refunds = schema.table('refunds', entity({
  paymentId: uuid('payment_id')
    .notNull()
    .unique()
    .references(() => payments.id),
  amount: integer('amount').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull(),
  gatewayRefundId: text('gateway_refund_id'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}));

// Its existence is what marks registration as closed.
export const snapshots = schema.table('snapshots', entity({
  sha256: text('sha256').notNull(),
  count: integer('count').notNull(),
}));
