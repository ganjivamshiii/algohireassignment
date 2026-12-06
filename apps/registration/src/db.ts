import { createDb, secret } from '@ph/common';

export const SCHEMA = 'registration';
export const { pool, db } = createDb({ max: Number(process.env.DB_POOL ?? 10) });

export const config = {
  examFee: 500,
  objectionFee: 100,
  gatewayUrl: process.env.GATEWAY_URL ?? 'http://localhost:4001',
  gatewaySecret: secret('GATEWAY_SECRET', 'gateway-dev-secret'),
  callbackUrl: process.env.PAYMENT_CALLBACK_URL ?? 'http://localhost:3001/payments/callback',
  orderTtlMs: 15 * 60_000,
  reconcileAfterMs: 60_000,
};
