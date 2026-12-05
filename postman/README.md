# Learning ParikshaHub with Postman

## Import

1. Postman → **Import** → select `ParikshaHub.postman_collection.json`. Optionally also import `ParikshaHub-local.postman_environment.json`.
2. The service URLs are collection variables, so the collection works without an environment. To point it at a deployed server, edit the environment and select it.

## First run

Start the stack and give it data:

```bash
docker compose up -d --build
docker compose run --rm runner all   # optional, recommended: takes the exam from registration through to results
```

Then, in Postman:

1. Right-click **00 · Start here** → **Run folder** → **Run**. Every test should be green. This logs in all six roles and picks a real candidate. Tokens and ids are saved as collection variables (*collection → Variables* tab).
2. Open the folders in order and click **Send** on each request. For every request:
   - **Docs** (the 📄 icon): what the request does and *why* it is designed that way.
   - **Tests** tab: the rules that must hold. Many of them are the brief's invariants.
   - **Pre-request** tab, where present: e.g. building a valid OMR answer sheet with a checksum.

## A suggested learning path

| Step | Folder | What you learn |
|---|---|---|
| 1 | 01 Registration & payments | Idempotent payments; what happens when the gateway misbehaves (toggle *Gateway faults*, pay again, check the *Gateway ledger*) |
| 2 | 02 Seat allocation | Deterministic allocation; why a second COMMIT is refused; VERIFY |
| 3 | 03 Admit cards | Chunked generation, QR verification; *Cancel a centre* (⚠️) shows relocation and reissue |
| 4 | 04 Exam day | The resumable upload protocol. Edit the SVG body by one character and send it: you get **422** |
| 5 | 05 Review, keys, objections | Human review queue, objections and refunds, key versions, normalisation |
| 6 | 06 Results & departments | Publishing at a minute, revisions with reasons, wrong-DOB lookups return 404, signed department webhooks, rebuild |
| 7 | 07 Notifications | One message per candidate per channel; SMS drops recovered via WhatsApp |
| 8 | 08 Events & ops | Outbox/inbox, replay, event versions v1/v2, the shared clock |

Try breaking things on purpose:
- set `dropRate` on the SMS vendor;
- take a department down;
- advance the clock by a day.

Then re-run the folder's **Audit · … invariants** request.

## Load test in Postman

1. Send **09 · Load test → Prepare load pool** once (normal Send).
2. Right-click folder **09** → **Run folder** → **Performance** tab.
3. Choose virtual users (e.g. 100), duration (e.g. 2 min) and a *Fixed* load profile, then **Run**.
4. Postman shows requests/s, average and p90/p95/p99 response times, and the error rate per request. Each request's tests (status, < 300 ms) also count towards the error rate.

The CLI equivalent prints a markdown table for the docs:

```bash
docker compose run --rm runner load 30 100   # seconds per flow, concurrent users
```

## Reset

```bash
docker compose down -v && docker compose up -d --build
```

## Regenerate the collection

The collection is generated, so every request follows the same conventions:

```bash
python postman/build_collection.py
```
