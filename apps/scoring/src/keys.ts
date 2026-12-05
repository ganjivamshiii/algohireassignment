import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { clock, HttpError, OPTIONS, QUESTIONS, rng, type Tx } from '@ph/common';
import { db, SHIFTS } from './db';
import { answerKeyItems, answerKeys } from './schema';
import type { KeyItem } from './score';

/**
 * Answer keys per shift. Keys are immutable and versioned: every change
 * (objection outcome, final publication) inserts a new version, so any past
 * score can be reproduced from the key version it was computed with.
 */

// Safe to cache forever per process because a key id's items never change.
const itemCache = new Map<string, KeyItem[]>();

export async function keyItems(keyId: string): Promise<KeyItem[]> {
  const hit = itemCache.get(keyId);
  if (hit) return hit;
  const rows = await db.select().from(answerKeyItems).where(eq(answerKeyItems.keyId, keyId)).orderBy(answerKeyItems.q);
  const items = rows.map((r) => ({ q: r.q, accepted: r.accepted, dropped: r.dropped }));
  if (items.length !== QUESTIONS) throw new Error(`key ${keyId} incomplete`);
  itemCache.set(keyId, items);
  return items;
}

/** Highest version for the shift; accepts a tx so callers can read it under their own lock. */
export async function latestKey(shiftId: number, tx: Tx | typeof db = db) {
  const [k] = await tx.select().from(answerKeys).where(eq(answerKeys.shiftId, shiftId)).orderBy(desc(answerKeys.version)).limit(1);
  return k;
}

export async function keyVersion(shiftId: number, version: number) {
  const [k] = await db.select().from(answerKeys).where(and(eq(answerKeys.shiftId, shiftId), eq(answerKeys.version, version)));
  return k;
}

export interface KeyChange {
  q: number;
  accepted?: string[];
  dropped?: boolean;
}

/** Writes a full key version (header + all items) inside the caller's tx. */
export async function insertKey(tx: Tx, shiftId: number, version: number, status: string, reason: string, items: KeyItem[]) {
  const id = randomUUID();
  await tx.insert(answerKeys).values({ id, shiftId, version, status, reason, createdAt: await clock.now() });
  await tx.insert(answerKeyItems).values(items.map((i) => ({ keyId: id, q: i.q, accepted: i.accepted, dropped: i.dropped })));
  return id;
}

/**
 * Turns every shift's current key into a FINAL version with the given changes
 * applied. All shifts succeed or none do. The advisory lock serialises
 * concurrent publish requests (one_final_key_per_shift is the DB backstop); once
 * FINAL exists, objections are closed (see objections.ts).
 */
export async function publishFinalKeys(changes: Record<string, KeyChange[]>, reason: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(4242)`);
    const created: { shiftId: number; keyId: string; version: number }[] = [];
    for (const shiftId of SHIFTS) {
      const cur = await latestKey(shiftId, tx);
      if (!cur) throw new HttpError(409, `no key for shift ${shiftId}`);
      if (cur.status === 'FINAL') throw new HttpError(409, `shift ${shiftId} already has a final key`);
      const items = (await keyItems(cur.id)).map((i) => ({ ...i }));
      for (const c of changes[String(shiftId)] ?? []) {
        const it = items[c.q - 1];
        if (!it) throw new HttpError(400, `bad question ${c.q}`);
        if (c.accepted) {
          if (!c.accepted.length || c.accepted.some((a) => !OPTIONS.includes(a as any))) throw new HttpError(400, `bad answer for q${c.q}`);
          it.accepted = c.accepted;
        }
        if (c.dropped !== undefined) it.dropped = c.dropped;
      }
      const keyId = await insertKey(tx, shiftId, cur.version + 1, 'FINAL', reason, items);
      created.push({ shiftId, keyId, version: cur.version + 1 });
    }
    return created;
  });
}

/** Seeds a deterministic provisional (v1) key per shift; no-op if any keys exist. */
export async function seedKeys(seed: number) {
  const n = (await db.execute(sql`select count(*)::int as n from scoring.answer_keys`)).rows[0] as { n: number };
  if (n.n > 0) return;
  const r = rng(seed + 7);
  await db.transaction(async (tx) => {
    for (const shiftId of SHIFTS) {
      const items = Array.from({ length: QUESTIONS }, (_, i) => ({ q: i + 1, accepted: [r.pick(OPTIONS)], dropped: false }));
      await insertKey(tx, shiftId, 1, 'PROVISIONAL', 'provisional key', items);
    }
  });
}
