import { describe, expect, it } from 'vitest';
import { explainChange, normalise, scoreSheet, stats, type KeyItem } from './score';

const key = (answers: string, overrides: Record<number, Partial<KeyItem>> = {}): KeyItem[] =>
  Array.from({ length: 150 }, (_, i) => ({ q: i + 1, accepted: [answers[i % answers.length]!], dropped: false, ...overrides[i + 1] }));

describe('scoreSheet', () => {
  const k = key('ABCD');
  it('scores +1 / -0.25 / 0', () => {
    const responses = 'A' + 'A' + '-'.repeat(148);
    expect(scoreSheet(responses, k)).toEqual({ raw: 0.75, correct: 1, wrong: 1, blank: 148, droppedAwarded: 0 });
  });
  it('gives everyone +1 for a dropped question, including blanks', () => {
    const k2 = key('ABCD', { 2: { dropped: true } });
    expect(scoreSheet('A' + 'A' + '-'.repeat(148), k2).raw).toBe(2);
    expect(scoreSheet('-'.repeat(150), k2).raw).toBe(1);
  });
  it('accepts any of several correct answers', () => {
    const k3 = key('ABCD', { 1: { accepted: ['A', 'C'] } });
    expect(scoreSheet('C' + '-'.repeat(149), k3).correct).toBe(1);
  });
  it('is exact (no floating-point drift) for many wrong answers', () => {
    expect(scoreSheet('D'.repeat(150), key('A')).raw).toBe(-37.5);
  });
});

describe('explainChange', () => {
  it('lists only questions whose key changed, with the mark delta', () => {
    const before = key('ABCD');
    const after = key('ABCD', { 2: { accepted: ['A'] }, 3: { dropped: true } });
    const changes = explainChange('AA' + 'D' + '-'.repeat(147), before, after);
    expect(changes).toEqual([
      { question: 2, yourAnswer: 'A', keyBefore: 'B', keyAfter: 'A', outcomeBefore: 'wrong', outcomeAfter: 'correct', markDelta: 1.25 },
      { question: 3, yourAnswer: 'D', keyBefore: 'C', keyAfter: 'dropped', outcomeBefore: 'wrong', outcomeAfter: 'dropped', markDelta: 1.25 },
    ]);
  });
});

describe('normalise', () => {
  it('follows the board formula and rounds to 2 dp', () => {
    const shift = stats([10, 20, 30]);
    expect(normalise(30, shift, { mean: 50, sd: 10 })).toBe(62.25);
    expect(normalise(20, shift, { mean: 50, sd: 10 })).toBe(50);
  });
});
