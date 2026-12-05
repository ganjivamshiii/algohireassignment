import { createDb } from '@ph/common';

export const SCHEMA = 'results';
export const { pool, db } = createDb({ max: Number(process.env.DB_POOL ?? 10) });
export const DEPT_SIM_URL = process.env.DEPT_SIM_URL ?? 'http://localhost:4005';
export const cacheKey = (applicationNo: string) => `res:${applicationNo}`;
