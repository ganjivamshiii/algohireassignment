/**
 * SMS / WhatsApp vendor simulator (one process per VENDOR). Accepts messages,
 * dedupes by clientRef (a replayed send returns the original messageId), and
 * posts delivery receipts back to the notifications service.
 *
 * Faults (POST /_faults):
 *  - ratePerSec: fixed-window rate cap, excess gets 429;
 *  - dropRate: fraction of accepted messages that never get a DLR (silently lost);
 *  - dlrDelayMs: delay before the delivery receipt is sent;
 *  - down: every send returns 503.
 * Inspection: GET /_ledger (accepted/delivered/dropped, rate rejections, duplicate texts to the same number).
 */
import { randomUUID } from 'node:crypto';
import express from 'express';

const PORT = Number(process.env.PORT ?? 4003);
const VENDOR = process.env.VENDOR ?? 'sms';
const CALLBACK_URL = process.env.DLR_CALLBACK_URL ?? `http://localhost:3005/notifications/dlr/${VENDOR}`;
const TOKEN = process.env.VENDOR_TOKEN ?? `${VENDOR}-dev-token`;

let faults = {
  ratePerSec: Number(process.env.RATE_PER_SEC ?? (VENDOR === 'sms' ? 100 : 500)),
  dropRate: Number(process.env.DROP_RATE ?? (VENDOR === 'sms' ? 0.02 : 0)),
  dlrDelayMs: Number(process.env.DLR_DELAY_MS ?? (VENDOR === 'sms' ? 300 : 15_000)),
  down: false,
};

const byRef = new Map<string, { messageId: string; to: string; text: string; outcome: 'delivered' | 'dropped' }>();
const deliveredPerKey = new Map<string, number>();
let rejectedForRate = 0;
let windowStart = Date.now();
let inWindow = 0;

/** Posts a DELIVERED receipt, retrying every 5s until the notifications service accepts it. */
async function dlr(messageId: string, clientRef: string) {
  try {
    await fetch(CALLBACK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vendor-token': TOKEN },
      body: JSON.stringify({ messageId, clientRef, status: 'DELIVERED' }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    setTimeout(() => void dlr(messageId, clientRef), 5000);
  }
}

const app = express();
app.use(express.json());
app.get('/health', (_req, res) => void res.json({ ok: true, service: `${VENDOR}-vendor-sim` }));

app.post('/messages', (req, res) => {
  if (faults.down) return void res.status(503).json({ error: 'vendor down' });
  const { to, text, clientRef } = req.body ?? {};
  if (!to || !text || !clientRef) return void res.status(400).json({ error: 'to, text, clientRef required' });
  const existing = byRef.get(clientRef);
  if (existing) return void res.json({ messageId: existing.messageId, replay: true });
  const now = Date.now();
  if (now - windowStart >= 1000) {
    windowStart = now;
    inWindow = 0;
  }
  if (inWindow >= faults.ratePerSec) {
    rejectedForRate++;
    return void res.status(429).json({ error: 'rate limit' });
  }
  inWindow++;
  const messageId = `${VENDOR}-${randomUUID().slice(0, 13)}`;
  const outcome = Math.random() < faults.dropRate ? 'dropped' : 'delivered';
  byRef.set(clientRef, { messageId, to, text, outcome });
  if (outcome === 'delivered') {
    const k = `${to}|${text}`;
    deliveredPerKey.set(k, (deliveredPerKey.get(k) ?? 0) + 1);
    setTimeout(() => void dlr(messageId, clientRef), faults.dlrDelayMs);
  }
  res.status(202).json({ messageId });
});

app.get('/_faults', (_req, res) => void res.json(faults));
app.post('/_faults', (req, res) => {
  faults = { ...faults, ...(req.body ?? {}) };
  res.json(faults);
});

app.get('/_ledger', (_req, res) => {
  let delivered = 0;
  let dropped = 0;
  for (const m of byRef.values()) m.outcome === 'delivered' ? delivered++ : dropped++;
  const duplicates = [...deliveredPerKey.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  res.json({ vendor: VENDOR, accepted: byRef.size, delivered, dropped, rejectedForRate, duplicateMessages: duplicates.length, duplicateSample: duplicates.slice(0, 5) });
});

app.listen(PORT, () => console.log(JSON.stringify({ msg: `${VENDOR} vendor simulator listening`, port: PORT })));
