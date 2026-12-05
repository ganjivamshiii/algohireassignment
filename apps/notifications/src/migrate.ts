import { fileURLToPath } from 'node:url';
import { logger, runMigrations } from '@ph/common';
import { db, pool, SCHEMA } from './db';

await runMigrations(db, SCHEMA, fileURLToPath(new URL('../migrations', import.meta.url)));
logger.info('notifications migrations applied');
await pool.end();
process.exit(0);
