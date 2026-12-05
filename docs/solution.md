# ParikshaHub: solution document

## 1. Requirements derived from the brief

The brief gives facts and complaints, not requirements. These are the requirements I derived, one per failure from last year, plus the cross-cutting ones.

| # | Failure last year | Requirement derived | Where |
|---|---|---|---|
| R1 | Fee charged twice | At most one open order per (applicant, purpose). Gateway callbacks and status queries are idempotent, monotonic signals. Any second capture is refunded automatically, exactly once. | registration `payments.ts` |
| R2 | Centres overfilled | Capacity is data (one row per seat per shift), not a counter. A unique index allows a seat at most one active assignment. | allocation schema |
| R3 | Old photo on admit cards | Cards are versioned and record the photo version they were rendered with. A photo change revokes the old card and queues an urgent reissue that overtakes bulk work. | allocation `cards.ts` |
| R4 | Revised key applied to 2 of 3 shifts | Keys and normalisation are versioned data. Normalisation is blocked until every shift is fully scored against its FINAL key (the completeness gate). A merit list is built only from a hashed normalisation snapshot. | scoring `scoring.ts` |
| R5 | Results site down | Lookups come from a precomputed read model (Postgres + Redis) that does not depend on scoring. Results are published at an announced minute and are invisible before it. | results `publish.ts` |
| R6 | Duplicate or missing SMS | One message row per (candidate, kind, ref, channel), enforced unique. Delivery is reconciled against receipts, with fallback to WhatsApp. | notifications `notify.ts` |
| R7 | (cross-cutting) Nobody can prove what happened | Every table carries `id uuid` plus `created_at/by` and `last_modified_at/by`, stamped by the ORM and by a database trigger. Business history is append-only: payments, card versions, key versions, normalisation versions, result revisions. One trace id follows every request. | `packages/common` |

## 2. Conflicts and open questions: what I decided

| Conflict / gap | Decision | Why |
|---|---|---|
| "Allocate by application time" vs "accessibility must be met" | Accessibility candidates are placed **first**, on ground-floor seats only. Everyone else follows in application-time order, taking upper-floor seats before ground-floor ones. | Ground-floor seats are the scarce resource, so time order must not be allowed to use them up. |
| All 3 preferred districts full | Seat the candidate in the district with the most free seats of the needed kind (lowest id on a tie), and flag them *outside preference*. | Every eligible candidate must get a seat (invariant 3), and the rule is deterministic. |
| Same application time | Ties are broken by applicant id. | An identical re-run needs a total order. |
| "Re-run gives exactly the same result" vs centres cancelling | Allocation runs on a **frozen, hashed snapshot**: one COMMIT per snapshot, and VERIFY recomputes and compares. A cancellation is a separate **RELOCATE** run that moves only the people affected. | Determinism only means something against fixed inputs. A cancellation is a new input, not a re-run. |
| Relocation: keep the exam time or the district? | **Keep the shift** (the candidate's exam time). Search the same district first, then the candidate's preferences, then the district with the most free seats. Accessibility is kept. Anyone who cannot be placed is reported and alerted, never silently dropped. | Changing someone's exam time hurts more than a longer journey, and travel can be supported. |
| Callback and status query disagree | Signals only move a payment forward. **SUCCESS beats FAILED**; a FAILED after SUCCESS is logged and alerted, not applied. A pending order past its TTL is cancelled at the gateway, and the cancel answer is authoritative. | Never mark someone unpaid after their money was taken, and never leave them stuck behind an order that blocks a retry. |
| Payment retried after a timeout | The same order is returned. A new order is allowed only once the old one is definitively FAILED or cancelled. | This makes a double charge impossible, not merely refundable. |
| Who sees the QR check result | Validity, application number, centre, shift and card version only. No name, photo or date of birth. | The brief says anyone can check a card; invariant 10 limits what they may see. |
| Result lookup with a wrong date of birth | Returns the same `404 NOT_PUBLISHED` as "not yet published". | A different answer would let someone probe which application numbers exist (invariant 10). |
| Correcting a published result | Never edit it. Publish a **new numbered revision with a mandatory reason**. Candidates see every revision. Only candidates whose marks or rank changed are messaged. Departments receive the revision in sequence. | Invariant 7: you can always explain what was shown, when, and why it changed. |
| "SMS to every candidate within 30 minutes" vs a 100 SMS/s vendor | At full scale (9 lakh) SMS alone needs about 2.5 hours. **Recommendation: WhatsApp as the primary channel for the result announcement** (500/s, about 30 minutes) with SMS as fallback, and the results site and press as the official notice. The build uses SMS first with WhatsApp fallback, because that path proves the harder property: silently dropped SMS are detected and recovered (scenario 13). | The 30-minute target cannot be met on SMS alone at the vendor's rate, and pretending otherwise would hide the problem. |
| Department endpoint down for a day | Deliveries are never dropped. They retry with backoff on the platform clock, in strict per-department order, with HMAC signatures. A pull feed lets a department catch up. An alert fires after 5 failed attempts. | Departments must not miss a correction or apply corrections out of order. |
| Waived fee | The applicant is fee-settled (`WAIVED`) at registration, and any payment attempt is refused. | |

## 3. Architecture

```
                    web (React + shadcn, nginx /api proxy)
                                     │
 ┌────────────────┬──────────────────┼──────────────────┬───────────────────┐
 registration     allocation         scoring            results             notifications
 api + worker     api + worker       api + scan-worker  api + worker        api + worker
                  + admitcard-wkr×N  + scoring-worker
 │ outbox         │ outbox           │ outbox           │ outbox            │ inbox
 └───── relay ────┴──── Redis / BullMQ: events.<service>, work queues, dead-letter ─┘
                                     │
          Postgres (one schema + migration history per service)   MinIO / S3: photos,
                                                                  snapshots, sheets, PDFs
 simulators: payment gateway ⇄ registration · scan hub → scoring · SMS/WhatsApp ⇄ notifications
             · departments ← results (signed webhooks)
```

- **Service boundaries.** One Postgres server, but **one schema and migration history per service**. No service reads another's schema. Data crosses only through events and through hashed object-storage snapshots that events point to.
- **Broker: Redis + BullMQ.** Redis is needed anyway for caching. BullMQ gives us everything the scenarios need: priorities, retries with backoff, rate limiting, stalled-job recovery and schedulers. Trade-off: Redis must run with AOF persistence and `noeviction`, which compose sets.
- **Outbox / inbox** in every service, so state and events never disagree and redeliveries are harmless. **Versioned contracts** convert payloads in both directions (upcasters and downcasters). See [events.md](events.md).
- **Base entity.** Every table spreads `entity()`: a UUID `id` plus audit columns. Tables whose key is a business identifier (shift number, department code, outbox sequence) keep that key and add a public `uid`. The ORM stamps the actor from the JWT, and a trigger covers raw SQL.
- **Settable platform clock** (a Redis offset) for all business time, **one trace id** per request through headers, outbox rows, jobs and logs, and **chaos points** that kill a process at its worst moment.

## 4. Key decision records

1. **Snapshots instead of event floods.** Registration freezes fee-settled applicants into a gzipped NDJSON file in S3, hashes it, and emits one `RegistrationClosed`. Scoring does the same for each normalisation version. Consumers verify the hash before importing.
2. **Seats as rows.** Overfilling becomes structurally impossible instead of merely checked.
3. **Admit cards pre-materialised as QUEUED rows in chunks**, generated with `FOR UPDATE SKIP LOCKED`, one transaction per card. Crash recovery is just "process what's still QUEUED". Urgent reissues use a higher BullMQ priority than bulk chunks.
4. **Payment id = gateway order id.** Creating an order is idempotent across timeouts.
5. **Content-addressed, manifest-checked uploads.** A hub declares sha256 values first; bytes that don't match are refused with 422. A re-sent sheet is a no-op, so an interrupted upload simply resumes.
6. **Scores keyed on (sheet, key version).** Re-scoring adds rows rather than overwriting, which makes every mark traceable (invariant 5).
7. **Results as a read model published at a minute.** Lookup rows carry `visible_from`; nothing is served before it. Redis is warmed ahead of time, with Postgres as fallback.
8. **Event versioning with downcasters**, so producers can ship a new contract before every consumer upgrades (scenario 17).

## 5. Scenario results

Every scenario runs with `docker compose run --rm runner scenario <n>`. After each one, the runner also re-checks every invariant across all services and the simulators' own ledgers (gateway money, vendor messages, department receipts).

SCENARIO_TABLE

## 6. Load test

`docker compose run --rm runner load 30 100`: 100 concurrent users per flow, 30 seconds each, on a pool of 5,000 real candidates. The test ran on a laptop (Docker Desktop, every service as a single instance, everything sharing one machine), so treat the numbers as a lower bound.

LOAD_TABLE

The same flows are in the Postman collection (folder 09) for Postman's Performance runner. Scenario 12 separately shows lookups keep working at peak with scoring-api, scoring-worker and scan-worker stopped.

**At real scale** (9 lakh candidates, most checking within minutes of publication):
- Run the results API as several replicas behind a load balancer. It is stateless: Redis plus a read-only Postgres replica.
- Put a CDN in front for static assets.
- The cache is warmed before the announced minute, so the database sees only fallbacks.

## 7. Known limitations

- **Simulator memory.** Simulators keep their ledgers in memory, so restarting one loses its history. The services themselves lose nothing.
- **Snapshot memory.** Building a snapshot holds all rows in memory (about 180 MB at 9 lakh). That's fine at this scale, but it should stream.
- **Single-instance setup.** Compose runs one Postgres and one Redis. Production needs managed HA (replicas, AOF/RDB backups, point-in-time recovery).
- **Audit actor on raw SQL.** Raw SQL updates record `system` as the actor unless the ORM path is used; the timestamps are always right.
- **Demo-grade auth.** Demo staff accounts are fixed and the JWT secret comes from the environment. Real deployments need an identity provider, MFA for staff, and secret rotation.
- **Result announcement channel.** It is SMS-first (see the 30-minute conflict above); switching it to WhatsApp-first is a configuration change on the notification kind.

## 8. Use of AI

The code was written with Claude Code (Anthropic) and directed and reviewed by me. The checks are:
- typecheck;
- unit and property-based tests (allocation, relocation, scoring, merit ranking, event-version conversion);
- 18 end-to-end scenarios against the running stack, each followed by a full invariant audit.

Several real bugs were found this way and fixed:
- department webhooks seeded with a localhost URL;
- SMS retried forever on a vendor 400;
- a still-queued admit card that would have rendered the old centre after relocation;
- a v1 consumer that would have silently misread v2 events.
