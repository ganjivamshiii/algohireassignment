import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, upcast, type FeePaidV1, type FeePaidV2 } from './contracts';

const env = (version: number, payload: unknown) => ({ eventId: 'e1', type: EVENT_TYPES.FeePaid, version, payload }) as any;

describe('FeePaid versions side by side', () => {
  const v1: FeePaidV1 = { applicantId: 'a', paymentId: 'p', amount: 100, purpose: 'OBJECTION:o-1' };
  const v2: FeePaidV2 = { applicantId: 'a', paymentId: 'p', amountPaise: 10000, purpose: { kind: 'OBJECTION', objectionId: 'o-1' } };

  it('lets a v2 handler read v1 events and a v1 handler read v2 events', () => {
    expect(upcast(env(1, v1), 2).payload).toEqual(v2);
    expect(upcast(env(2, v2), 1).payload).toEqual(v1);
  });

  it('round-trips without loss', () => {
    expect(upcast(upcast(env(1, v1), 2), 1).payload).toEqual(v1);
    const exam: FeePaidV1 = { applicantId: 'a', paymentId: 'p', amount: 500, purpose: 'EXAM_FEE' };
    expect(upcast(upcast(env(1, exam), 2), 1).payload).toEqual(exam);
  });

  it('refuses to hand a handler a version it cannot be converted to', () => {
    expect(() => upcast(env(3, {}), 1)).toThrow(/downcaster/);
    expect(() => upcast({ ...env(1, {}), type: 'x.Unknown' }, 2)).toThrow(/upcaster/);
  });
});
