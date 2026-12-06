import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  canSeeApplicant,
  clock,
  createApp,
  DEMO_STAFF,
  emit,
  EVENT_TYPES,
  getQueue,
  hashUuid,
  HttpError,
  listen,
  requireRole,
  signToken,
  startOutboxRelay,
  storage,
  type ApplicantPhotoUpdatedV1,
} from '@ph/common';
import { db, SCHEMA } from './db';
import { verifySignature } from './gateway';
import { photoFileFor, photoPath } from './files';
import { applySignal, auditPayments, startPayment } from './payments';
import { applicants, outbox, payments, refunds, snapshots } from './schema';
import { config } from './db';

// Also runs the outbox relay for the registration schema.
const app = createApp({ replay: { db, schema: SCHEMA } });

// A session is not a resource and has no id of its own: it points at who logged in (applicantId or staffId).
app.post('/auth/login', async (req, res) => {
  const { username, password, applicationNo, dob } = req.body ?? {};
  if (applicationNo && dob) {
    const [a] = await db.select().from(applicants).where(eq(applicants.applicationNo, String(applicationNo)));
    if (!a || a.dob !== String(dob)) throw new HttpError(401, 'invalid credentials');
    return void res.json({ token: signToken({ sub: a.id, role: 'candidate', applicantId: a.id, applicationNo: a.applicationNo }), role: 'candidate', applicantId: a.id });
  }
  const staff = DEMO_STAFF.find((u) => u.username === username && u.password === password);
  if (!staff) throw new HttpError(401, 'invalid credentials');
  const { password: _pw, id, ...claims } = staff;
  res.json({ token: signToken({ sub: staff.username, ...claims }), role: staff.role, staffId: id });
});

const NewApplicant = z.object({
  name: z.string().min(2).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  phone: z.string().regex(/^\d{10}$/),
  email: z.string().email(),
  districtPrefs: z.array(z.number().int().min(1).max(30)).length(3).refine((a) => new Set(a).size === 3, 'distinct districts'),
  pwd: z.boolean().default(false),
  needsScribe: z.boolean().default(false),
  feeWaiver: z.boolean().default(false),
});

app.post('/applicants', async (req, res) => {
  const body = NewApplicant.parse(req.body);
  // Registration is "closed" once a snapshot exists; the snapshot is what downstream services consume.
  const [closed] = await db.select({ id: snapshots.id }).from(snapshots).limit(1);
  if (closed) throw new HttpError(409, 'registration is closed');
  const now = await clock.now();
  const [{ n }] = (await db.execute(sql`select nextval(${sql.raw("'registration.application_no_seq'")})::int as n`)).rows as any;
  const [a] = await db
    .insert(applicants)
    .values({
      id: randomUUID(),
      applicationNo: `PH${String(n).padStart(7, '0')}`,
      ...body,
      // A scribe is only granted to PwD candidates, regardless of what the client sent.
      needsScribe: body.pwd && body.needsScribe,
      feeStatus: body.feeWaiver ? 'WAIVED' : 'UNPAID',
      appliedAt: now,
    })
    .returning();
  res.status(201).json({ id: a!.id, applicationNo: a!.applicationNo, feeStatus: a!.feeStatus });
});

app.get('/admin/applicants', requireRole('admin'), async (req, res) => {
  const feeStatus = String(req.query.feeStatus ?? 'UNPAID');
  const limit = Math.min(Number(req.query.limit ?? 20), 5000);
  const offset = Number(req.query.offset ?? 0);
  const rows = await db
    .select({ id: applicants.id, applicationNo: applicants.applicationNo, dob: applicants.dob, feeStatus: applicants.feeStatus })
    .from(applicants)
    .where(feeStatus === 'SETTLED' ? sql`fee_status in ('PAID','WAIVED')` : eq(applicants.feeStatus, feeStatus))
    .orderBy(applicants.applicationNo)
    .limit(limit)
    .offset(offset);
  res.json(rows);
});

app.get('/applicants/:id', async (req, res) => {
  if (!canSeeApplicant(req.principal, req.params.id)) throw new HttpError(403, 'forbidden');
  const [a] = await db.select().from(applicants).where(eq(applicants.id, req.params.id));
  if (!a) throw new HttpError(404, 'not found');
  res.json(a);
});

const PHOTO_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const PHOTO_MAGIC: Record<string, Buffer> = { 'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]) };
const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

// Old photo files are never overwritten, so an already-rendered admit card keeps its image.
// The row lock serialises uploads; the outbox event makes allocation re-issue cards.
app.post('/applicants/:id/photo', async (req, res) => {
  if (!canSeeApplicant(req.principal, req.params.id, ['admin'])) throw new HttpError(403, 'forbidden');
  const { imageBase64, contentType = 'image/png' } = req.body ?? {};
  if (typeof imageBase64 !== 'string' || imageBase64.length < 10) throw new HttpError(400, 'imageBase64 required');
  // hasOwn: user input must not match inherited keys such as 'constructor'.
  const ext = Object.hasOwn(PHOTO_EXT, contentType) ? PHOTO_EXT[contentType] : undefined;
  if (!ext) throw new HttpError(400, 'contentType must be image/png or image/jpeg');
  const bytes = Buffer.from(imageBase64, 'base64');
  if (bytes.length > PHOTO_MAX_BYTES) throw new HttpError(400, `photo is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is 2 MB`);
  // The declared type must match the file's own header, so a renamed document can't pass as a photo.
  if (!bytes.subarray(0, PHOTO_MAGIC[contentType]!.length).equals(PHOTO_MAGIC[contentType]!)) throw new HttpError(400, `file is not a valid ${contentType}`);
  const result = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(applicants).where(eq(applicants.id, req.params.id)).for('update');
    if (!a) throw new HttpError(404, 'not found');
    const photoFile = photoFileFor(a.id, bytes, ext);
    // Same image sent again (a client retry): nothing changes, so no new version and no card reissue.
    if (photoFile === a.photoFile) return { id: a.id, photoFile, photoVersion: a.photoVersion };
    const photoVersion = a.photoVersion + 1;
    await storage.put(photoPath(photoFile), bytes, contentType);
    await tx.update(applicants).set({ photoFile, photoVersion }).where(eq(applicants.id, a.id));
    await emit<ApplicantPhotoUpdatedV1>(tx, outbox, {
      type: EVENT_TYPES.ApplicantPhotoUpdated,
      version: 1,
      aggregateId: a.id,
      // Other services get the full path: they must not know how registration lays out its files.
      payload: { applicantId: a.id, photoKey: photoPath(photoFile), photoVersion },
    });
    return { id: a.id, photoFile, photoVersion };
  });
  res.json(result);
});

// 201 = new payment, 200 = resumed existing one.
app.post('/applicants/:id/payments', async (req, res) => {
  if (!canSeeApplicant(req.principal, req.params.id)) throw new HttpError(403, 'forbidden');
  const objectionId = req.body?.objectionId;
  const out = objectionId
    ? await startPayment(req.params.id, `OBJECTION:${objectionId}`, config.objectionFee)
    : await startPayment(req.params.id, 'EXAM_FEE', config.examFee);
  res.status(out.created ? 201 : 200).json({
    id: out.payment.id,
    applicantId: out.payment.applicantId,
    status: out.payment.status,
    amount: out.payment.amount,
    payUrl: out.payUrl,
    resumed: !out.created,
  });
});

app.get('/payments/:id', async (req, res) => {
  const [p] = await db.select().from(payments).where(eq(payments.id, req.params.id));
  // 404 rather than 403 so payment ids can't be probed for existence.
  if (!p || !canSeeApplicant(req.principal, p.applicantId, ['admin', 'finance'])) throw new HttpError(404, 'not found');
  const [r] = await db.select().from(refunds).where(eq(refunds.paymentId, p.id));
  res.json({ ...p, refund: r ?? null });
});

// Trust comes from the HMAC over the raw body; late/duplicate/out-of-order delivery is absorbed by
// applySignal, so we always 200 once the signature is valid.
app.post('/payments/callback', async (req, res) => {
  if (!verifySignature((req as any).rawBody ?? '', req.header('x-signature'))) throw new HttpError(401, 'bad signature');
  const { orderId, status, txnId } = req.body ?? {};
  const outcome = status === 'SUCCESS' ? 'SUCCESS' : status === 'FAILED' ? 'FAILED' : 'PENDING';
  const { paymentId, ...r } = await applySignal({ paymentId: orderId, outcome, source: 'callback', txnId, raw: req.body });
  res.json({ ok: true, id: paymentId, ...r });
});

app.post('/internal/refunds', requireRole('system', 'finance'), async (req, res) => {
  const { paymentId, reason } = req.body ?? {};
  const { requestRefund, enqueueRefund } = await import('./payments');
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p || p.status !== 'SUCCESS') throw new HttpError(409, 'only a successful payment can be refunded');
  const refundId = await db.transaction((tx) => requestRefund(tx, paymentId, p.amount, String(reason ?? 'refund')));
  await enqueueRefund(refundId);
  res.json({ id: refundId, paymentId: p.id, applicantId: p.applicantId });
});

// Fixed jobId: repeated clicks enqueue a single snapshot job.
app.post('/admin/registration/close', requireRole('admin'), async (_req, res) => {
  const job = await getQueue('registration.snapshot').add('snapshot', {}, { jobId: 'registration-snapshot' });
  res.status(202).json({ jobId: job.id });
});

app.get('/admin/registration/snapshot', requireRole('admin'), async (_req, res) => {
  const rows = await db.select().from(snapshots);
  res.json(rows.map((s) => ({ id: s.id, count: s.count, sha256: s.sha256, closedAt: s.createdAt })));
});

app.get('/_audit/invariants', requireRole('admin', 'finance'), async (_req, res) => {
  res.json(await auditPayments());
});

startOutboxRelay(db, SCHEMA);
listen(app);
