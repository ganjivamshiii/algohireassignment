import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { clock, HttpError, logger, raiseAlert } from '@ph/common';
import { enqueueUrgentCard, reissueCard } from './cards';
import { db } from './db';
import { latestSnapshot } from './runs';

/**
 * Centre cancellation (scenario 3).
 *
 * When a centre becomes unusable after seats and admit cards were issued, everyone seated
 * there is moved, their old card is revoked, a new card is generated with urgent priority,
 * and the reissue event makes notifications send exactly one message per candidate.
 *
 * Design choices:
 * - The whole move (cancel centre, retire old seats, take new seats, revoke cards, queue new
 *   cards, record the run) is ONE transaction: a crash leaves either nothing or everything.
 * - Idempotent per centre: cancelling an already-cancelled centre returns the original run,
 *   so a retried request or a double click cannot relocate anyone twice.
 * - Same policy as the main allocation, applied to the small affected group: accessibility
 *   candidates first and only to ground-floor seats; then earliest applicant first.
 * - The candidate keeps their shift (their exam time) wherever possible; distance is the
 *   lesser evil. Search order: same district → the candidate's own preferences → any district
 *   with the most free seats. Anyone still unplaced is recorded in `unallocated` and alerted.
 */

export interface RelocCandidate {
  applicantId: string;
  shift: number;
  district: number;
  prefs: number[];
  needsGround: boolean;
  appliedAt: number;
}

export interface FreeSeat {
  id: number;
  centreId: string;
  centreCode: string;
  district: number;
  shift: number;
  seatNo: number;
  ground: boolean;
}

export interface Move {
  applicantId: string;
  seat: FreeSeat;
  preferenceRank: number;
}

/** Pure and deterministic: same inputs → same moves, so the plan can be unit-tested and re-derived. */
export function planRelocation(candidates: RelocCandidate[], freeSeats: FreeSeat[]) {
  const order = [...candidates].sort(
    (a, b) => Number(b.needsGround) - Number(a.needsGround) || a.appliedAt - b.appliedAt || a.applicantId.localeCompare(b.applicantId),
  );
  const seats = [...freeSeats].sort((a, b) => a.centreCode.localeCompare(b.centreCode) || a.seatNo - b.seatNo || a.shift - b.shift);
  const taken = new Set<number>();
  const freeIn = (district: number, shift: number) => seats.filter((s) => !taken.has(s.id) && s.district === district && s.shift === shift).length;

  const pick = (c: RelocCandidate, district: number) => {
    const pool = seats.filter((s) => !taken.has(s.id) && s.district === district && s.shift === c.shift);
    // Ground seats are scarce: accessibility candidates may only use them, others take upper floors first.
    if (c.needsGround) return pool.find((s) => s.ground);
    return pool.find((s) => !s.ground) ?? pool.find((s) => s.ground);
  };

  const moves: Move[] = [];
  const unplaced: { applicantId: string; reason: string }[] = [];
  const districts = [...new Set(seats.map((s) => s.district))].sort((a, b) => a - b);
  for (const c of order) {
    const tried = [c.district, ...c.prefs.filter((d) => d !== c.district)];
    let seat: FreeSeat | undefined;
    for (const d of tried) if ((seat = pick(c, d))) break;
    if (!seat) {
      const rest = districts.filter((d) => !tried.includes(d)).sort((a, b) => freeIn(b, c.shift) - freeIn(a, c.shift) || a - b);
      for (const d of rest) if ((seat = pick(c, d))) break;
    }
    if (!seat) {
      unplaced.push({ applicantId: c.applicantId, reason: c.needsGround ? 'no ground-floor seat left in this shift' : 'no seat left in this shift' });
      continue;
    }
    taken.add(seat.id);
    const rank = c.prefs.indexOf(seat.district);
    moves.push({ applicantId: c.applicantId, seat, preferenceRank: rank >= 0 ? rank + 1 : 0 });
  }
  return { moves, unplaced };
}

export async function cancelCentre(code: string, reason: string, by: string) {
  if (!reason.trim()) throw new HttpError(400, 'a reason is required to cancel a centre');
  const snap = await latestSnapshot();
  if (!snap) throw new HttpError(409, 'no registration snapshot imported yet');

  const result = await db.transaction(async (tx) => {
    const [centre] = (await tx.execute(sql`select id, code, district_id, status from allocation.centres where code = ${code} for update`)).rows as any[];
    if (!centre) throw new HttpError(404, `no centre ${code}`);
    if (centre.status === 'CANCELLED') {
      const [prev] = (await tx.execute(sql`
        select id, assigned, unallocated from allocation.allocation_runs where kind = 'RELOCATE' and detail->>'centreCode' = ${code}`)).rows as any[];
      return { runId: prev?.id as string, alreadyCancelled: true, moved: prev?.assigned ?? 0, unplaced: prev?.unallocated ?? 0, cardIds: [] as string[] };
    }
    const now = await clock.now();
    await tx.execute(sql`update allocation.centres set status = 'CANCELLED', cancelled_at = ${now} where id = ${centre.id}`);

    const affected = (await tx.execute(sql`
      select sa.id as assignment_id, sa.applicant_id, sa.shift_id, k.district_prefs, (k.pwd or k.needs_scribe) as needs_ground,
             extract(epoch from k.applied_at) * 1000 as applied
      from allocation.seat_assignments sa join allocation.candidates k on k.applicant_id = sa.applicant_id
      where sa.centre_id = ${centre.id} and sa.status = 'ACTIVE'
      for update of sa`)).rows as any[];

    // Free = seat in an ACTIVE centre with no ACTIVE assignment. Locking the seat rows stops a
    // concurrent relocation (another centre cancelled at the same time) from taking the same seat.
    const free = (await tx.execute(sql`
      select s.id, s.centre_id, c.code, c.district_id, s.shift_id, s.seat_no, s.ground_floor
      from allocation.seats s join allocation.centres c on c.id = s.centre_id
      where c.status = 'ACTIVE'
        and not exists (select 1 from allocation.seat_assignments sa where sa.seat_id = s.id and sa.status = 'ACTIVE')
      for update of s`)).rows as any[];

    const plan = planRelocation(
      affected.map((a) => ({
        applicantId: a.applicant_id,
        shift: a.shift_id,
        district: centre.district_id,
        prefs: a.district_prefs,
        needsGround: a.needs_ground,
        appliedAt: Number(a.applied),
      })),
      free.map((s) => ({ id: Number(s.id), centreId: s.centre_id, centreCode: s.code, district: s.district_id, shift: s.shift_id, seatNo: s.seat_no, ground: s.ground_floor })),
    );

    const runId = randomUUID();
    await tx.execute(sql`
      insert into allocation.allocation_runs (id, kind, snapshot_id, status, assigned, unallocated, outside_preference, detail, created_at, finished_at)
      values (${runId}, 'RELOCATE', ${snap.snapshotId}, 'DONE', ${plan.moves.length}, ${plan.unplaced.length},
              ${plan.moves.filter((m) => m.preferenceRank === 0).length},
              ${JSON.stringify({ centreCode: code, reason, by, affected: affected.length })}::jsonb, ${now}, ${now})`);

    // Retire the old seat first: the partial unique index allows only one ACTIVE seat per applicant.
    await tx.execute(sql`update allocation.seat_assignments set status = 'RELOCATED' where centre_id = ${centre.id} and status = 'ACTIVE'`);
    if (plan.moves.length) {
      const m = plan.moves;
      await tx.execute(sql`
        insert into allocation.seat_assignments (id, applicant_id, seat_id, centre_id, shift_id, run_id, preference_rank, status, created_at)
        select gen_random_uuid(), a, s, c, sh, ${runId}, r, 'ACTIVE', ${now}
        from unnest(${sql.param(m.map((x) => x.applicantId))}::uuid[], ${sql.param(m.map((x) => x.seat.id))}::bigint[],
                    ${sql.param(m.map((x) => x.seat.centreId))}::uuid[], ${sql.param(m.map((x) => x.seat.shift))}::smallint[],
                    ${sql.param(m.map((x) => x.preferenceRank))}::smallint[]) as t(a, s, c, sh, r)`);
    }
    for (const u of plan.unplaced) {
      await tx.execute(sql`insert into allocation.unallocated (run_id, applicant_id, reason) values (${runId}, ${u.applicantId}, ${u.reason})`);
    }

    const cardIds: string[] = [];
    for (const mv of plan.moves) {
      const id = await reissueCard(tx, mv.applicantId, `centre ${code} cancelled: ${reason}`);
      if (id) cardIds.push(id);
    }
    // Unplaced candidates must not keep a card for a centre that no longer exists.
    for (const u of plan.unplaced) {
      await tx.execute(sql`
        update allocation.admit_cards set status = 'REVOKED', revoked_at = ${now}, revoke_reason = ${`centre ${code} cancelled; no seat available`}
        where applicant_id = ${u.applicantId} and status <> 'REVOKED'`);
    }
    return { runId, alreadyCancelled: false, moved: plan.moves.length, unplaced: plan.unplaced.length, cardIds };
  });

  // Enqueue only after commit so a worker can never pick up a card row that might still roll back.
  for (const id of result.cardIds) await enqueueUrgentCard(id);
  if (result.unplaced > 0) await raiseAlert('allocation.relocation_unplaced', `${result.unplaced} candidates from ${code} could not be relocated`, { runId: result.runId });
  logger.info({ centre: code, moved: result.moved, unplaced: result.unplaced }, 'centre cancelled and candidates relocated');
  const { cardIds, ...summary } = result;
  return { ...summary, cardsQueued: cardIds.length };
}
