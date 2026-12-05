# Operations runbook

For whoever is on call during an exam cycle. Every command below runs from the repository root.

## Starting, stopping, resetting

| Task | Command |
|---|---|
| Start everything | `docker compose up -d --build` |
| Health of every container | `docker compose ps` |
| Logs of one service (JSON, one line per event) | `docker compose logs -f scoring-worker` |
| Follow one request across services | `docker compose logs --no-log-prefix \| grep <traceId>` |
| Run one scenario | `docker compose run --rm runner scenario 13` |
| Run every scenario | `docker compose run --rm runner all` |
| Check every invariant now | `docker compose run --rm runner invariants` |
| Wipe all data and start again | `docker compose down -v && docker compose up -d --build` |

Migrations run in the one-shot `migrate` container before any service starts. Each service owns one Postgres schema and keeps its migration history in `drizzle_<schema>`. A failed migration stops the stack from starting rather than leaving it half-migrated.

## Ports

| Service | Port | Notes |
|---|---|---|
| Web UI (shadcn) | 8080 | proxies `/api/<service>/…` to the APIs |
| registration-api | 3001 | login, applicants, payments, registration close |
| allocation-api | 3002 | allocation runs, admit cards, card verification |
| scoring-api | 3003 | hub uploads, attendance, review queue, keys, objections |
| results-api | 3004 | result lookup, revisions, merit, departments |
| notifications-api | 3005 | delivery receipts, reach, audits |
| payment-gateway sim | 4001 | `/_faults`, `/_ledger`, `/_control/release-held` |
| scan-hub sim | 4002 | `/_control/*` |
| sms / whatsapp vendor sims | 4003 / 4004 | `/_faults`, `/_ledger` |
| department sim | 4005 | `/_faults`, `/_received` |
| MinIO console | 9001 | minioadmin / minioadmin |

Demo staff logins: `admin/admin123`, `expert/expert123`, `finance/finance123`, `hub01/hub123`, `dept01/dept123`.

## Where to look when something is wrong

1. **Alerts.** `GET /_ops/alerts` on any API (one shared list in Redis), or the *Alerts & invariants* tab in the UI. Alerts are raised for:
   - corrupt scan images;
   - jobs that exhausted their retries and went to the dead-letter queue;
   - department deliveries failing for 5 or more attempts;
   - candidates unreachable on every channel;
   - sheets from candidates marked absent.
2. **Invariants.** `GET /_audit/invariants` on each API checks the service's own data live (no seat overfilled, one sheet per candidate, merit hash matches, and so on). `runner invariants` runs them all, plus checks against the simulators' ledgers.
3. **Dead-letter queue.** Failed jobs are copied to the `dead-letter` BullMQ queue with their trace id and last error. Fix the cause, then re-enqueue.
4. **Trace id.** Every log line, event envelope and job carries `traceId`. Grep for it across all containers to see one request end to end.

## Common incidents

### A consumer missed events, or a new consumer needs history
The outbox is kept, not deleted after publishing, so it doubles as event history. Replay it to one service:

```
POST /admin/events/replay   (on the producing service, as admin)
{ "service": "results", "types": ["scoring.NormalisationCompleted"] }
```

The consumer's inbox dedupes on event id, so replaying is always safe.

### Department endpoint down
Deliveries stay `PENDING` and retry with exponential backoff measured on the platform clock. They are never dropped, and each department receives them in sequence order. Once the endpoint is back, retry immediately instead of waiting out the backoff:

```
POST /admin/departments/deliveries/retry   { "departmentId": "DEPT05" }   (omit the body field for all)
```

### SMS vendor silently dropping messages
Nothing to do by hand. An SMS with no delivery receipt within 10 minutes is marked `UNCONFIRMED` and resent on WhatsApp. A vendor 4xx marks the message `FAILED` straight away, which triggers the same fallback. `GET /admin/notifications/reach?kind=RESULT&ref=1` shows how many candidates have been reached and how many of those came through the fallback.

### A worker crashed halfway through a batch
Restart it (`docker compose up -d <service>`). All batch work (admit cards, re-scoring, uploads) is claimed row by row with `FOR UPDATE SKIP LOCKED`, written idempotently and swept periodically. Nothing is lost and nothing is done twice. Scenarios 4 and 11 prove this by killing workers.

### Wrong normalisation already published
Recompute (`POST /admin/normalisation` with a reason), then schedule a new revision with a reason (`POST /admin/results/revisions`). Revisions are numbered and never edited in place. Candidates see every revision with its reason. Departments and affected candidates are notified. See scenario 14.

### The merit list or the lookup read model is lost or suspect
`POST /admin/merit/rebuild` rebuilds every revision from the stored normalisation snapshots and reports whether each rebuilt list matches the published hash (scenario 18).

## Auditability
Every table carries `created_at`, `created_by`, `last_modified_at` and `last_modified_by`:

- **ORM writes** take the actor from the request's JWT (`role:subject`). Background work records `system:<service>`.
- **Raw SQL updates** are stamped by the `stamp_audit` trigger, which is installed automatically on every table at migration time.

Business history (payments, revisions, card versions, key versions, normalisation versions) is append-only, so the audit trail also says what was true at each point in time.

## Test controls
`ENABLE_TEST_CONTROLS=true` (the default in compose) enables `/_test/*` routes: the settable platform clock, chaos kill points and fault injection. **Set it to `false` in any real deployment.**
