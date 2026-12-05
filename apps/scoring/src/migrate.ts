import { fileURLToPath } from 'node:url';
import { logger, runMigrations } from '@ph/common';
import { db, pool, SCHEMA } from './db';
import { seedKeys } from './keys';

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
await seedKeys(Number(process.env.SEED ?? 42));
logger.info('scoring migrations applied');
await pool.end();
process.exit(0);
