import { sql } from 'drizzle-orm';
import { logger, rng, seededUuid } from '@ph/common';
import { db, DISTRICTS, pool } from './db';

export async function seedCentres(perDistrict: number, seed: number) {
  const existing = (await db.execute(sql`select count(*)::int as n from allocation.centres`)).rows[0] as { n: number };
  if (existing.n > 0) {
    logger.info({ existing: existing.n }, 'centres already seeded');
    return;
  }
  await pool.query(`
    insert into allocation.shifts (id, label, starts_at) values
      (1, 'Day 1, Shift 1 (09:30-12:00)', '2027-01-16T04:00:00Z'),
      (2, 'Day 1, Shift 2 (14:30-17:00)', '2027-01-16T09:00:00Z'),
      (3, 'Day 2, Shift 1 (09:30-12:00)', '2027-01-17T04:00:00Z')`);
  const r = rng(seed + 1);
  const ids: string[] = [], codes: string[] = [], districts: number[] = [], names: string[] = [], addrs: string[] = [], caps: number[] = [];
  let n = 0;
  for (let d = 1; d <= DISTRICTS.length; d++) {
    for (let c = 1; c <= perDistrict; c++) {
      n++;
      ids.push(seededUuid(0xc3, n));
      codes.push(`D${String(d).padStart(2, '0')}C${String(c).padStart(2, '0')}`);
      districts.push(d);
      names.push(`Govt. Degree College No. ${c}, ${DISTRICTS[d - 1]}`);
      addrs.push(`${r.int(1, 200)} College Road, ${DISTRICTS[d - 1]}`);
      caps.push(r.int(4, 24) * 50);
    }
  }
  await pool.query(
    `insert into allocation.centres (id, code, district_id, name, address)
     select * from unnest($1::uuid[], $2::text[], $3::smallint[], $4::text[], $5::text[])`,
    [ids, codes, districts, names, addrs],
  );
  await pool.query(
    `insert into allocation.seats (centre_id, shift_id, seat_no, ground_floor)
     select c.id, sh.id, g.n, g.n <= ceil(cap.capacity * 0.12)
     from unnest($1::uuid[], $2::int[]) as cap(centre_id, capacity)
     join allocation.centres c on c.id = cap.centre_id
     cross join allocation.shifts sh
     cross join lateral generate_series(1, cap.capacity) as g(n)
     order by c.code, sh.id, g.n`,
    [ids, caps],
  );
  const total = caps.reduce((a, b) => a + b, 0) * 3;
  logger.info({ centres: ids.length, seats: total }, 'centres and seats seeded');
}
