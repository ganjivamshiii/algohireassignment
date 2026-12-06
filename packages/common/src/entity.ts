import { sql } from 'drizzle-orm';
import { text, timestamp, uuid, type PgColumnBuilderBase } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { currentActor } from './trace';

// Audit columns on every table, filled by two layers: Drizzle hooks for ORM writes and a Postgres trigger for raw SQL
// (hot paths use it, and an audit trail with gaps is worse than none). An explicit value always wins over both.
const auditTimes = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastModifiedAt: timestamp('last_modified_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
});

const auditActors = () => ({
  createdBy: text('created_by').notNull().default('system').$defaultFn(currentActor),
  lastModifiedBy: text('last_modified_by')
    .notNull()
    .default('system')
    .$defaultFn(currentActor)
    .$onUpdateFn(currentActor),
});

// Surrogate uuid id never changes and leaks nothing; natural keys stay UNIQUE so ON CONFLICT upserts keep working.
export const entity = <T extends Record<string, PgColumnBuilderBase>>(columns: T) => ({
  id: uuid('id').primaryKey().defaultRandom(),
  ...auditTimes(),
  ...columns,
  ...auditActors(),
});

// For tables whose `id` is supplied rather than generated: a fixed business key (shift 1/2/3, DEPT01) or a copy
// of an entity owned elsewhere (candidate copies, outbox/inbox rows keyed by the event uuid), so one thing has one id.
export const keyedEntity = <T extends { id: PgColumnBuilderBase }>(columns: T) => {
  const { id, ...rest } = columns;
  return {
    id: id as T['id'],
    ...auditTimes(),
    ...(rest as Omit<T, 'id'>),
    ...auditActors(),
  };
};

// Runs after every migration so a table added later is covered without anyone writing trigger DDL; it only stamps
// last_modified_* when the UPDATE left them unchanged, so explicit application values survive.
export async function installAuditTriggers(db: NodePgDatabase<any>, schema: string): Promise<void> {
  await db.execute(
    sql.raw(`
    create or replace function "${schema}".stamp_audit() returns trigger language plpgsql as $$
    begin
      if new.last_modified_at is not distinct from old.last_modified_at then
        new.last_modified_at := clock_timestamp(); -- not now(): that is the tx start, which can precede the row's own created_at
      end if;
      if new.last_modified_by is not distinct from old.last_modified_by then
        new.last_modified_by := coalesce(nullif(current_setting('ph.actor', true), ''), 'system');
      end if;
      return new;
    end $$`),
  );
  const tables = await db.execute(sql`
    select table_name from information_schema.columns
    where table_schema = ${schema} and column_name = 'last_modified_at'`);
  for (const { table_name } of tables.rows as { table_name: string }[]) {
    await db.execute(
      sql.raw(`create or replace trigger stamp_audit before update on "${schema}"."${table_name}"
               for each row execute function "${schema}".stamp_audit()`),
    );
  }
}
