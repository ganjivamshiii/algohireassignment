import type { EventEnvelope } from './events';

/**
 * Single source of truth for cross-service integration: event type names,
 * who subscribes to what, versioned payload shapes, and the upcaster registry
 * that lets consumers read older payload versions.
 */

/** Type names are `<producer>.<PastTenseFact>`; the prefix tells you which service owns the event. */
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

/**
 * Static routing table read by the outbox relay: event type -> consuming services.
 * Adding a subscriber here is all it takes to start receiving an event (plus a handler).
 * Empty lists are deliberate: the event is recorded for audit/replay but nobody consumes it yet.
 */
export const SUBSCRIPTIONS: Record<string, string[]> = {
  [EVENT_TYPES.RegistrationClosed]: ['allocation', 'results', 'notifications'],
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

/** Each service has exactly one inbound event queue; producer fan-out happens in the relay. */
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

/**
 * FeePaid v2 (breaking): money in integer paise instead of rupees, and a structured purpose
 * instead of the `OBJECTION:<id>` string convention that every consumer had to parse.
 * v1 and v2 are both in flight during a rollout; see the up/downcasters registered below.
 */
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

/** Registers a pure fn converting a `type` payload from `fromVersion` to `fromVersion + 1`. */
export function registerUpcaster(type: string, fromVersion: number, fn: Converter): void {
  (upcasters[type] ??= {})[fromVersion] = fn;
}

/**
 * Registers a pure fn converting `fromVersion` to `fromVersion - 1`. This is what lets a
 * producer ship v2 before every consumer is upgraded: old consumers keep receiving the shape
 * they understand. Remove it once no handler declares the old version.
 */
export function registerDowncaster(type: string, fromVersion: number, fn: Converter): void {
  (downcasters[type] ??= {})[fromVersion] = fn;
}

/**
 * Converts an event, one version at a time, to exactly the version the handler declares.
 * Both directions are supported. A missing step throws, which fails the job (and eventually
 * dead-letters it with an alert): a handler is never given a payload shape it did not ask for.
 */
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

/** Version a producer should publish now. A runtime switch (Redis) lets a rollout flip without a redeploy. */
export async function publishVersion(type: string, fallback: number): Promise<number> {
  const { redis } = await import('./redis');
  const v = await redis().get(`contracts:publish:${type}`);
  return v ? Number(v) : fallback;
}
