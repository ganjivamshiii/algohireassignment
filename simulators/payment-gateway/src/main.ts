/**
 * Payment gateway simulator: orders, a hosted pay page, signed callbacks, status
 * queries, cancel and idempotent refunds (keyed by refundId), plus a ledger of
 * real charges/refunds to check our books against.
 *
 * Faults (POST /_faults):
 *  - createDelayMs: slow order creation (provokes our client timeout);
 *  - callbackCount / callbackDelayMs: duplicate and delayed callbacks;
 *  - holdLastCallback: withhold the final callback until /_control/release-held (out-of-order/late delivery);
 *  - dropCallbacks: never call back (forces reconciliation by status query);
 *  - statusStaysCreated: status query hides a SUCCESS (forces cancel-on-expiry path);
 *  - failRefunds: next N refund calls return 503.
 * Inspection: GET /_ledger (per applicant/purpose charges vs refunds, orders refunded more than once).
 */
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';

const PORT = Number(process.env.PORT ?? 4001);
const SECRET = process.env.GATEWAY_SECRET ?? 'gateway-dev-secret';
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;

interface Order {
  orderId: string;
  amount: number;
  callbackUrl: string;
  meta: Record<string, string>;
  status: 'CREATED' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
  txnId?: string;
  createdAt: string;
}

const defaultFaults = {
  createDelayMs: 0,
  callbackCount: 1,
  callbackDelayMs: 100,
  holdLastCallback: false,
  dropCallbacks: false,
  statusStaysCreated: false,
  failRefunds: 0,
};
let faults = { ...defaultFaults };

const orders = new Map<string, Order>();
const charges: { orderId: string; applicantId?: string; purpose?: string; amount: number; txnId: string; at: string }[] = [];
const refunds = new Map<string, { refundId: string; orderId: string; amount: number; at: string }>();
let held: { url: string; body: string }[] = [];

const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Best-effort signed callback; failures are only logged, like a real gateway's fire-and-forget webhook. */
async function deliver(url: string, body: string) {
  try {
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': sign(body) }, body, signal: AbortSignal.timeout(5000) });
  } catch (err) {
    console.log(JSON.stringify({ msg: 'callback delivery failed', url, err: (err as Error).message }));
  }
}

function scheduleCallbacks(o: Order) {
  if (faults.dropCallbacks) return;
  const body = JSON.stringify({ orderId: o.orderId, status: o.status, txnId: o.txnId, amount: o.amount });
  const n = Math.max(1, faults.callbackCount);
  for (let i = 0; i < n; i++) {
    if (faults.holdLastCallback && i === n - 1) {
      held.push({ url: o.callbackUrl, body });
      continue;
    }
    setTimeout(() => void deliver(o.callbackUrl, body), faults.callbackDelayMs * (i + 1));
  }
}

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'payment-gateway-sim' });
});

/** Idempotent on orderId: re-creating an existing order returns the same pay URL. */
app.post('/orders', async (req, res) => {
  const { orderId, amount, callbackUrl, meta } = req.body ?? {};
  if (!orderId || !amount || !callbackUrl) return void res.status(400).json({ error: 'orderId, amount, callbackUrl required' });
  if (!orders.has(orderId)) {
    orders.set(orderId, { orderId, amount, callbackUrl, meta: meta ?? {}, status: 'CREATED', createdAt: new Date().toISOString() });
  }
  if (faults.createDelayMs > 0) await sleep(faults.createDelayMs);
  res.status(201).json({ orderId, payUrl: `${PUBLIC_URL}/orders/${orderId}/pay` });
});

app.get('/orders/:id', (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return void res.status(404).json({ error: 'no such order' });
  const status = faults.statusStaysCreated && o.status === 'SUCCESS' ? 'CREATED' : o.status;
  res.json({ orderId: o.orderId, status, txnId: status === 'SUCCESS' ? o.txnId : undefined });
});

app.get('/orders/:id/pay', (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return void res.status(404).send('No such order');
  const back = typeof req.query.return === 'string' ? req.query.return : '';
  const form = (result: string, label: string, bg: string) =>
    `<form method="post" action="/orders/${o.orderId}/pay?return=${encodeURIComponent(back)}"><input type="hidden" name="result" value="${result}"><button style="width:100%;padding:12px;border:0;border-radius:8px;background:${bg};color:#fff;font-size:15px;cursor:pointer">${label}</button></form>`;
  res.type('html').send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment simulator</title></head>
<body style="font-family:system-ui;background:#f4f4f5;display:grid;place-items:center;min-height:100vh;margin:0">
<div style="background:#fff;padding:28px;border-radius:12px;width:320px;box-shadow:0 1px 3px #0002;display:grid;gap:12px">
<div style="font-size:13px;color:#71717a">Payment gateway simulator</div>
<div style="font-size:28px;font-weight:600">&#8377;${o.amount}</div>
<div style="font-size:13px;color:#52525b">${o.meta.purpose ?? ''} &middot; order ${o.orderId.slice(0, 8)} &middot; ${o.status}</div>
${form('SUCCESS', 'Pay', '#18181b')}${form('FAILED', 'Simulate failure', '#dc2626')}
</div></body></html>`);
});

/** Only a CREATED order changes state; paying again re-sends the callbacks (models customer double-submit). */
app.post('/orders/:id/pay', (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return void res.status(404).json({ error: 'no such order' });
  const result = req.body?.result === 'FAILED' ? 'FAILED' : 'SUCCESS';
  if (o.status === 'CREATED') {
    o.status = result;
    if (result === 'SUCCESS') {
      o.txnId = `TXN-${randomUUID().slice(0, 12)}`;
      charges.push({ orderId: o.orderId, applicantId: o.meta.applicantId, purpose: o.meta.purpose, amount: o.amount, txnId: o.txnId, at: new Date().toISOString() });
    }
  } else if (o.status === 'CANCELLED') {
    return void res.status(409).json({ error: 'order cancelled' });
  }
  scheduleCallbacks(o);
  if (typeof req.query.return === 'string' && req.query.return) return void res.redirect(303, req.query.return);
  res.json({ orderId: o.orderId, status: o.status });
});

/** Cancel only takes effect on CREATED orders; the response reports the true final status, which may be SUCCESS. */
app.post('/orders/:id/cancel', (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return void res.status(404).json({ error: 'no such order' });
  if (o.status === 'CREATED') o.status = 'CANCELLED';
  res.json({ orderId: o.orderId, status: o.status, txnId: o.txnId });
});

app.post('/refunds', (req, res) => {
  const { refundId, orderId, amount } = req.body ?? {};
  if (faults.failRefunds > 0) {
    faults.failRefunds--;
    return void res.status(503).json({ error: 'injected refund failure' });
  }
  const existing = refunds.get(refundId);
  if (existing) return void res.json({ refundId, status: 'DONE', replay: true });
  const o = orders.get(orderId);
  if (!o || o.status !== 'SUCCESS') return void res.status(409).json({ error: 'order not captured' });
  const already = [...refunds.values()].filter((r) => r.orderId === orderId).reduce((s, r) => s + r.amount, 0);
  if (already + amount > o.amount) return void res.status(409).json({ error: 'refund exceeds captured amount' });
  refunds.set(refundId, { refundId, orderId, amount, at: new Date().toISOString() });
  res.json({ refundId, status: 'DONE' });
});

app.get('/_faults', (_req, res) => {
  res.json(faults);
});
app.post('/_faults', (req, res) => {
  faults = { ...faults, ...(req.body ?? {}) };
  res.json(faults);
});
app.post('/_control/release-held', async (_req, res) => {
  const toSend = held;
  held = [];
  for (const h of toSend) await deliver(h.url, h.body);
  res.json({ released: toSend.length });
});
app.post('/_reset', (_req, res) => {
  faults = { ...defaultFaults };
  held = [];
  res.json({ ok: true });
});

app.get('/_ledger', (req, res) => {
  const applicantId = req.query.applicantId as string | undefined;
  const byKey = new Map<string, { applicantId?: string; purpose?: string; charged: number; refunded: number; charges: number; refunds: number }>();
  for (const c of charges) {
    if (applicantId && c.applicantId !== applicantId) continue;
    const k = `${c.applicantId}|${c.purpose}`;
    const e = byKey.get(k) ?? { applicantId: c.applicantId, purpose: c.purpose, charged: 0, refunded: 0, charges: 0, refunds: 0 };
    e.charged += c.amount;
    e.charges++;
    for (const r of refunds.values()) if (r.orderId === c.orderId) (e.refunded += r.amount), e.refunds++;
    byKey.set(k, e);
  }
  const perRefundOrder = new Map<string, number>();
  for (const r of refunds.values()) perRefundOrder.set(r.orderId, (perRefundOrder.get(r.orderId) ?? 0) + 1);
  res.json({
    entries: [...byKey.values()],
    ordersRefundedMoreThanOnce: [...perRefundOrder.entries()].filter(([, n]) => n > 1).map(([o]) => o),
    totals: { charges: charges.length, refunds: refunds.size, orders: orders.size, held: held.length },
  });
});

app.listen(PORT, () => console.log(JSON.stringify({ msg: 'payment gateway simulator listening', port: PORT })));
