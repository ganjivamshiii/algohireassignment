// Scenario 19: a real-size photo goes through nginx like a browser's would; a retry, an oversize file and a fake are handled.
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { call, urls, waitFor } from '../client';
import { expectEq, type Report } from '../report';

type Ctx = { seed: number; admin: string };

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

// Random pixels don't compress, so the file is as big as a phone photo (w*h*3 bytes).
function noisePng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) randomBytes(w * 3).copy(rows, y * (1 + w * 3) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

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
  r.check('photo stored under registration/photos/<uuid>.png', /^registration\/photos\/[0-9a-f-]{36}\.png$/.test(first.body.photoKey ?? ''), first.body.photoKey);

  const retry = await upload(photo);
  expectEq(r, 'the same photo sent again is accepted', retry.status, 200);
  expectEq(r, 'a retry lands on the same file', retry.body.photoKey, first.body.photoKey);
  expectEq(r, 'a retry does not create a new version', retry.body.photoVersion, first.body.photoVersion);

  const big = await upload(noisePng(1000, 1000));
  expectEq(r, 'a 2.9 MB photo is refused by the API with a clear 400', big.status, 400);
  r.check('the refusal says what the limit is', String(big.body?.error ?? big.body?.message ?? JSON.stringify(big.body)).includes('2 MB'), big.body);

  const fake = await upload(Buffer.from('%PDF-1.7 this is not an image, just a renamed document'));
  expectEq(r, 'a non-image labelled image/png is refused', fake.status, 400);
  const gif = await upload(photo, 'image/gif');
  expectEq(r, 'an unsupported type is refused', gif.status, 400);

  const after = (await call('GET', viaWeb('registration', `/applicants/${who.id}`), { token })).body;
  expectEq(r, 'refused uploads left the current photo untouched', after.photoKey, first.body.photoKey);

  const card = await waitFor('admit card reissued with the new photo', async () => {
    const c = (await call('GET', viaWeb('allocation', `/applicants/${who.id}/admit-card`), { token })).body;
    return c.state === 'READY' && c.version > before.version ? c : undefined;
  }, 120_000, 1000);
  r.step(`card version ${before.version} → ${card.version}`);
  expectEq(r, 'exactly one reissue for one real photo change (the retry caused none)', card.version, before.version + 1);
}
