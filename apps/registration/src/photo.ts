// Every admit card needs a photo, so seeded applicants get a deterministic PNG (node:zlib only, no image lib);
// the same seed always yields the same bytes.
import { deflateSync } from 'node:zlib';
import { hashUuid, sha256 } from '@ph/common';

// Named by (applicant, image bytes): a retried upload of the same image maps to the same file.
export const photoKeyFor = (applicantId: string, bytes: Buffer, ext: string) =>
  `registration/photos/${hashUuid(`${applicantId}:${sha256(bytes)}`)}.${ext}`;

const W = 120;
const H = 150;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

export function placeholderPhoto(applicationNo: string): Buffer {
  const h = hash(applicationNo);
  const fg = [(h & 0xff) % 160 + 40, ((h >>> 8) & 0xff) % 160 + 40, ((h >>> 16) & 0xff) % 160 + 40];
  const bg = [236, 240, 244];
  // 5×5 cells, left half mirrored onto the right, drawn inside a 100×100 area centred in the frame.
  const on = (cx: number, cy: number) => (hash(`${applicationNo}:${Math.min(cx, 4 - cx)}:${cy}`) & 1) === 1;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < W; x++) {
      const gx = x - 10, gy = y - 25;
      const inGrid = gx >= 0 && gx < 100 && gy >= 0 && gy < 100;
      const px = inGrid && on(Math.floor(gx / 20), Math.floor(gy / 20)) ? fg : bg;
      raw.set(px, y * (W * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
