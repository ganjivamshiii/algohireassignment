# ParikshaHub

The exam platform for the (fictional) Saptagiri State Recruitment Board. It covers application, fees, centre allocation, admit cards, answer-sheet scanning, scoring, objections, normalisation, results, department hand-off and candidate notifications. It is built so that last year's failures cannot happen again:

- double fees
- overfilled centres
- stale admit-card photos
- a key applied to 2 of 3 shifts
- the results site going down
- duplicate or missing SMS

Every one of the brief's 18 scenarios is reproducible with one command, plus a 19th of our own (a real-size photo upload through the web front door). A runner injects the fault, then checks every invariant against live data.

## Architecture

![High-level design: five services, each with its own schema, talking through outbox events on BullMQ](docs/diagrams/hld.png)

Editable source: [docs/diagrams/hld.excalidraw](docs/diagrams/hld.excalidraw). Mechanism-level detail is in the `lld`, `problem` and `scenarios` diagrams next to it.

## Run it (only Docker needed)

```bash
docker compose up -d --build                 # every service, worker, store, broker, simulator + seeded demo data
docker compose run --rm runner all           # all 19 scenarios end to end (about 45 min), with an invariant check after each
```

**Upgrading a stack created before 6 Dec 2026:** run `docker compose down -v` once. The initial `0000` migrations were rewritten before release (uuid ids, outbox `seq`), so an older database can't be upgraded in place. Every schema change since then is a new numbered migration (`0001`, `0002`, …) and upgrades an existing database without data loss.

| What | Where |
|---|---|
| **Web UI** (React + Vite + Tailwind + shadcn/ui) | http://localhost:8080 |
| registration API (applicants, payments, refunds, snapshot) | http://localhost:3001 |
| allocation API (seats, admit cards, QR verify, centre cancellation) | http://localhost:3002 |
| scoring API (hub uploads, attendance, review, keys, objections, normalisation) | http://localhost:3003 |
| results API (lookup, revisions, merit, departments) | http://localhost:3004 |
| notifications API (delivery receipts, reach) | http://localhost:3005 |
| Simulators: payment gateway / scan hub / SMS / WhatsApp / departments | :4001 / :4002 / :4003 / :4004 / :4005 |
| MinIO console (photos, snapshots, sheets, PDFs) | http://localhost:9001 (minioadmin / minioadmin) |

Demo data is generated on first start from a fixed seed: 20,000 applicants, 3 centres per district and 3 shifts. For full scale:

```bash
SEED_APPLICANTS=900000 SEED_CENTRES_PER_DISTRICT=15 docker compose up -d --build
docker compose down -v                       # wipe everything and start again
```

## Logins

| Role | Login | Can |
|---|---|---|
| Admin (board / controller) | `admin` / `admin123` | everything |
| Subject expert | `expert` / `expert123` | sheet review, answer keys, objection decisions |
| Finance | `finance` / `finance123` | refunds, payment audit |
| Scanning hub | `hub01` / `hub123` | uploads, attendance, roster |
| Department | `dept01` / `dept123` | its own selections and notification feed |
| Candidate | application number + date of birth | only their own data |

## Learn and test the APIs with Postman

Import [postman/ParikshaHub.postman_collection.json](postman/ParikshaHub.postman_collection.json) (plus the optional `ParikshaHub-local` environment).

- **104 requests in 10 folders**, following one exam from registration to results.
- Every request explains what it does and why. Its **Tests** tab asserts the rule involved, often one of the brief's invariants.
- **Getting started:** run folder *00 · Start here* first. It logs in every role and picks a candidate.
- **Load test:** folder *09* is built for Postman's Performance runner.
- **Regenerating:** the collection is produced by [postman/build_collection.py](postman/build_collection.py).

## Tests

```bash
docker compose run --rm --entrypoint npx runner vitest run    # unit + property-based (randomised) tests
docker compose run --rm runner list                           # the 19 scenarios
docker compose run --rm runner scenario 3 5 --seed 7          # some scenarios, another seed
docker compose run --rm runner invariants                     # every invariant, right now
docker compose run --rm runner load 30 100                    # load test: 30 s per flow, 100 concurrent users
```

## Operate it

```bash
docker compose up -d --scale admitcard-worker=4               # scale a worker
docker compose kill scoring-worker                            # hard-kill mid-job (scenarios 4 and 11 do this)
docker compose logs --no-log-prefix | grep <traceId>          # follow one request across every service
```

See [docs/operations.md](docs/operations.md) for alerts, dead letters, event replay, department outages and resets.

## Documents

| Document | What's in it |
|---|---|
| [docs/solution.md](docs/solution.md) | derived requirements, conflicts and decisions, architecture, scenario results, load numbers, limitations, AI use |
| [docs/openapi.yaml](docs/openapi.yaml) | every HTTP endpoint |
| [docs/events.md](docs/events.md) | events, versions, queues, retries |
| [docs/operations.md](docs/operations.md) | runbook |
| [docs/deployment.md](docs/deployment.md) | public demo on one VM (compose + Caddy TLS) |
| [docs/diagrams/](docs/diagrams/) | Excalidraw diagrams: `problem` (last year's failures → guarantees), `hld` (system overview), `lld` (each mechanism), `scenarios` (the 18 injected faults and how each is prevented). Open at excalidraw.com (Ctrl+O) or with the VS Code Excalidraw extension; regenerate with `python docs/diagrams/build_diagrams.py` |

## Repository map

```
packages/common     shared platform: base entity (uuid id + audit columns), outbox/inbox, queues, auth,
                    trace ids, settable clock, chaos points, event contracts + versioning
apps/registration   applicants, payments state machine, refunds, registration snapshot
apps/allocation     allocation (pure function), admit cards, QR verification, centre cancellation
apps/scoring        upload protocol, OMR reading, human review, keys, objections, re-scoring, normalisation
apps/results        merit, scheduled revisions, lookup read model, department webhooks
apps/notifications  SMS/WhatsApp with rate limits, receipts, fallback
simulators/*        payment gateway, scan hub, SMS + WhatsApp vendors, departments: each with fault switches
scenarios           scenario runner, invariant checks, load test
web                 React + shadcn/ui front end (served by nginx, proxies /api/<service>)
postman             learning/test collection + generator
```
