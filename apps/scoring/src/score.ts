import { QUESTIONS, type Responses } from '@ph/common';

// Pure maths, no I/O, so it is unit tested in isolation.


// A dropped question awards full marks to everyone; `accepted` may hold several options after an objection.

export interface KeyItem {
  q: number;
  accepted: string[];
  dropped: boolean;
}

export interface ScoreBreakdown {
  raw: number;
  correct: number;
  wrong: number;
  blank: number;
  droppedAwarded: number;
}

// Accumulated in integer quarter-marks so totals are exact, with no float drift.

export function scoreSheet(responses: Responses, key: KeyItem[]): ScoreBreakdown {
  if (key.length !== QUESTIONS) throw new Error(`key must have ${QUESTIONS} items`);
  let quarters = 0;
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  let droppedAwarded = 0;
  for (const item of key) {
    const r = responses[item.q - 1];
    if (item.dropped) {
      quarters += 4;
      droppedAwarded++;
      continue;
    }
    if (!r || r === '-') blank++;
    else if (item.accepted.includes(r)) {
      quarters += 4;
      correct++;
    } else {
      quarters -= 1;
      wrong++;
    }
  }
  return { raw: quarters / 4, correct, wrong, blank, droppedAwarded };
}

export type QuestionOutcome = 'correct' | 'wrong' | 'blank' | 'dropped';

// Only questions whose key changed between versions, so candidates see just what moved their marks.

export function explainChange(responses: Responses, before: KeyItem[], after: KeyItem[]) {
  const outcome = (item: KeyItem, r: string | undefined): QuestionOutcome =>
    item.dropped ? 'dropped' : !r || r === '-' ? 'blank' : item.accepted.includes(r) ? 'correct' : 'wrong';
  const value = { correct: 1, wrong: -0.25, blank: 0, dropped: 1 } as const;
  const changes = [];
  for (let i = 0; i < before.length; i++) {
    const b = before[i]!;
    const a = after[i]!;
    const r = responses[i];
    const ob = outcome(b, r);
    const oa = outcome(a, r);
    const keyChanged = b.dropped !== a.dropped || b.accepted.join() !== a.accepted.join();
    if (!keyChanged) continue;
    changes.push({
      question: i + 1,
      yourAnswer: r === '-' ? null : r,
      keyBefore: b.dropped ? 'dropped' : b.accepted.join('/'),
      keyAfter: a.dropped ? 'dropped' : a.accepted.join('/'),
      outcomeBefore: ob,
      outcomeAfter: oa,
      markDelta: value[oa] - value[ob],
    });
  }
  return changes;
}

// Population (not sample) statistics: the cohort is the whole population.

export function stats(values: number[]) {
  const n = values.length;
  if (n === 0) return { n: 0, mean: 0, sd: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / n;
  return { n, mean, sd: Math.sqrt(variance) };
}

// Z-score within shift, rescaled by overall mean/SD, so an easier shift gives no advantage.

// A zero-SD shift maps everyone to the overall mean.

export function normalise(raw: number, shift: { mean: number; sd: number }, overall: { mean: number; sd: number }): number {
  const z = shift.sd === 0 ? 0 : (raw - shift.mean) / shift.sd;
  return Math.round((z * overall.sd + overall.mean) * 100) / 100;
}
