import { sql } from 'drizzle-orm';
import { logger, rng, seededUuid, storage } from '@ph/common';
import { config, db, pool } from './db';
import { photoFileFor, photoPath } from './files';
import { placeholderPhoto } from './photo';

const FIRST = ['Aarav', 'Vihaan', 'Ananya', 'Diya', 'Arjun', 'Kavya', 'Rohan', 'Meera', 'Sai', 'Lakshmi', 'Ravi', 'Priya', 'Kiran', 'Divya', 'Manoj', 'Sneha', 'Venkat', 'Pooja', 'Rahul', 'Swathi'];
const LAST = ['Reddy', 'Rao', 'Sharma', 'Naidu', 'Kumar', 'Iyer', 'Patel', 'Gupta', 'Varma', 'Das', 'Singh', 'Nair', 'Joshi', 'Menon', 'Chowdary'];

// Every applicant gets a first photo (no photo = incomplete, no admit card), uploaded before the row insert
// so a row never points at a missing object.
export async function seedApplicants(count: number, seed: number) {
  const existing = (await db.execute(sql`select count(*)::int as n from registration.applicants`)).rows[0] as { n: number };
  if (existing.n > 0) {
    logger.info({ existing: existing.n }, 'applicants already seeded');
    return;
  }
  const r = rng(seed);
  const start = Date.parse('2026-09-01T04:30:00Z');
  const BATCH = 5000;
  for (let off = 0; off < count; off += BATCH) {
    const cols = {
      id: [] as string[], no: [] as string[], name: [] as string[], dob: [] as string[], phone: [] as string[],
      email: [] as string[], p1: [] as number[], p2: [] as number[], p3: [] as number[], pwd: [] as boolean[], scribe: [] as boolean[],
      waiver: [] as boolean[], fee: [] as string[], applied: [] as string[], photo: [] as string[], image: [] as Buffer[],
    };
    const pay = { id: [] as string[], applicant: [] as string[], at: [] as string[] };
    for (let i = off; i < Math.min(count, off + BATCH); i++) {
      const n = i + 1;
      const id = seededUuid(0xa1, n);
      const pwd = r.chance(0.02);
      const waiver = r.chance(0.08);
      const paid = !waiver && r.chance(0.96);
      const appliedAt = new Date(start + Math.floor(r.next() * 30 * 24 * 3600) * 1000).toISOString();
      cols.id.push(id);
      cols.no.push(`PH${String(n).padStart(7, '0')}`);
      cols.name.push(`${r.pick(FIRST)} ${r.pick(LAST)}`);
      cols.dob.push(`${r.int(1986, 2004)}-${String(r.int(1, 12)).padStart(2, '0')}-${String(r.int(1, 28)).padStart(2, '0')}`);
      cols.phone.push(`9${String(r.int(0, 999_999_999)).padStart(9, '0')}`);
      cols.email.push(`candidate${n}@example.test`);
      const [d1, d2, d3] = r.sample(Array.from({ length: 30 }, (_, k) => k + 1), 3);
      cols.p1.push(d1!);
      cols.p2.push(d2!);
      cols.p3.push(d3!);
      cols.pwd.push(pwd);
      cols.scribe.push(pwd && r.chance(0.3));
      cols.waiver.push(waiver);
      cols.fee.push(waiver ? 'WAIVED' : paid ? 'PAID' : 'UNPAID');
      cols.applied.push(appliedAt);
      const image = placeholderPhoto(cols.no[cols.no.length - 1]!);
      cols.image.push(image);
      cols.photo.push(photoFileFor(id, image, 'png'));
      if (paid) {
        pay.id.push(seededUuid(0xb2, n));
        pay.applicant.push(id);
        pay.at.push(appliedAt);
      }
    }
    await uploadPhotos(cols.photo.map(photoPath), cols.image);
    await pool.query(
      `insert into registration.applicants
         (id, application_no, name, dob, phone, email, district_prefs, pwd, needs_scribe, fee_waiver, fee_status, applied_at, photo_file, photo_version)
       select id, no, name, dob, phone, email, array[p1, p2, p3], pwd, scribe, waiver, fee, applied, photo, 1
       from unnest($1::uuid[], $2::text[], $3::text[], $4::date[], $5::text[], $6::text[], $7::smallint[], $8::smallint[],
                   $9::smallint[], $10::bool[], $11::bool[], $12::bool[], $13::text[], $14::timestamptz[], $15::text[])
         as t(id, no, name, dob, phone, email, p1, p2, p3, pwd, scribe, waiver, fee, applied, photo)`,
      [cols.id, cols.no, cols.name, cols.dob, cols.phone, cols.email, cols.p1, cols.p2, cols.p3, cols.pwd, cols.scribe, cols.waiver, cols.fee, cols.applied, cols.photo],
    );
    if (pay.id.length) {
      await pool.query(
        `insert into registration.payments (id, applicant_id, purpose, amount, status, gateway_txn_id, opened_at, status_changed_at)
         select id, applicant, 'EXAM_FEE', $4, 'SUCCESS', 'seed-' || id, at, at
         from unnest($1::uuid[], $2::uuid[], $3::timestamptz[]) as t(id, applicant, at)`,
        [pay.id, pay.applicant, pay.at, config.examFee],
      );
    }
  }
  await db.execute(sql`select setval('registration.application_no_seq', ${count + 1})`);
  logger.info({ count }, 'applicants seeded');
}

// 32 in flight: fast enough for 20k small PNGs without flooding MinIO.
async function uploadPhotos(keys: string[], images: Buffer[]) {
  let next = 0;
  await Promise.all(Array.from({ length: 32 }, async () => {
    while (next < keys.length) {
      const i = next++;
      await storage.put(keys[i]!, images[i]!, 'image/png');
    }
  }));
}
