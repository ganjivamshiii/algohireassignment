import { fileURLToPath } from 'node:url';
import { logger, runMigrations } from '@ph/common';
import { db, pool, SCHEMA } from './db';
import { seedCentres } from './seed';

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
logger.info('allocation migrations applied');
const perDistrict = Number(process.env.SEED_CENTRES_PER_DISTRICT ?? 0);
if (perDistrict > 0) await seedCentres(perDistrict, Number(process.env.SEED ?? 42));
await pool.end();
process.exit(0);
