import { createHash } from 'node:crypto';

/**
 * Simulated OMR (optical mark recognition) sheet format. A sheet is an SVG with a
 * human-visible bubble grid plus a checksummed JSON "machine layer" in <metadata>,
 * which is what the reader actually parses. Shared by the scan-hub simulator
 * (render) and the scoring service (read).
 */

export const QUESTIONS = 150;
export const OPTIONS = ['A', 'B', 'C', 'D'] as const;
export type Option = (typeof OPTIONS)[number];
/** One char per question: 'A'..'D', or '-' for unattempted. */
export type Responses = string;

export interface SheetData {
  applicationNo: string;
  shiftId: number;
  centreCode: string;
  responses: Responses;
  legible: boolean;
}

const checksum = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Illegible sheets drop responses from the machine layer and render faint bubbles, forcing manual review. */
export function renderSheet(d: SheetData): string {
  const layer = JSON.stringify({
    applicationNo: d.applicationNo,
    shiftId: d.shiftId,
    centreCode: d.centreCode,
    responses: d.legible ? d.responses : null,
  });
  const marks: string[] = [];
  for (let q = 0; q < QUESTIONS; q++) {
    const x = 20 + Math.floor(q / 50) * 200;
    const y = 60 + (q % 50) * 14;
    const i = OPTIONS.indexOf(d.responses[q] as Option);
    marks.push(`<text x="${x}" y="${y}">${q + 1} A B C D</text>`);
    if (i >= 0) marks.push(`<circle cx="${x + 33 + i * 12}" cy="${y - 4}" r="5" fill-opacity="${d.legible ? 1 : 0.1}"/>`);
  }
  return `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="780" font-size="9">
<metadata id="omr" data-check="${checksum(layer)}">${layer}</metadata>
<text x="20" y="24" font-size="12">Application ${d.applicationNo} | Shift ${d.shiftId} | Centre ${d.centreCode}</text>
${marks.join('')}
</svg>`;
}

export type ReadResult =
  | { kind: 'read'; applicationNo: string; shiftId: number; centreCode: string; responses: Responses }
  | { kind: 'unreadable'; applicationNo: string; shiftId: number; centreCode: string }
  | { kind: 'corrupt'; reason: string };

/**
 * Parses a scanned sheet. `corrupt` = we can't trust or identify it at all
 * (bad checksum/identity); `unreadable` = identity is known but responses are
 * missing or malformed, so the sheet can be routed to manual handling.
 */
export function readSheet(bytes: Buffer): ReadResult {
  const text = bytes.toString('utf8');
  const m = /<metadata id="omr" data-check="([0-9a-f]{16})">([\s\S]*?)<\/metadata>/.exec(text);
  if (!m) return { kind: 'corrupt', reason: 'no machine layer' };
  if (checksum(m[2]!) !== m[1]) return { kind: 'corrupt', reason: 'checksum mismatch' };
  let layer: any;
  try {
    layer = JSON.parse(m[2]!);
  } catch {
    return { kind: 'corrupt', reason: 'unparseable machine layer' };
  }
  if (!layer.applicationNo || !layer.shiftId) return { kind: 'corrupt', reason: 'missing identity' };
  if (typeof layer.responses !== 'string' || layer.responses.length !== QUESTIONS || !/^[ABCD-]+$/.test(layer.responses)) {
    return { kind: 'unreadable', applicationNo: layer.applicationNo, shiftId: layer.shiftId, centreCode: layer.centreCode };
  }
  return { kind: 'read', applicationNo: layer.applicationNo, shiftId: layer.shiftId, centreCode: layer.centreCode, responses: layer.responses };
}

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
