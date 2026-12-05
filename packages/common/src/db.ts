import { installAuditTriggers } from './entity';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { env } from './env';

/**
 * Postgres access. All services share one database but each owns a separate
 * schema; cross-service data flows only through events, never cross-schema joins.
 */

export type Db = NodePgDatabase<Record<string, unknown>>;
/** The transaction handle drizzle passes to `db.transaction(cb)`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** One pool per process; services pass `max` from DB_POOL so API and worker containers can be sized independently. */
export function createDb(opts: { max?: number } = {}): { pool: pg.Pool; db: Db } {
  const pool = new pg.Pool({ connectionString: env.databaseUrl, max: opts.max ?? 10 });
  const db = drizzle({ client: pool });
  return { pool, db };
}

/**
 * Applies a service's migrations. Each service keeps its own history table in `drizzle_<schema>`
 * so services can be migrated and deployed independently against the shared Postgres.
 */
export async function runMigrations(db: Db, schema: string, folder: string): Promise<void> {
  await migrate(db, { migrationsFolder: folder, migrationsSchema: `drizzle_${schema}`, migrationsTable: 'migrations' });
  await installAuditTriggers(db, schema);
}
