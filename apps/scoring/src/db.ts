import { createDb } from '@ph/common';

export const SCHEMA = 'scoring';
export const { pool, db } = createDb({ max: Number(process.env.DB_POOL ?? 10) });

export const INGEST_QUEUE = 'scan.ingest';
export const SCORING_QUEUE = 'scoring';
export const NORMALISE_QUEUE = 'scoring.normalise';
export const RESCORE_CHUNK = 1000;
export const SHIFTS = [1, 2, 3];
