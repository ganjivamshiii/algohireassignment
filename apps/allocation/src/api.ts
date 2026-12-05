import { cancelCentre } from './relocate';
import { desc, eq, sql } from 'drizzle-orm';
import { canSeeApplicant, createApp, HttpError, listen, requireRole, startOutboxRelay, testOnly } from '@ph/common';
import { cardStatus, rerenderCards, startCardRun } from './cards';
import { db, SCHEMA } from './db';
import { latestSnapshot, requestRun } from './runs';
import { allocationRuns, cardRuns } from './schema';

// Also hosts the allocation outbox relay.
const app = createApp({ replay: { db, schema: SCHEMA } });

app.post('/admin/allocation/runs', requireRole('admin'), async (req, res) => {
  const kind = req.body?.kind === 'VERIFY' ? 'VERIFY' : 'COMMIT';
  res.status(202).json({ id: await requestRun(kind), kind });
});

app.get('/admin/allocation/runs', requireRole('admin'), async (_req, res) => {
  res.json(await db.select().from(allocationRuns).orderBy(desc(allocationRuns.createdAt)).limit(50));
});

app.get('/admin/allocation/runs/:id', requireRole('admin'), async (req, res) => {
  const [r] = await db.select().from(allocationRuns).where(eq(allocationRuns.id, String(req.params.id)));
  if (!r) throw new HttpError(404, 'not found');
  res.json(r);
});

// Keyset pagination on application_no so scan hubs can page through huge rosters cheaply.
app.get('/admin/roster', requireRole('admin', 'hub'), async (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 1000), 5000);
  const after = String(req.query.after ?? '');
  const centre = req.query.centre ? String(req.query.centre) : null;
  const r = await db.execute(sql`
    select sa.id, k.application_no as "applicationNo", sa.applicant_id as "applicantId", c.code as "centreCode",
           sa.shift_id as "shiftId", sa.seat_id as "seatId", sa.centre_id as "centreId"
    from allocation.seat_assignments sa
    join allocation.candidates k on k.id = sa.applicant_id
    join allocation.centres c on c.id = sa.centre_id
    where sa.status = 'ACTIVE' and k.application_no > ${after}
      and (${centre}::text is null or c.code = ${centre})
    order by k.application_no limit ${limit}`);
  res.json(r.rows);
});

app.get('/admin/snapshot', requireRole('admin'), async (_req, res) => {
  res.json((await latestSnapshot()) ?? null);
});

app.get('/admin/centres/occupancy', requireRole('admin'), async (_req, res) => {
  const r = await db.execute(sql`
    select c.id as "centreId", c.code, c.district_id as "districtId", c.status,
           s.shift_id as "shiftId", count(s.id)::int as seats, count(sa.id)::int as assigned,
           count(*) filter (where s.ground_floor)::int as "groundSeats"
    from allocation.seats s join allocation.centres c on c.id = s.centre_id
    left join allocation.seat_assignments sa on sa.seat_id = s.id and sa.status = 'ACTIVE'
    group by c.id, c.code, c.district_id, c.status, s.shift_id order by c.code, s.shift_id`);
  res.json(r.rows);
});

app.post('/admin/admit-cards/runs', requireRole('admin'), async (_req, res) => {
  res.status(202).json(await startCardRun());
});

app.get('/admin/admit-cards/runs/:id', requireRole('admin'), async (req, res) => {
  const [run] = await db.select().from(cardRuns).where(eq(cardRuns.id, String(req.params.id)));
  if (!run) throw new HttpError(404, 'not found');
  const counts = await db.execute(sql`
    select status, count(*)::int as n from allocation.admit_cards where run_id = ${run.id} group by status`);
  res.json({ ...run, counts: Object.fromEntries((counts.rows as any[]).map((r) => [r.status, r.n])) });
});

app.get('/applicants/:id/admit-card', async (req, res) => {
  if (!canSeeApplicant(req.principal, req.params.id)) throw new HttpError(403, 'forbidden');
  res.json(await cardStatus(req.params.id));
});

// Public and unauthenticated: the token is random, not derivable from the application number.
// Valid only if GENERATED, the applicant's latest version, and the centre is still ACTIVE.
app.get('/verify/admit-card/:token', async (req, res) => {
  const r = await db.execute(sql`
    select c.status, c.version, k.application_no, ce.code as centre, ce.status as centre_status, sh.label as shift,
           (select max(version) from allocation.admit_cards x where x.applicant_id = c.applicant_id) as latest
    from allocation.admit_cards c
    join allocation.candidates k on k.id = c.applicant_id
    join allocation.seat_assignments sa on sa.id = c.assignment_id
    join allocation.centres ce on ce.id = sa.centre_id
    join allocation.shifts sh on sh.id = sa.shift_id
    where c.qr_token = ${req.params.token}`);
  const c = r.rows[0] as any;
  if (!c) return void res.status(404).json({ valid: false, reason: 'unknown card' });
  const valid = c.status === 'GENERATED' && c.version === c.latest && c.centre_status === 'ACTIVE';
  res.json({
    valid,
    reason: valid ? undefined : c.status === 'REVOKED' ? 'replaced or withdrawn' : c.status === 'QUEUED' ? 'not issued yet' : 'superseded',
    applicationNo: c.application_no,
    cardVersion: c.version,
    latestVersion: c.latest,
    centre: c.centre,
    shift: c.shift,
  });
});

app.post('/_test/admit-cards/backlog', testOnly, requireRole('admin'), async (req, res) => {
  res.status(202).json(await rerenderCards({ limit: req.body?.limit, exclude: req.body?.exclude, only: req.body?.applicantIds }));
});

app.post('/admin/centres/:code/cancel', requireRole('admin'), async (req, res) => {
  res.json(await cancelCentre(String(req.params.code), String(req.body?.reason ?? ''), req.principal!.sub));
});

// Read-only checks; keys map to the numbered invariants in the brief.
app.get('/_audit/invariants', requireRole('admin'), async (_req, res) => {
  const q = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows as any[];
  const overfilled = await q(sql`
    select sa.centre_id as "centreId", sa.shift_id as "shiftId", count(*)::int as assigned,
           (select count(*) from allocation.seats s where s.centre_id = sa.centre_id and s.shift_id = sa.shift_id)::int as seats
    from allocation.seat_assignments sa where sa.status = 'ACTIVE'
    group by 1,2 having count(*) > (select count(*) from allocation.seats s where s.centre_id = sa.centre_id and s.shift_id = sa.shift_id)`);
  const multiSeat = await q(sql`select applicant_id as "applicantId" from allocation.seat_assignments where status='ACTIVE' group by 1 having count(*) > 1`);
  const seatShared = await q(sql`select seat_id as "seatId" from allocation.seat_assignments where status='ACTIVE' group by 1 having count(*) > 1`);
  const accessMissed = await q(sql`
    select k.id as "applicantId" from allocation.candidates k join allocation.seat_assignments sa on sa.applicant_id = k.id and sa.status='ACTIVE'
    join allocation.seats s on s.id = sa.seat_id where (k.pwd or k.needs_scribe) and not s.ground_floor`);
  const committed = await q(sql`select id from allocation.allocation_runs where kind='COMMIT' and status='DONE'`);
  const unseated = committed.length
    ? await q(sql`
        select k.id as "applicantId" from allocation.candidates k
        where not exists (select 1 from allocation.seat_assignments sa where sa.applicant_id = k.id and sa.status='ACTIVE')
          and not exists (select 1 from allocation.unallocated u where u.applicant_id = k.id)`)
    : [];
  const doneRunsWithGaps = await q(sql`
    select r.id from allocation.card_runs r where r.status = 'DONE'
      and exists (select 1 from allocation.admit_cards c where c.run_id = r.id and c.status = 'QUEUED')`);
  const multiLive = await q(sql`select applicant_id as "applicantId" from allocation.admit_cards where status <> 'REVOKED' group by 1 having count(*) > 1`);
  const cardMissing = await q(sql`
    select sa.applicant_id as "applicantId" from allocation.seat_assignments sa
    where sa.status = 'ACTIVE' and exists (select 1 from allocation.card_runs where status = 'DONE')
      and not exists (select 1 from allocation.admit_cards c where c.applicant_id = sa.applicant_id and c.status <> 'REVOKED')`);
  const verifyMismatch = await q(sql`select id from allocation.allocation_runs where kind='VERIFY' and status='DONE' and (detail->>'matches') = 'false'`);
  const seatedAtCancelled = await q(sql`
    select sa.applicant_id as "applicantId" from allocation.seat_assignments sa join allocation.centres c on c.id = sa.centre_id
    where sa.status = 'ACTIVE' and c.status = 'CANCELLED'`);
  const cardForOldSeat = await q(sql`
    select c.applicant_id as "applicantId" from allocation.admit_cards c join allocation.seat_assignments sa on sa.id = c.assignment_id
    where c.status <> 'REVOKED' and sa.status <> 'ACTIVE'`);
  // Brief: every admit card carries a photo. A generated card must record the photo version it printed.
  const blockedCards = await q(sql`select applicant_id as "applicantId" from allocation.admit_cards where status = 'BLOCKED_NO_PHOTO'`);
  const cardWithoutPhoto = await q(sql`
    select applicant_id as "applicantId" from allocation.admit_cards where status = 'GENERATED' and coalesce(photo_version, 0) < 1`);
  const check = (rows: any[]) => ({ ok: rows.length === 0, violations: rows.slice(0, 20), count: rows.length });
  res.json({
    inv2_noCentreShiftOverfilled: check(overfilled),
    inv3_oneSeatPerCandidate: check(multiSeat),
    inv3_oneCandidatePerSeat: check(seatShared),
    inv3_everyCandidateSeatedOrReported: check(unseated),
    inv3_reRunsMatch: check(verifyMismatch),
    accessibilityMet: check(accessMissed),
    cards_noGapsInFinishedRuns: check(doneRunsWithGaps),
    cards_oneLiveCardPerCandidate: check(multiLive),
    cards_everySeatedCandidateHasCard: check(cardMissing),
    nobodySeatedAtCancelledCentre: check(seatedAtCancelled),
    liveCardMatchesCurrentSeat: check(cardForOldSeat),
    cards_everyCardHasPhoto: check(cardWithoutPhoto),
    cards_noneBlockedWithoutPhoto: check(blockedCards),
  });
});

startOutboxRelay(db, SCHEMA);
listen(app);
