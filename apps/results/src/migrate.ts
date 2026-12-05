import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { logger, runMigrations } from '@ph/common';
import { db, DEPT_SIM_URL, pool, SCHEMA } from './db';
import { departments } from './schema';

// The brief gives no department names or split, so these are illustrative and posts are split evenly (80 each).
const NAMES = [
  'Revenue', 'Police', 'Health', 'School Education', 'Higher Education',
  'Agriculture', 'Irrigation', 'Transport', 'Forest', 'Energy',
  'Housing', 'Panchayat Raj', 'Municipal Administration', 'Women & Child Welfare', 'Social Welfare',
  'Labour', 'Industries', 'Commerce', 'Tourism', 'Fisheries',
  'Animal Husbandry', 'Excise', 'Treasury', 'Registration & Stamps', 'Fire Services',
  'Prisons', 'Mines & Geology', 'Information Technology', 'Civil Supplies', 'Endowments',
  'Sports', 'Tribal Welfare', 'Minority Welfare', 'Backward Classes Welfare', 'Rural Development',
  'Roads & Buildings', 'Public Health Engineering', 'Statistics', 'Archives', 'Law',
];

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
const total = Number(process.env.VACANCIES ?? 3200);
const rows = NAMES.map((dept, i) => {
  const id = `DEPT${String(i + 1).padStart(2, '0')}`;
  return {
    id,
    name: dept,
    vacancies: Math.floor(total / 40) + (i < total % 40 ? 1 : 0),
    webhookUrl: `${DEPT_SIM_URL}/hooks/${id}`,
    secret: `demo-secret-${id}`,
  };
});
await db.insert(departments).values(rows).onConflictDoUpdate({ target: departments.id, set: { name: sql`excluded.name`, webhookUrl: sql`excluded.webhook_url` } });
logger.info('results migrations applied');
await pool.end();
process.exit(0);
