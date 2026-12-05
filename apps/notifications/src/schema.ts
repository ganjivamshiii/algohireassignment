import { index, integer, pgSchema, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { outboxTables, entity, keyedEntity } from '@ph/common';

export const schema = pgSchema('notifications');
export const { outbox, inbox } = outboxTables(schema);

// Local copy of the registration applicant: id is the applicant's own uuid, not a new identity.
export const contacts = schema.table(
  'contacts',
  keyedEntity({
    id: uuid('id').primaryKey(),
    applicationNo: text('application_no').notNull().unique(),
    phone: text('phone').notNull(),
  }),
);

export const notifications = schema.table(
  'notifications',
  entity({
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
  }),
  (t) => [
    unique('one_per_channel').on(t.applicationNo, t.kind, t.ref, t.channel),
    index('notif_status_idx').on(t.channel, t.status, t.sentAt),
    index('notif_kind_idx').on(t.kind, t.ref),
  ],
);
