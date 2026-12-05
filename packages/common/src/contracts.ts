import type { EventEnvelope } from './events';

// Single source of truth for event names, subscribers, versioned payloads and the upcaster registry.

// Names are <producer>.<PastTenseFact>; the prefix says which service owns the event.
export const EVENT_TYPES = {
  FeePaid: 'registration.FeePaid',
  ApplicantPhotoUpdated: 'registration.ApplicantPhotoUpdated',
  RegistrationClosed: 'registration.RegistrationClosed',
  RefundIssued: 'registration.RefundIssued',
  ObjectionUpheld: 'scoring.ObjectionUpheld',
  NormalisationCompleted: 'scoring.NormalisationCompleted',
  ResultPublished: 'results.ResultPublished',
  AllocationCommitted: 'allocation.AllocationCommitted',
  AdmitCardIssued: 'allocation.AdmitCardIssued',
  AdmitCardRevoked: 'allocation.AdmitCardRevoked',
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

// Read by the outbox relay. Empty lists are deliberate: the event is recorded for audit/replay but nobody consumes it yet.
export const SUBSCRIPTIONS: Record<string, string[]> = {
  [EVENT_TYPES.RegistrationClosed]: ['allocation', 'results', 'notifications', 'scoring'],
  [EVENT_TYPES.ApplicantPhotoUpdated]: ['allocation'],
  [EVENT_TYPES.FeePaid]: ['scoring'],
  [EVENT_TYPES.ObjectionUpheld]: ['registration'],
  [EVENT_TYPES.NormalisationCompleted]: ['results'],
  [EVENT_TYPES.ResultPublished]: ['notifications'],
  [EVENT_TYPES.RefundIssued]: [],
  [EVENT_TYPES.AllocationCommitted]: [],
  [EVENT_TYPES.AdmitCardIssued]: ['notifications'],
  [EVENT_TYPES.AdmitCardRevoked]: [],
};

// One inbound queue per service; producer fan-out happens in the relay.
export function eventQueueName(service: string): string {
  return `events.${service}`;
}

// Payload contracts. Never change a published V<n> shape; add V<n+1> and register an upcaster.

export interface FeePaidV1 {
  applicantId: string;
  paymentId: string;
  amount: number;
  purpose?: string;
}

// v2 (breaking): integer paise instead of rupees, and a structured purpose instead of the `OBJECTION:<id>` string.
// v1 and v2 are both in flight during a rollout, hence the up/downcasters below.
export type FeePurpose = { kind: 'EXAM_FEE' } | { kind: 'OBJECTION'; objectionId: string } | { kind: 'OTHER'; code: string };

export interface FeePaidV2 {
  applicantId: string;
  paymentId: string;
  amountPaise: number;
  purpose: FeePurpose;
}

export function purposeFromCode(code?: string): FeePurpose {
  if (!code || code === 'EXAM_FEE') return { kind: 'EXAM_FEE' };
  if (code.startsWith('OBJECTION:')) return { kind: 'OBJECTION', objectionId: code.slice('OBJECTION:'.length) };
  return { kind: 'OTHER', code };
}

export function purposeToCode(p: FeePurpose): string {
  return p.kind === 'EXAM_FEE' ? 'EXAM_FEE' : p.kind === 'OBJECTION' ? `OBJECTION:${p.objectionId}` : p.code;
}

export interface ObjectionUpheldV1 {
  objectionId: string;
  applicantId: string;
  paymentId: string;
  shiftId: number;
  q: number;
}

export interface RefundIssuedV1 {
  refundId: string;
  paymentId: string;
  applicantId: string;
  purpose: string;
  amount: number;
}

export interface NormalisationCompletedV1 {
  normVersionId: string;
  version: number;
  reason: string;
  snapshotKey: string;
  sha256: string;
  count: number;
  keys: { shiftId: number; keyId: string; version: number; status: string }[];
}

export interface ApplicantPhotoUpdatedV1 {
  applicantId: string;
  photoKey: string;
  photoVersion: number;
}

export interface RegistrationClosedV1 {
  snapshotId: string;
  snapshotKey: string;
  sha256: string;
  count: number;
}

export interface AllocationCommittedV1 {
  runId: string;
  snapshotId: string;
  resultHash: string;
  assigned: number;
  unallocated: number;
}

export interface ResultPublishedV1 {
  revisionId: string;
  revisionNo: number;
  reason: string;
  publishedAt: string;
  audienceKey: string;
  audienceCount: number;
  correction: boolean;
}

export interface AdmitCardIssuedV1 {
  applicantId: string;
  cardId: string;
  version: number;
  centreId: string;
  shiftId: number;
  reason: string;
}

export interface AdmitCardRevokedV1 {
  applicantId: string;
  cardId: string;
  version: number;
  reason: string;
}

type Converter = (payload: any) => any;

const upcasters: Record<string, Record<number, Converter>> = {};
const downcasters: Record<string, Record<number, Converter>> = {};

// Pure fn converting a payload from `fromVersion` to `fromVersion + 1`.
export function registerUpcaster(type: string, fromVersion: number, fn: Converter): void {
  (upcasters[type] ??= {})[fromVersion] = fn;
}

// Lets a producer ship v2 before every consumer is upgraded; remove once no handler declares the old version.
export function registerDowncaster(type: string, fromVersion: number, fn: Converter): void {
  (downcasters[type] ??= {})[fromVersion] = fn;
}

// A missing step throws, failing the job (eventually dead-lettered with an alert), so a handler never gets a shape
// it did not ask for.
export function upcast(env: EventEnvelope, target: number): EventEnvelope {
  let current = env;
  while (current.version !== target) {
    const up = current.version < target;
    const fn = (up ? upcasters : downcasters)[current.type]?.[current.version];
    if (!fn) throw new Error(`No ${up ? 'upcaster' : 'downcaster'} for ${current.type} v${current.version} -> v${target}`);
    current = { ...current, version: current.version + (up ? 1 : -1), payload: fn(current.payload) };
  }
  return current;
}

registerUpcaster(EVENT_TYPES.FeePaid, 1, (p: FeePaidV1): FeePaidV2 => ({
  applicantId: p.applicantId,
  paymentId: p.paymentId,
  amountPaise: Math.round(p.amount * 100),
  purpose: purposeFromCode(p.purpose),
}));

registerDowncaster(EVENT_TYPES.FeePaid, 2, (p: FeePaidV2): FeePaidV1 => ({
  applicantId: p.applicantId,
  paymentId: p.paymentId,
  amount: p.amountPaise / 100,
  purpose: purposeToCode(p.purpose),
}));

// The Redis override lets a rollout flip the published version without a redeploy.
export async function publishVersion(type: string, fallback: number): Promise<number> {
  const { redis } = await import('./redis');
  const v = await redis().get(`contracts:publish:${type}`);
  return v ? Number(v) : fallback;
}
