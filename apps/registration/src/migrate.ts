import { fileURLToPath } from 'node:url';
import { logger, runMigrations, storage } from '@ph/common';
import { db, pool, SCHEMA } from './db';
import { seedApplicants } from './seed';

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
await storage.ensureBucket();
logger.info('registration migrations applied');
const count = Number(process.env.SEED_APPLICANTS ?? 0);
if (count > 0) await seedApplicants(count, Number(process.env.SEED ?? 42));
await pool.end();
process.exit(0);
