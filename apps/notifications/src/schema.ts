import { index, integer, pgSchema, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { outboxTables, baseEntity, entity, publicUid } from '@ph/common';

/** Notifications service schema: candidate contacts and the per-message ledger. */
export const schema = pgSchema('notifications');
export const { outbox, inbox } = outboxTables(schema);

/** Phone contact per candidate from the registration snapshot; unique application_no. */
export const contacts = schema.table(
  'contacts',
  {
    applicationNo: text('application_no').notNull().unique(),
    applicantId: uuid('applicant_id').notNull(),
    phone: text('phone').notNull(),
    ...entity(),
  },
  (t) => [index('contacts_applicant_idx').on(t.applicantId)],
);

/** One message to one candidate on one channel, with its delivery state; unique (application_no, kind, ref, channel) prevents duplicates. */
export const notifications = schema.table(
  'notifications',
  {
    applicationNo: text('application_no').notNull(),
    kind: text('kind').notNull(),
    ref: text('ref').notNull(),
    channel: text('channel').notNull(),
    text: text('text').notNull(),
    status: text('status').notNull(),
    vendorId: text('vendor_id'),
    attempts: integer('attempts').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    ...entity(),
  },
  (t) => [
    unique('one_per_channel').on(t.applicationNo, t.kind, t.ref, t.channel),
    index('notif_status_idx').on(t.channel, t.status, t.sentAt),
    index('notif_kind_idx').on(t.kind, t.ref),
  ],
);
