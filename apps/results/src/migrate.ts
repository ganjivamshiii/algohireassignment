import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { logger, runMigrations } from '@ph/common';
import { db, DEPT_SIM_URL, pool, SCHEMA } from './db';
import { departments } from './schema';

const NAMES = ['Revenue', 'Police', 'Health', 'Education', 'Agriculture', 'Irrigation', 'Transport', 'Forest', 'Energy', 'Housing'];

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
const total = Number(process.env.VACANCIES ?? 3200);
const rows = Array.from({ length: 40 }, (_, i) => {
  const id = `DEPT${String(i + 1).padStart(2, '0')}`;
  return {
    id,
    name: `${NAMES[i % NAMES.length]} Department ${Math.floor(i / NAMES.length) + 1}`,
    vacancies: Math.floor(total / 40) + (i < total % 40 ? 1 : 0),
    webhookUrl: `${DEPT_SIM_URL}/hooks/${id}`,
    secret: `demo-secret-${id}`,
  };
});
await db.insert(departments).values(rows).onConflictDoUpdate({ target: departments.id, set: { webhookUrl: sql`excluded.webhook_url` } });
logger.info('results migrations applied');
await pool.end();
process.exit(0);
