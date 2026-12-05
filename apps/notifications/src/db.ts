import { createDb } from '@ph/common';

export const SCHEMA = 'notifications';
export const { pool, db } = createDb({ max: Number(process.env.DB_POOL ?? 10) });

/**
 * Channel config. confirmWithinMs is how long we wait for a delivery receipt
 * before treating a SENT message as UNCONFIRMED; `fallback` names the channel to
 * retry on (WhatsApp is the last resort).
 */
export const CHANNELS = {
  SMS: { queue: 'notify.sms', url: process.env.SMS_VENDOR_URL ?? 'http://localhost:4003', ratePerSec: Number(process.env.SMS_RATE ?? 100), confirmWithinMs: Number(process.env.SMS_CONFIRM_MS ?? 10 * 60_000), fallback: 'WHATSAPP' },
  WHATSAPP: { queue: 'notify.whatsapp', url: process.env.WHATSAPP_VENDOR_URL ?? 'http://localhost:4004', ratePerSec: Number(process.env.WHATSAPP_RATE ?? 500), confirmWithinMs: Number(process.env.WHATSAPP_CONFIRM_MS ?? 6 * 3600_000), fallback: null },
} as const;
export type Channel = keyof typeof CHANNELS;
export const VENDOR_TOKENS: Record<string, string> = { sms: process.env.SMS_TOKEN ?? 'sms-dev-token', whatsapp: process.env.WHATSAPP_TOKEN ?? 'whatsapp-dev-token' };
