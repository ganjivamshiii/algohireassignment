// Scenario 19: a real-size photo goes through nginx like a browser's would; a retry, an oversize file and a fake are handled.
import { storage } from '@ph/common';
import { call, sleep, urls, waitFor } from '../client';
import { noisePng } from '../png';
import { expectEq, type Report } from '../report';

type Ctx = { seed: number; admin: string };

const viaWeb = (service: string, path: string) => `${urls.web}/api/${service}${path}`;

export async function scenario19(r: Report, ctx: Ctx) {
  const people = (await call('GET', `${urls.registration}/admin/applicants?feeStatus=SETTLED&limit=1500`, { token: ctx.admin })).body as any[];
  let who: any;
  let before: any;
  for (const p of people.slice(1000)) {
    before = (await call('GET', `${urls.allocation}/applicants/${p.id}/admit-card`, { token: ctx.admin })).body;
    if (before.state === 'READY') {
      who = p;
      break;
    }
  }
  if (!who) return r.check('found a candidate holding a ready admit card', false);
  const startVersion = (await call('GET', `${urls.registration}/applicants/${who.id}`, { token: ctx.admin })).body.photoVersion as number;

  const login = await call('POST', viaWeb('registration', '/auth/login'), { body: { applicationNo: who.applicationNo, dob: who.dob } });
  expectEq(r, 'candidate logs in through the web front door', login.status, 200);
  const token = login.body.token as string;
  const upload = (bytes: Buffer, contentType = 'image/png') =>
    call('POST', viaWeb('registration', `/applicants/${who.id}/photo`), { token, body: { imageBase64: bytes.toString('base64'), contentType }, timeoutMs: 60_000 });

  const photo = noisePng(640, 800);
  r.step(`candidate ${who.applicationNo} uploads a ${(photo.length / 1048576).toFixed(2)} MB photo (${((photo.length * 4) / 3 / 1048576).toFixed(2)} MB as base64)`);
  const first = await upload(photo);
  expectEq(r, 'real-size photo accepted through nginx (no 413)', first.status, 200);
  expectEq(r, 'photo version moved on by one', first.body.photoVersion, startVersion + 1);
  r.check('photo stored as <uuid>.png (the folder is added by code, not stored)', /^[0-9a-f-]{36}\.png$/.test(first.body.photoFile ?? ''), first.body.photoFile);

  const retry = await upload(photo);
  expectEq(r, 'the same photo sent again is accepted', retry.status, 200);
  expectEq(r, 'a retry lands on the same file', retry.body.photoFile, first.body.photoFile);
  expectEq(r, 'a retry does not create a new version', retry.body.photoVersion, first.body.photoVersion);

  const big = await upload(noisePng(1000, 1000));
  expectEq(r, 'a 2.9 MB photo is refused by the API with a clear 400', big.status, 400);
  r.check('the refusal says what the limit is', String(big.body?.error ?? big.body?.message ?? JSON.stringify(big.body)).includes('2 MB'), big.body);

  const fake = await upload(Buffer.from('%PDF-1.7 this is not an image, just a renamed document'));
  expectEq(r, 'a non-image labelled image/png is refused', fake.status, 400);
  const gif = await upload(photo, 'image/gif');
  expectEq(r, 'an unsupported type is refused', gif.status, 400);
  const sneaky = await upload(photo, 'constructor');
  expectEq(r, "a built-in name as contentType ('constructor') is a clean 400, not a crash", sneaky.status, 400);

  const after = (await call('GET', viaWeb('registration', `/applicants/${who.id}`), { token })).body;
  expectEq(r, 'refused uploads left the current photo untouched', after.photoFile, first.body.photoFile);

  const card = await waitFor('admit card reissued with the new photo', async () => {
    const c = (await call('GET', viaWeb('allocation', `/applicants/${who.id}/admit-card`), { token })).body;
    return c.state === 'READY' && c.version > before.version ? c : undefined;
  }, 120_000, 1000);
  r.step(`card version ${before.version} → ${card.version}`);
  expectEq(r, 'exactly one reissue for one real photo change (the retry caused none)', card.version, before.version + 1);

  await missingPhotoFile(r, ctx, people.slice(1100));
}

// A photo whose file has vanished from storage must block only that card, once, and not the rest of its chunk.
async function missingPhotoFile(r: Report, ctx: Ctx, people: any[]) {
  const pick: { id: string; applicationNo: string; version: number }[] = [];
  for (const p of people) {
    if (pick.length >= 20) break;
    const c = (await call('GET', `${urls.allocation}/applicants/${p.id}/admit-card`, { token: ctx.admin })).body;
    if (c.state === 'READY') pick.push({ id: p.id, applicationNo: p.applicationNo, version: c.version });
  }
  // A chunk is printed in applicant-id order, so the victim is the very first card: the worst place for it.
  pick.sort((a, b) => (a.id < b.id ? -1 : 1));
  const victim = pick[0]!;
  const detail = (await call('GET', `${urls.registration}/applicants/${victim.id}`, { token: ctx.admin })).body;
  await storage.remove(`registration/photos/${detail.photoFile}`);
  r.step(`photo file of ${victim.applicationNo} deleted from storage; its row still points at it`);

  const run = (await call('POST', `${urls.allocation}/_test/admit-cards/backlog`, { token: ctx.admin, body: { applicantIds: pick.map((p) => p.id) } })).body;
  r.step(`re-print run of ${run.total} cards in one chunk, ${victim.applicationNo} first`);
  const done = await waitFor('re-print run finished', async () => {
    const s = (await call('GET', `${urls.allocation}/admin/admit-cards/runs/${run.id}`, { token: ctx.admin })).body;
    return s.status === 'DONE' ? s : undefined;
  }, 120_000, 1000);
  expectEq(r, 'the run finishes instead of staying RUNNING', done.status, 'DONE');
  expectEq(r, 'every other card in the chunk was printed', done.counts.GENERATED ?? 0, pick.length - 1);
  expectEq(r, 'only the card with the missing file is blocked', done.counts.BLOCKED_NO_PHOTO ?? 0, 1);
  const blockedCard = (await call('GET', `${urls.allocation}/applicants/${victim.id}/admit-card`, { token: ctx.admin })).body;
  expectEq(r, 'the candidate sees BLOCKED with a reason', blockedCard.state, 'BLOCKED');

  // Several sweeps (every 20 s) pass; the alert must not repeat.
  await sleep(50_000);
  const alerts = (await call('GET', `${urls.allocation}/_ops/alerts`, { token: ctx.admin })).body as { kind: string; message: string }[];
  expectEq(r, 'the operator is alerted exactly once', alerts.filter((a) => a.kind === 'admitcard.blocked_no_photo' && a.message.includes(victim.applicationNo)).length, 1);

  await call('POST', `${urls.registration}/applicants/${victim.id}/photo`, { token: ctx.admin, body: { imageBase64: noisePng(60, 75).toString('base64'), contentType: 'image/png' } });
  const fixed = await waitFor('blocked card printed after a new photo', async () => {
    const c = (await call('GET', `${urls.allocation}/applicants/${victim.id}/admit-card`, { token: ctx.admin })).body;
    return c.state === 'READY' ? c : undefined;
  }, 120_000, 1000);
  expectEq(r, 'a new photo unblocks the same card (no extra version)', fixed.version, victim.version);
}
