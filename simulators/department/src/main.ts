/**
 * Department webhook receiver simulator: verifies the HMAC signature, dedupes by
 * deliveryId, and records seq numbers so scenarios can assert ordered, gap-free,
 * exactly-once-applied delivery.
 *
 * Faults (POST /_faults): `down: [deptId | '*']` makes those departments return
 * 503 so the results service must back off and retry.
 * Inspection: GET /_received (per-department counts, gaps, duplicates, bad signatures).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import express from 'express';

const PORT = Number(process.env.PORT ?? 4005);
const secretFor = (dept: string) => `demo-secret-${dept}`;

let down = new Set<string>();
const received = new Map<string, { deliveryId: string; seq: number; revisionNo: number; added: number; removed: number; at: string }[]>();
let duplicates = 0;
let badSignatures = 0;

const app = express();
app.use(express.json({ verify: (req, _res, buf) => void ((req as any).rawBody = buf.toString('utf8')) }));
app.get('/health', (_req, res) => void res.json({ ok: true, service: 'department-sim' }));

app.post('/hooks/:dept', (req, res) => {
  const dept = req.params.dept;
  if (down.has(dept) || down.has('*')) return void res.status(503).json({ error: 'department server down' });
  const expected = 'sha256=' + createHmac('sha256', secretFor(dept)).update((req as any).rawBody ?? '').digest('hex');
  const got = req.header('x-ph-signature') ?? '';
  if (got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    badSignatures++;
    return void res.status(401).json({ error: 'bad signature' });
  }
  const list = received.get(dept) ?? [];
  const b = req.body;
  if (list.some((x) => x.deliveryId === b.deliveryId)) {
    duplicates++;
    return void res.json({ ok: true, duplicate: true });
  }
  list.push({ deliveryId: b.deliveryId, seq: b.seq, revisionNo: b.revisionNo, added: b.added.length, removed: b.removed.length, at: new Date().toISOString() });
  received.set(dept, list);
  res.json({ ok: true });
});

app.post('/_faults', (req, res) => {
  down = new Set(req.body?.down ?? []);
  res.json({ down: [...down] });
});

app.get('/_received', (_req, res) => {
  const out: Record<string, unknown> = {};
  for (const [d, list] of received) {
    const seqs = list.map((x) => x.seq).sort((a, b) => a - b);
    out[d] = { count: list.length, lastSeq: seqs[seqs.length - 1], gaps: seqs.some((s, i) => s !== i + 1), revisions: list.map((x) => x.revisionNo) };
  }
  res.json({ departments: out, duplicates, badSignatures, down: [...down] });
});

app.post('/_reset', (_req, res) => {
  down = new Set();
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(JSON.stringify({ msg: 'department simulator listening', port: PORT })));
