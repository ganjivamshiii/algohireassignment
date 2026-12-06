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
| The 40 departments | The brief gives only the count ("around 40") and the total (3,200 posts). The build seeds 40 distinct, illustrative state departments (Revenue, Police, Health, …) with 80 posts each. | The delivery guarantees (signed, ordered, never dropped) are what the brief requires; names and the split are data the board would supply. |
| Waived fee | The applicant is fee-settled (`WAIVED`) at registration, and any payment attempt is refused. | |

## 3. Architecture

Diagrams (Excalidraw, in [diagrams/](diagrams/)): [problem](diagrams/problem.excalidraw), [hld](diagrams/hld.excalidraw), [lld](diagrams/lld.excalidraw), [scenarios](diagrams/scenarios.excalidraw).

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
- **One identity per thing.** Every table wraps its columns in `entity()`: a UUID `id`, then `created_at`, `last_modified_at`, the table's own columns, `created_by`, `last_modified_by`. The service that owns an entity mints its UUID and every copy reuses it: a candidate has the same `id` in all five services, and an event's UUID is the `id` of its outbox and inbox rows (a separate `seq` only fixes publish order). Only shifts (1/2/3) and departments (`DEPT01`) keep their business key as `id`. APIs return a resource's own UUID as `id` and references as `<thing>Id`, in camelCase. The ORM stamps the actor from the JWT, and a trigger covers raw SQL.
- **Files are named `<service>/<kind>/<uuid>.<ext>`** (e.g. `allocation/admit-cards/<cardId>.pdf`, `registration/photos/<uuid>.png`, `scoring/omr-sheets/<uuid>.svg`). The service prefix lets each service be granted write access to its own files only; the kind prefix carries lifecycle rules. Names hold no person ids or versions. Tables never store folders: a file named by its row's id (card PDF, sheet image, snapshots) has no path column at all, and a photo row keeps only its file name (`photo_file`); each service builds paths in one `files.ts`, so moving a folder is a one-line change plus a copy. Copies held by *another* service (allocation's photo address, results' snapshot address) keep the full path the owner sent in its event, so no service depends on another's layout. Versions stay as columns. Files are never overwritten. Where a retry must land on the same file, the uuid is derived from the content: a sheet from its image hash, a photo from (applicant, image hash), so a re-sent upload changes nothing.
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

Each scenario's injected fault, what could go wrong and how it is prevented: [diagrams/scenarios.excalidraw](diagrams/scenarios.excalidraw).

Every scenario runs with `docker compose run --rm runner scenario <n>`. After each one, the runner also re-checks every invariant across all services and the simulators' own ledgers (gateway money, vendor messages, department receipts).

Final run on a fresh stack (`docker compose run --rm runner all`, seed 42), after the code-review, config and audit-time fixes: **all 19 scenarios passed in one run, 759/759 checks**. Afterwards no row in any of the 52 tables (839,873 rows) had `last_modified_at` earlier than `created_at`. Scenario 19 is our own addition, not in the brief. Scenario 5 was also run a second time on a used stack (41/41), showing the scenarios can be re-run.

| # | Scenario | Result | Checks |
|---:|---|---|---:|
| 1 | Payment: gateway timeout, duplicate callback (one an hour late), missing callback | ✅ pass | 44/44 |
| 2 | Allocation: no overfill, accessibility met, identical re-run | ✅ pass | 37/37 |
| 3 | Centre cancelled after cards issued: relocate, reissue, notify once | ✅ pass | 43/43 |
| 4 | Admit cards: worker killed halfway, no gaps, no duplicates | ✅ pass | 37/37 |
| 5 | Photo changed during a bulk card run: the urgent reissue jumps the queue | ✅ pass | 41/41 |
| 6 | Card status checked under load during a bulk run | ✅ pass | 40/40 |
| 7 | Scanning: upload breaks halfway and resumes; a batch uploaded twice | ✅ pass | 37/37 |
| 8 | Scanning: 3,000 unreadable sheets go to human review; scoring carries on | ✅ pass | 38/38 |
| 9 | Objections: 12,000 filed and paid; upheld ones refunded exactly once | ✅ pass | 38/38 |
| 10 | Revised key: 3 answers changed, 1 dropped; re-score, re-normalise, explain | ✅ pass | 36/36 |
| 11 | Re-scoring: a scoring worker crashes halfway | ✅ pass | 40/40 |
| 12 | Publication at an announced minute; lookups survive peak with scoring stopped | ✅ pass | 40/40 |
| 13 | SMS at 100/s with 2% silent drops; WhatsApp fallback; nobody missed or messaged twice | ✅ pass | 38/38 |
| 14 | Correction after publication: revision 2, departments notified (two down for a day) | ✅ pass | 43/43 |
| 15 | Attendance arrives late and out of order; sheets for absentees flagged | ✅ pass | 38/38 |
| 16 | Scanning: corrupt image does not block the queue; someone is told | ✅ pass | 39/39 |
| 17 | Event versions side by side: FeePaid v1 and v2 in flight, old consumer unaffected | ✅ pass | 38/38 |
| 18 | Merit list deleted and rebuilt identically from history | ✅ pass | 38/38 |
| 19 | Real-size photo uploaded through the web front door (nginx); retry, oversize and fake files | ✅ pass | 54/54 |

Scenario 19 exists because scenarios 1–18 call the services directly with a 1×1 test image, so they never touched nginx. A 1.5 MB phone photo would have been refused there with 413 (nginx's default 1 MB body limit), leaving the candidate unable to complete the mandatory photo step. It now uploads a real-size photo through port 80 of the web container exactly as a browser does.

## 6. Load test

`docker compose run --rm runner load 30 100`: 100 concurrent users per flow, 30 seconds each, on a pool of 5,000 real candidates. The test ran on a laptop (Docker Desktop, every service as a single instance, everything sharing one machine), so treat the numbers as a lower bound.

| Flow | Requests | Req/s | p50 | p95 | p99 | max | Errors |
|---|---:|---:|---:|---:|---:|---:|---:|
| Result lookup (application no + DOB) | 56,719 | **1,889** | 43 ms | 108 ms | 195 ms | 494 ms | 0 (1,660 were 404: absent candidates have no result) |
| Result lookup with wrong DOB (probing) | 22,000 | **2,195** | 38 ms | 87 ms | 157 ms | 294 ms | 0 (all 404, nothing revealed) |
| Admit-card status (authenticated) | 17,518 | **581** | 161 ms | 269 ms | 320 ms | 491 ms | 0 |

A run started straight after the 45-minute scenario suite measured about a third less (1,256 lookups/s) while background queues were still draining; the table is the warm run that followed.

Two other measurements come from the scenarios:
- **Scenario 6:** card-status checks *during* a 19k-card bulk run reached 549/s at p95 143 ms, and generation kept going.
- **Scenario 12:** 5,000 lookups at the publication minute, with every scoring process stopped, had zero errors.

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
