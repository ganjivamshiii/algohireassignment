import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { currentActor } from './trace';

/**
 * Base entity: the audit columns every table in every service carries.
 *
 * Spread it into a table definition (`{ ...columns, ...baseEntity() }`) the way a JPA entity
 * extends an @MappedSuperclass. Values are filled in at two layers:
 *
 * 1. Drizzle hooks ($defaultFn / $onUpdateFn), the equivalent of @PrePersist / @PreUpdate,
 *    stamp the actor from the request context on every ORM insert and update.
 * 2. A Postgres trigger (installAuditTriggers) covers hand-written SQL. Several hot paths use
 *    raw SQL for bulk work, and an audit trail with gaps is worse than none.
 *
 * Domain code may still set created_at / last_modified_at explicitly (for example to the
 * platform clock, which tests move forward); an explicit value always wins over both layers.
 */
export const baseEntity = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: text('created_by').notNull().default('system').$defaultFn(currentActor),
  lastModifiedAt: timestamp('last_modified_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
  lastModifiedBy: text('last_modified_by')
    .notNull()
    .default('system')
    .$defaultFn(currentActor)
    .$onUpdateFn(currentActor),
});

/**
 * Full entity: a surrogate `id uuid` primary key plus the audit columns.
 *
 * Every row in the platform can be addressed by a UUID that never changes and leaks nothing
 * (unlike application numbers or sequence values). Natural keys such as application_no stay
 * as UNIQUE constraints, so idempotent upserts (ON CONFLICT on the natural key) keep working.
 */
export const entity = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  ...baseEntity(),
});

/**
 * Public UUID for tables whose primary key is itself a business identifier that other systems
 * depend on (shift 1/2/3, department codes signed into webhooks, the outbox sequence that
 * fixes publish order). They keep that key and also get an opaque, stable uid.
 */
export const publicUid = () => ({
  uid: uuid('uid').notNull().unique().defaultRandom(),
});

/**
 * Installs the audit trigger on every table of a schema that has the base-entity columns.
 * Runs after migrations on each start, so a table added later is covered without anyone
 * remembering to write trigger DDL for it.
 *
 * The trigger only touches last_modified_* when the UPDATE left them unchanged, so an
 * explicit value from the application is never overwritten.
 */
export async function installAuditTriggers(db: NodePgDatabase<any>, schema: string): Promise<void> {
  await db.execute(
    sql.raw(`
    create or replace function "${schema}".stamp_audit() returns trigger language plpgsql as $$
    begin
      if new.last_modified_at is not distinct from old.last_modified_at then
        new.last_modified_at := now();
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
