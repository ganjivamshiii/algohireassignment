import { createHash, randomUUID } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { clock, emit, EVENT_TYPES, HttpError, getQueue, logger, raiseAlert, type AllocationCommittedV1 } from '@ph/common';
import { allocate, resultHash, type AllocCandidate, type AllocSeat } from './allocate';
import { ALLOCATION_QUEUE, db, pool } from './db';
import { allocationRuns, outbox, snapshotsImported } from './schema';

/**
 * Allocation run lifecycle. A COMMIT run computes and persists seat assignments
 * for a registration snapshot (exactly one per snapshot); a VERIFY run recomputes
 * from the same inputs and only compares hashes, as an audit of determinism and
 * of whether centre/seat data changed since the commit.
 */

export async function latestSnapshot() {
  const [s] = await db.select().from(snapshotsImported).orderBy(desc(snapshotsImported.importedAt)).limit(1);
  return s;
}

/**
 * Records a QUEUED run and enqueues it. A second COMMIT for the same snapshot is
 * rejected by a partial unique index (23505) and surfaced as 409 with the
 * existing run id, so double-clicking "allocate" can never seat people twice.
 */
export async function requestRun(kind: 'COMMIT' | 'VERIFY') {
  const snap = await latestSnapshot();
  if (!snap) throw new HttpError(409, 'no registration snapshot imported yet');
  const id = randomUUID();
  try {
    await db.insert(allocationRuns).values({ id, kind, snapshotId: snap.snapshotId, status: 'QUEUED', createdAt: await clock.now() });
  } catch (e: any) {
    if (e?.cause?.code === '23505' || e?.code === '23505') {
      const [existing] = await db
        .select()
        .from(allocationRuns)
        .where(sql`snapshot_id = ${snap.snapshotId} and kind = 'COMMIT' and status <> 'FAILED'`);
      throw new HttpError(409, 'allocation already committed for this snapshot', { error: 'already_committed', runId: existing?.id });
    }
    throw e;
  }
  await getQueue(ALLOCATION_QUEUE).add('run', { runId: id }, { jobId: `alloc-${id}` });
  return id;
}

/** Raw pg for speed on large snapshots. Only ACTIVE centres contribute seats. */
async function loadInputs(snapshotId: string) {
  const c = await pool.query(
    `select applicant_id, extract(epoch from applied_at) * 1000 as applied, district_prefs, pwd, needs_scribe
     from allocation.candidates where snapshot_id = $1`,
    [snapshotId],
  );
  const candidates: AllocCandidate[] = c.rows.map((r) => ({
    id: r.applicant_id,
    appliedAt: Number(r.applied),
    prefs: r.district_prefs,
    needsGround: r.pwd || r.needs_scribe,
  }));
  const s = await pool.query(
    `select s.id, s.centre_id, c.code, c.district_id, s.shift_id, s.seat_no, s.ground_floor
     from allocation.seats s join allocation.centres c on c.id = s.centre_id
     where c.status = 'ACTIVE'`,
  );
  const seats: AllocSeat[] = s.rows.map((r) => ({
    id: Number(r.id),
    centreId: r.centre_id,
    centreCode: r.code,
    district: r.district_id,
    shift: r.shift_id,
    seatNo: r.seat_no,
    ground: r.ground_floor,
  }));
  return { candidates, seats };
}

/** Hash of everything the algorithm reads (snapshot + seat layout) so VERIFY can tell "inputs changed" from "algorithm diverged". */
function inputFingerprint(snapshotSha: string, seats: AllocSeat[]) {
  const layout = seats.map((s) => `${s.centreCode}:${s.shift}:${s.seatNo}:${s.ground ? 1 : 0}`).sort();
  return createHash('sha256').update(snapshotSha).update('\n').update(layout.join('\n')).digest('hex');
}

/**
 * Worker entry point for a run. Safe to retry: a DONE run returns immediately,
 * and a COMMIT writes all assignments, unallocated rows, the DONE status and the
 * AllocationCommitted outbox event in ONE transaction, so a crash mid-run leaves
 * nothing behind and the retry starts clean. Computation happens before the tx
 * so the write lock window is just the bulk inserts.
 */
export async function executeRun(runId: string) {
  const [run] = await db.select().from(allocationRuns).where(eq(allocationRuns.id, runId));
  if (!run) throw new Error(`run ${runId} not found`);
  if (run.status === 'DONE') return { runId, status: 'DONE', reused: true };
  await db.update(allocationRuns).set({ status: 'RUNNING' }).where(eq(allocationRuns.id, runId));

  const [snap] = await db.select().from(snapshotsImported).where(eq(snapshotsImported.snapshotId, run.snapshotId));
  const t0 = Date.now();
  const { candidates, seats } = await loadInputs(run.snapshotId);
  const inputHash = inputFingerprint(snap!.sha256, seats);
  const result = allocate(candidates, seats);
  const hash = resultHash(
    result.assignments.map((a) => ({ applicantId: a.applicantId, centreCode: a.seat.centreCode, shift: a.seat.shift, seatNo: a.seat.seatNo })),
  );
  const outside = result.assignments.filter((a) => a.outsidePreference).length;
  logger.info({ runId, kind: run.kind, candidates: candidates.length, seats: seats.length, ms: Date.now() - t0 }, 'allocation computed');

  if (run.kind === 'VERIFY') {
    const [committed] = await db
      .select()
      .from(allocationRuns)
      .where(sql`snapshot_id = ${run.snapshotId} and kind = 'COMMIT' and status = 'DONE'`);
    const matches = committed ? committed.resultHash === hash && committed.inputHash === inputHash : null;
    await db
      .update(allocationRuns)
      .set({
        status: 'DONE',
        inputHash,
        resultHash: hash,
        assigned: result.assignments.length,
        unallocated: result.unallocated.length,
        outsidePreference: outside,
        detail: { comparedWith: committed?.id ?? null, matches, inputChanged: committed ? committed.inputHash !== inputHash : null },
        finishedAt: await clock.now(),
      })
      .where(eq(allocationRuns.id, runId));
    if (matches === false) await raiseAlert('allocation.verify_mismatch', `verify run ${runId} differs from committed run ${committed?.id}`);
    return { runId, matches };
  }

  const now = await clock.now();
  await db.transaction(async (tx) => {
    // unnest() over parallel arrays = one round-trip per 10k rows instead of one per row.
    const BATCH = 10_000;
    for (let i = 0; i < result.assignments.length; i += BATCH) {
      const part = result.assignments.slice(i, i + BATCH);
      await tx.execute(sql`
        insert into allocation.seat_assignments (id, applicant_id, seat_id, centre_id, shift_id, run_id, preference_rank, status, created_at)
        select gen_random_uuid(), a, s, c, sh, ${runId}, r, 'ACTIVE', ${now}
        from unnest(${sql.param(part.map((x) => x.applicantId))}::uuid[], ${sql.param(part.map((x) => x.seat.id))}::bigint[],
                    ${sql.param(part.map((x) => x.seat.centreId))}::uuid[], ${sql.param(part.map((x) => x.seat.shift))}::smallint[],
                    ${sql.param(part.map((x) => x.preferenceRank))}::smallint[]) as t(a, s, c, sh, r)`);
    }
    for (let i = 0; i < result.unallocated.length; i += BATCH) {
      const part = result.unallocated.slice(i, i + BATCH);
      await tx.execute(sql`
        insert into allocation.unallocated (run_id, applicant_id, reason)
        select ${runId}, a, r from unnest(${sql.param(part.map((x) => x.applicantId))}::uuid[], ${sql.param(part.map((x) => x.reason))}::text[]) as t(a, r)`);
    }
    await tx
      .update(allocationRuns)
      .set({
        status: 'DONE',
        inputHash,
        resultHash: hash,
        assigned: result.assignments.length,
        unallocated: result.unallocated.length,
        outsidePreference: outside,
        finishedAt: now,
      })
      .where(eq(allocationRuns.id, runId));
    await emit<AllocationCommittedV1>(tx, outbox, {
      type: EVENT_TYPES.AllocationCommitted,
      version: 1,
      aggregateId: runId,
      payload: { runId, snapshotId: run.snapshotId, resultHash: hash, assigned: result.assignments.length, unallocated: result.unallocated.length },
    });
  });
  if (result.unallocated.length > 0) {
    await raiseAlert('allocation.unallocated', `${result.unallocated.length} candidates could not be seated`, {
      runId,
      sample: result.unallocated.slice(0, 10),
    });
  }
  return { runId, assigned: result.assignments.length, unallocated: result.unallocated.length, resultHash: hash };
}
