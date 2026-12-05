# Events and queues

Source of truth: [packages/common/src/contracts.ts](../packages/common/src/contracts.ts). This file documents it.

## Envelope (every event)

```json
{
  "eventId": "uuid, unique, used for dedup",
  "type": "registration.FeePaid",
  "version": 1,
  "producer": "registration",
  "aggregateId": "the entity the event is about",
  "occurredAt": "ISO time from the platform clock",
  "traceId": "the request/job that caused it",
  "payload": { }
}
```

## How events move

1. **Producer** writes its state change and the event into its own `outbox` table **in one transaction**. If it crashes before commit, neither exists; after commit, both do.
2. **Relay** (in each service's API process) reads unpublished outbox rows with `FOR UPDATE SKIP LOCKED` and adds one BullMQ job per subscribing service to `events.<service>`. The job id is `<eventId>__<service>`. A relay crash after enqueueing but before marking the row published causes a re-send, which BullMQ deduplicates by job id.
3. **Consumer** inserts `eventId` into its own `inbox` table in the same transaction as the handler's writes. A duplicate delivery finds the row and does nothing.
4. Outbox rows are **kept**, so each service's outbox is its ordered event history. Read models are rebuilt from it.

**Retries:** 6 attempts with exponential back-off from 1 s. After the last attempt the job is copied to the `dead-letter` queue and an alert is raised (`GET /_ops/alerts`). A `PermanentError` skips the retries and goes straight to the dead-letter queue (for example, a snapshot whose hash does not match).

**Versions:** a handler declares the payload version it understands, and the consumer converts every event to exactly that version before calling it:
- older events go up through registered **upcasters**;
- newer events go down through registered **downcasters**.

If a conversion step is missing, the job fails and is dead-lettered with an alert. A handler is never handed a payload shape it did not ask for. That's what lets a producer and its consumers upgrade independently.

Scenario 17 exercises this. Registration switches to `FeePaid` v2 at runtime (`POST /_test/contracts/publish-version`) while scoring still reads v1. Payments made before, during and after the switch are each applied exactly once. `GET /admin/events/stats` on any service shows how many events of each type and version it has produced.

**Within one version, changes are additive only.** New optional fields are allowed, and consumers ignore fields they don't know. Renaming, removing or changing the meaning of a field means a new version with an up/downcaster pair.

## Events

| Type | v | Producer | Consumers | Payload | Why it exists |
|---|---|---|---|---|---|
| `registration.FeePaid` | 1, 2 | registration | scoring | v1 `applicantId, paymentId, amount, purpose` · v2 `applicantId, paymentId, amountPaise, purpose{kind, objectionId?}` | objection fee paid → objection SUBMITTED |
| `registration.ApplicantPhotoUpdated` | 1 | registration | allocation | `applicantId, photoKey, photoVersion` | urgent admit-card reissue |
| `registration.RegistrationClosed` | 1 | registration | allocation, results, notifications | `snapshotId, snapshotKey, sha256, count` | each service imports the frozen, hashed applicant snapshot |
| `registration.RefundIssued` | 1 | registration | (audit history) | `refundId, paymentId, applicantId, purpose, amount` | money trail |
| `scoring.ObjectionUpheld` | 1 | scoring | registration | `objectionId, applicantId, paymentId, shiftId, q` | refund the ₹100 exactly once |
| `scoring.NormalisationCompleted` | 1 | scoring | results | `normVersionId, version, reason, snapshotKey, sha256, count, keys[]` | results builds merit lists from an immutable, hashed snapshot |
| `allocation.AllocationCommitted` | 1 | allocation | (audit history) | `runId, snapshotId, resultHash, assigned, unallocated` | allocation record |
| `allocation.AdmitCardIssued` | 1 | allocation | notifications | `applicantId, cardId, version, centreId, shiftId, reason` | reissued cards (not the bulk first issue) trigger one SMS |
| `allocation.AdmitCardRevoked` | 1 | allocation | (audit history) | `applicantId, cardId, version, reason` | card history |
| `results.ResultPublished` | 1 | results | notifications | `revisionId, revisionNo, reason, publishedAt, audienceKey, audienceCount, correction` | announce results, or tell only the affected candidates about a correction |

Department notifications are not events on the internal bus. They're signed HTTPS webhooks (`x-ph-signature: sha256=<hmac>`, plus `x-ph-delivery-id` and `x-ph-seq`) delivered in per-department sequence order with retries, plus a pull feed (`GET /departments/:id/notifications?afterSeq=`) for catching up. The webhook body is `{ id, departmentId, seq, revisionId, revisionNo, reason, publishedAt, selections[{ applicationNo, rank, applicantId }], added, removed }`; its `id` is the delivery id (same as `x-ph-delivery-id`) and is what a department dedupes on.

## Work queues

| Queue | Worker | Priority / schedule | Retries / failure |
|---|---|---|---|
| `events.<service>` | each service's event consumer | – | 6 tries, then the dead-letter queue |
| `payments.reconcile` | registration-worker | – | 6 tries; each sweep re-queues any order still open |
| `payments.refunds` | registration-worker | – | gateway deduplicates by refund id; the sweep re-queues refunds still `REQUESTED` |
| `payments.sweep` | registration-worker | every 15 s | – |
| `registration.snapshot` | registration-worker | one job, fixed job id | – |
| `allocation.runs` | allocation-worker | – | the run is one transaction, so a retry starts clean |
| `admitcards` | admitcard-worker (scalable) | bulk chunks of 500 cards | stalled jobs recovered; rows still `QUEUED` retried |
| `admitcards.urgent` | admitcard-worker, own slots | single reissues (photo change, relocation) | never waits behind a bulk chunk; the sweep re-queues anything stuck |
| `admitcards.sweep` | admitcard-worker | every 20 s | re-queues `QUEUED` cards that lost their job |
| `scan.ingest` | scan-worker | – | corrupt image → `PermanentError` → rejected + alert, the queue keeps moving |
| `scoring` | scoring-worker | – | one score per (sheet, key) by unique key; rescore chunks resume after a crash |
| `scoring.normalise` | scoring-worker | – | blocked by the completeness gate until every shift is ready |
| `scoring.sweep` | scoring-worker | every 15 s | re-queues stuck sheets, chunks and processes |
| `results.tick` | results-worker | every 1 s | publishes revisions whose minute has come; delivers due department webhooks |
| `notify.sms` / `notify.whatsapp` | notifications-worker | global limiter 100/s and 500/s | 429 → retry with backoff; a 4xx marks the message FAILED, which triggers the fallback |
| `notify.tick` | notifications-worker | every 2 s | dispatches new messages; marks unconfirmed SMS and creates the WhatsApp fallback |
| `dead-letter` | (inspected by operators) | – | – |
