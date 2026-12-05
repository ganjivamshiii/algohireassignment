import { installAuditTriggers } from './entity';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { env } from './env';

// All services share one database but each owns a schema; cross-service data flows only through events.

export type Db = NodePgDatabase<Record<string, unknown>>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// One pool per process; max comes from DB_POOL so API and worker containers can be sized independently.
export function createDb(opts: { max?: number } = {}): { pool: pg.Pool; db: Db } {
  const pool = new pg.Pool({ connectionString: env.databaseUrl, max: opts.max ?? 10 });
  const db = drizzle({ client: pool });
  return { pool, db };
}

// Per-service history table (drizzle_<schema>) lets services migrate and deploy independently on the shared Postgres.
export async function runMigrations(db: Db, schema: string, folder: string): Promise<void> {
  await migrate(db, { migrationsFolder: folder, migrationsSchema: `drizzle_${schema}`, migrationsTable: 'migrations' });
  await installAuditTriggers(db, schema);
}
