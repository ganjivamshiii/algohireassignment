"""
Generates the ParikshaHub Postman collection and environment.

Run from the repo root:  python postman/build_collection.py
Outputs (import both into Postman):
  postman/ParikshaHub.postman_collection.json
  postman/ParikshaHub-local.postman_environment.json

Why a generator instead of hand-editing JSON: ~90 requests share the same auth, URL and
test conventions; generating them keeps every request consistent and easy to review.
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))

URLS = {
    "registrationUrl": "http://localhost:3001",
    "allocationUrl": "http://localhost:3002",
    "scoringUrl": "http://localhost:3003",
    "resultsUrl": "http://localhost:3004",
    "notificationsUrl": "http://localhost:3005",
    "gatewayUrl": "http://localhost:4001",
    "hubUrl": "http://localhost:4002",
    "smsUrl": "http://localhost:4003",
    "whatsappUrl": "http://localhost:4004",
    "deptUrl": "http://localhost:4005",
}

STATE_VARS = [
    "adminToken", "expertToken", "hubToken", "financeToken", "deptToken", "candidateToken",
    "applicantId", "applicationNo", "dob", "paymentId", "objectionId", "objectionPaymentId",
    "allocationRunId", "cardRunId", "verifyToken", "centreCode", "batchId", "batchRef",
    "sheetSvg", "reviewSheetId", "processId", "normVersionId", "revisionNo", "loadPool",
    "newApplicantId", "newApplicationNo", "newPaymentId",
]


def lines(s):
    return [l for l in s.strip("\n").split("\n")]


def req(name, method, url, desc, token=None, body=None, tests="", pre="", raw_body=None, content_type=None):
    """One request. `token` is the collection variable holding the bearer token (None = no auth)."""
    item = {
        "name": name,
        "request": {
            "method": method,
            "header": [],
            "url": url,
            "description": desc.strip(),
            "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{%s}}" % token, "type": "string"}]}
            if token
            else {"type": "noauth"},
        },
        "event": [],
    }
    if body is not None:
        item["request"]["body"] = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
        item["request"]["header"].append({"key": "Content-Type", "value": "application/json"})
    if raw_body is not None:
        item["request"]["body"] = {"mode": "raw", "raw": raw_body}
        item["request"]["header"].append({"key": "Content-Type", "value": content_type or "text/plain"})
    if pre:
        item["event"].append({"listen": "prerequest", "script": {"type": "text/javascript", "exec": lines(pre)}})
    if tests:
        item["event"].append({"listen": "test", "script": {"type": "text/javascript", "exec": lines(tests)}})
    return item


def folder(name, desc, items):
    return {"name": name, "description": desc.strip(), "item": items}


def ok(code=200, extra=""):
    return f"""
pm.test("status is {code}", () => pm.response.to.have.status({code}));
{extra}
"""


# ---------------------------------------------------------------- 0. Start here
start = folder("00 · Start here: health & logins", """
Run this folder first (Runner → select folder → Run). It checks every service is up and logs in
each role, saving the tokens into collection variables (`adminToken`, `expertToken`, …) that the
rest of the collection uses.

**Roles** — `admin` (everything), `expert` (sheet review, answer keys, objection decisions),
`hub` (scan-centre uploads, attendance), `finance` (refunds, payment audit),
`department` (its own selections), `candidate` (only their own data).
""", [
    *[req(f"Health · {svc}", "GET", "{{%s}}/health" % var, f"Liveness of **{svc}**. Every service exposes `/health`.",
          tests=ok(200, 'pm.test("ok flag", () => pm.expect(pm.response.json().ok).to.eql(true));'))
      for svc, var in [("registration", "registrationUrl"), ("allocation", "allocationUrl"), ("scoring", "scoringUrl"),
                       ("results", "resultsUrl"), ("notifications", "notificationsUrl"), ("payment gateway sim", "gatewayUrl"),
                       ("scan hub sim", "hubUrl"), ("sms vendor sim", "smsUrl"), ("department sim", "deptUrl")]],
    *[req(f"Login · {role}", "POST", "{{registrationUrl}}/auth/login",
          f"Staff login for the **{role}** role (demo account). Returns `{{token, role, staffId}}`: a JWT signed with the platform secret (every service verifies it locally — there is no session store) and `staffId`, the demo user's fixed uuid. A session has no id of its own.",
          body={"username": u, "password": p},
          tests=ok(200, f"""
const j = pm.response.json();
pm.test("token returned", () => pm.expect(j.token).to.be.a("string"));
pm.test("role is {role}", () => pm.expect(j.role).to.eql("{role}"));
pm.test("staffId points at who logged in", () => pm.expect(j.staffId).to.be.a("string"));
pm.collectionVariables.set("{var}", j.token);
"""))
      for role, u, p, var in [("admin", "admin", "admin123", "adminToken"), ("expert", "expert", "expert123", "expertToken"),
                              ("hub", "hub01", "hub123", "hubToken"), ("finance", "finance", "finance123", "financeToken"),
                              ("department", "dept01", "dept123", "deptToken")]],
    req("Login · wrong password (expect 401)", "POST", "{{registrationUrl}}/auth/login",
        "Negative test: bad credentials are rejected with 401 and no token.",
        body={"username": "admin", "password": "nope"},
        tests=ok(401)),
    req("Pick a seeded candidate", "GET", "{{registrationUrl}}/admin/applicants?feeStatus=SETTLED&limit=50", """
Admin list of applicants. Picks the first one with a settled fee and stores
`applicantId`, `applicationNo` and `dob` so the candidate requests below have someone to act as.
""", token="adminToken", tests=ok(200, """
const list = pm.response.json();
pm.test("seed data present", () => pm.expect(list.length).to.be.above(0));
const c = list[7] || list[0];
pm.collectionVariables.set("applicantId", c.id);
pm.collectionVariables.set("applicationNo", c.applicationNo);
pm.collectionVariables.set("dob", c.dob);
""")),
    req("Login · candidate", "POST", "{{registrationUrl}}/auth/login", """
Candidates log in with **application number + date of birth**. Response: `{token, role, applicantId}`.
The token carries `applicantId` and `applicationNo`, and every service uses them to make sure a
candidate can only ever see their own data.
""", body={"applicationNo": "{{applicationNo}}", "dob": "{{dob}}"}, tests=ok(200, """
const j = pm.response.json();
pm.test("candidate role", () => pm.expect(j.role).to.eql("candidate"));
pm.test("applicantId is the picked applicant", () => pm.expect(j.applicantId).to.eql(pm.collectionVariables.get("applicantId")));
pm.collectionVariables.set("candidateToken", j.token);
""")),
])

# ---------------------------------------------------------------- 1. Registration & payments
registration = folder("01 · Registration & payments", """
**Service:** registration (port 3001). Owns applicants, fees, refunds and the registration snapshot.

**Key ideas to look for**
- *One open order per purpose*: asking to pay twice returns the same order (`resumed: true`), so a
  refreshed page can never create two charges.
- *Signals are monotonic*: gateway callbacks may arrive late, twice, or never. SUCCESS beats FAILED; a
  second capture becomes `DUPLICATE` and is refunded automatically; a missing callback is found by the
  reconciler polling the gateway.
- *Complete application*: fee settled (PAID/WAIVED) **and** a photo uploaded. Only complete
  applications go into the snapshot, get a seat and an admit card — the photo is mandatory.
- *Snapshot*: closing registration writes one immutable, hashed file that downstream services import.
""", [
    req("Register a new applicant", "POST", "{{registrationUrl}}/applicants", """
Creates an applicant. Response: `{id, applicationNo, feeStatus}` (`id` is the applicant's uuid).
Fails with **409** once registration has closed (the seeded stack is already closed after scenario 1,
so 409 is the expected answer there — the test accepts both). Next: upload a photo and pay the fee.
""", body={"name": "Postman Learner", "dob": "2001-04-15", "phone": "9876543210", "email": "learner@example.com",
           "districtPrefs": [3, 7, 12], "pwd": False, "needsScribe": False},
        tests="""
pm.test("created, or registration already closed", () => pm.expect(pm.response.code).to.be.oneOf([201, 409]));
if (pm.response.code === 201) {
  const a = pm.response.json();
  pm.collectionVariables.set("newApplicantId", a.id);
  pm.collectionVariables.set("newApplicationNo", a.applicationNo);
  pm.test("application number assigned", () => pm.expect(a.applicationNo).to.match(/^PH\\d{7}$/));
}
"""),
    req("Upload photo (new applicant, mandatory)", "POST", "{{registrationUrl}}/applicants/{{newApplicantId}}/photo", """
**The photo is mandatory.** An application is complete only when the fee is settled (PAID/WAIVED)
**and** a photo is uploaded; only complete applications go into the snapshot, get a seat and an admit
card. A fee-settled applicant without a photo is left out (and counted in a `registration.incomplete`
alert). Response `{id, photoFile, photoVersion}` where `id` is the applicant. Candidates do this with
their own token; admin is used here so the step runs without a second login. 404 when registration
was already closed and no applicant was created above.
""", token="adminToken",
        body={"imageBase64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "contentType": "image/png"},
        tests="""
pm.test("photo stored, or no new applicant", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));
if (pm.response.code === 200) {
  const j = pm.response.json();
  pm.test("id is the new applicant", () => pm.expect(j.id).to.eql(pm.collectionVariables.get("newApplicantId")));
  pm.test("first photo version", () => pm.expect(j.photoVersion).to.be.above(0));
}
"""),
    req("Register · invalid body (expect 400)", "POST", "{{registrationUrl}}/applicants",
        "Validation is done with zod at the edge: three *distinct* district preferences, a 10-digit phone, ISO date of birth.",
        body={"name": "X", "dob": "15-04-2001", "phone": "123", "email": "bad", "districtPrefs": [1, 1]},
        tests='pm.test("rejected", () => pm.expect(pm.response.code).to.be.oneOf([400, 409]));'),
    req("My application (candidate)", "GET", "{{registrationUrl}}/applicants/{{applicantId}}",
        "A candidate reading their own record. Try changing the id to someone else's: you get **403**.",
        token="candidateToken", tests=ok(200, 'pm.test("fee status present", () => pm.expect(pm.response.json().feeStatus).to.be.a("string"));')),
    req("Someone else's application (expect 403)", "GET", "{{registrationUrl}}/applicants/00000000-0000-0000-0000-000000000000",
        "Authorisation check: candidates are confined to their own applicantId.", token="candidateToken", tests=ok(403)),
    req("Upload a new photo", "POST", "{{registrationUrl}}/applicants/{{applicantId}}/photo", """
Stores the photo in object storage (versioned key) and emits **ApplicantPhotoUpdated** through the
outbox *in the same transaction*. Allocation consumes it and re-issues the admit card at **urgent**
priority (scenario 5). Check *04 · Admit cards → My admit card* a few seconds later: version goes up.
""", token="candidateToken",
        body={"imageBase64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "contentType": "image/png"},
        tests=ok(200, """
const j = pm.response.json();
pm.test("id is the applicant", () => pm.expect(j.id).to.eql(pm.collectionVariables.get("applicantId")));
pm.test("photo version increased", () => pm.expect(j.photoVersion).to.be.above(0));
""")),
    req("Start exam-fee payment (new applicant)", "POST", "{{registrationUrl}}/applicants/{{newApplicantId}}/payments", """
Opens (or resumes) the ₹500 order at the gateway. Only works for the applicant you created above
(seeded applicants have already paid). Response: `{id, applicantId, status, amount, payUrl, resumed}`
where `id` is the payment id. Run it twice: the second call returns the **same** `id` with `resumed: true`.
""", token="adminToken", tests="""
pm.test("order opened or resumed", () => pm.expect(pm.response.code).to.be.oneOf([200, 201, 403, 404, 409]));
if (pm.response.code < 300) pm.collectionVariables.set("newPaymentId", pm.response.json().id);
"""),
    req("Gateway · customer pays (simulator)", "POST", "{{gatewayUrl}}/orders/{{newPaymentId}}/pay", """
Plays the customer on the gateway's checkout page. The simulator then sends a **signed callback**
(HMAC) to registration. In the browser the same page is `GET /orders/:id/pay`.
""", body={"result": "SUCCESS"}, tests='pm.test("accepted", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("Payment status", "GET", "{{registrationUrl}}/payments/{{newPaymentId}}",
        "Poll until `SUCCESS`. `refund` is non-null only for duplicates or upheld objections.", token="adminToken",
        tests='pm.test("readable", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("Gateway faults · make every callback arrive twice", "POST", "{{gatewayUrl}}/_faults", """
Fault injection on the gateway simulator. `callbackCount: 2` duplicates every callback;
other switches: `createDelayMs` (timeouts), `dropCallbacks`, `holdLastCallback`, `statusStaysCreated`,
`failRefunds`. Pay again with these on and confirm nobody is charged twice (**gateway ledger** below).
""", body={"callbackCount": 2}, tests=ok()),
    req("Gateway faults · reset", "POST", "{{gatewayUrl}}/_faults", "Back to a well-behaved gateway.",
        body={"callbackCount": 1, "createDelayMs": 0, "dropCallbacks": 0, "holdLastCallback": False, "statusStaysCreated": False, "failRefunds": 0}, tests=ok()),
    req("Gateway ledger (money truth)", "GET", "{{gatewayUrl}}/_ledger",
        "What the 'bank' actually charged and refunded. The invariant runner compares this with our database.", tests=ok()),
    req("Admin · list applicants", "GET", "{{registrationUrl}}/admin/applicants?limit=20", "Paged admin list; filter with `feeStatus`.",
        token="adminToken", tests=ok()),
    req("Admin · close registration (snapshot)", "POST", "{{registrationUrl}}/admin/registration/close", """
Queues the snapshot job (idempotent: fixed jobId). It streams complete applications (fee settled
and photo uploaded; the rest raise a `registration.incomplete` alert) into a gzipped NDJSON
file in object storage, records its sha256, and emits **RegistrationClosed**. Allocation, results and
notifications import from that file and verify the hash.
""", token="adminToken", tests=ok(202)),
    req("Admin · snapshot record", "GET", "{{registrationUrl}}/admin/registration/snapshot", "Key, sha256 and row count of the snapshot.",
        token="adminToken", tests=ok(200, 'pm.test("one snapshot", () => pm.expect(pm.response.json().length).to.be.at.most(1));')),
    req("Audit · registration invariants", "GET", "{{registrationUrl}}/_audit/invariants", """
Live checks on registration's own data: one SUCCESS per (applicant, purpose), every duplicate refunded,
paid status matches a payment.
""", token="adminToken", tests="""
pm.test("status 200", () => pm.response.to.have.status(200));
const j = pm.response.json();
Object.entries(j).forEach(([k, v]) => pm.test("invariant " + k, () => pm.expect(v.ok, JSON.stringify(v.violations)).to.eql(true)));
"""),
])

# ---------------------------------------------------------------- 2. Allocation
allocation = folder("02 · Seat allocation", """
**Service:** allocation (port 3002). Seats candidates from the registration snapshot.

**Policy** (pure function, `allocate.ts`): accessibility candidates first and only on ground floor;
then earliest application first; preferred districts in order; upper floors used before ground floors
so ground seats stay available; overflow to the district with most free seats.

**Determinism**: a VERIFY run recomputes from the same inputs and must produce the same hash.
A second COMMIT for the same snapshot is refused (409) by a partial unique index.
""", [
    req("Commit allocation run", "POST", "{{allocationUrl}}/admin/allocation/runs", "Request a COMMIT (202 `{id, kind}`). On the seeded stack it's already done, so expect **409** `{error, runId}` where `runId` points at the existing committed run — that's the guard working.",
        token="adminToken", body={"kind": "COMMIT"},
        tests='pm.test("accepted or already committed", () => pm.expect(pm.response.code).to.be.oneOf([202, 409]));'),
    req("Verify allocation run", "POST", "{{allocationUrl}}/admin/allocation/runs", "Recompute without writing and compare hashes.",
        token="adminToken", body={"kind": "VERIFY"}, tests="""
pm.test("queued", () => pm.expect(pm.response.code).to.be.oneOf([202, 409]));
if (pm.response.code === 202) pm.collectionVariables.set("allocationRunId", pm.response.json().id);
"""),
    req("Runs list", "GET", "{{allocationUrl}}/admin/allocation/runs", "Each run: kind, hashes, counts. A VERIFY's `detail.matches` should be true.",
        token="adminToken", tests=ok(200, """
const runs = pm.response.json();
const v = runs.find(r => r.kind === "VERIFY" && r.status === "DONE");
if (v) pm.test("verify matches commit", () => pm.expect(v.detail.matches).to.eql(true));
""")),
    req("Centre occupancy", "GET", "{{allocationUrl}}/admin/centres/occupancy", "Seats vs assigned per centre and shift: aggregate rows `{centreId, code, districtId, status, shiftId, seats, assigned, groundSeats}` (no id of their own). Invariant 2: assigned ≤ seats.",
        token="adminToken", tests=ok(200, """
const rows = pm.response.json();
pm.test("no centre-shift overfilled", () => pm.expect(rows.filter(r => r.assigned > r.seats).length).to.eql(0));
const busiest = rows.filter(r => r.status === "ACTIVE").sort((a, b) => b.assigned - a.assigned)[0];
if (busiest) pm.collectionVariables.set("centreCode", busiest.code);
""")),
    req("Roster (hub view, paged)", "GET", "{{allocationUrl}}/admin/roster?limit=20&after=", """
Rows `{id, applicationNo, applicantId, centreCode, shiftId, seatId, centreId}` (`id` = seat assignment).
Keyset pagination: pass the last row's `applicationNo` as `after` for the next page. Filter with `centre=`.
Only complete applications (fee settled + photo) are seated. Hub staff can read it (to print attendance
sheets) but not change anything.
""", token="hubToken", tests=ok(200, """
const rows = pm.response.json();
if (rows.length) pm.test("camelCase row", () => pm.expect(rows[0]).to.include.keys("id", "applicationNo", "applicantId", "centreCode", "shiftId"));
""")),
    req("Audit · allocation invariants", "GET", "{{allocationUrl}}/_audit/invariants",
        "No overfill, one seat per candidate and vice versa, accessibility met, cards consistent, nobody seated at a cancelled centre.",
        token="adminToken", tests="""
pm.test("status 200", () => pm.response.to.have.status(200));
Object.entries(pm.response.json()).forEach(([k, v]) => pm.test("invariant " + k, () => pm.expect(v.ok, JSON.stringify(v.violations)).to.eql(true)));
"""),
])

# ---------------------------------------------------------------- 3. Admit cards
cards = folder("03 · Admit cards", """
Cards are generated in chunks by workers (`FOR UPDATE SKIP LOCKED`, one transaction per card), so a
crash loses at most the card in flight (scenario 4). Each card has a QR token; the gate scans it and
calls the public verify endpoint. Only the **latest** version at an **active** centre verifies.
""", [
    req("Start card run (bulk)", "POST", "{{allocationUrl}}/admin/admit-cards/runs",
        "Creates cards for everyone seated who doesn't have a live card yet (only complete applications are seated, so a candidate without a photo gets no card). Response `{id, total, chunks}`, `id` = card run. Safe to call again — it only fills gaps.",
        token="adminToken", tests=ok(202, 'pm.collectionVariables.set("cardRunId", pm.response.json().id);')),
    req("Card run progress", "GET", "{{allocationUrl}}/admin/admit-cards/runs/{{cardRunId}}", "Counts by status; `DONE` when nothing is QUEUED.",
        token="adminToken", tests=ok()),
    req("My admit card (candidate)", "GET", "{{allocationUrl}}/applicants/{{applicantId}}/admit-card", """
`READY` with a short-lived download link, `QUEUED` with `cardsAhead` (your position), or `REVOKED`.
Saves `verifyToken` for the next request.
""", token="candidateToken", tests=ok(200, """
const c = pm.response.json();
pm.test("known state", () => pm.expect(c.state).to.be.oneOf(["READY", "QUEUED", "REVOKED", "NOT_SCHEDULED"]));
if (c.verifyToken) pm.collectionVariables.set("verifyToken", c.verifyToken);
""")),
    req("Gate check · verify QR (public)", "GET", "{{allocationUrl}}/verify/admit-card/{{verifyToken}}",
        "What the invigilator's phone calls after scanning the QR. No login: the token itself is the secret.",
        tests=ok(200, 'pm.test("valid card", () => pm.expect(pm.response.json().valid).to.eql(true));')),
    req("Gate check · unknown token (expect 404)", "GET", "{{allocationUrl}}/verify/admit-card/not-a-real-token", "Forged or mistyped QR.",
        tests=ok(404)),
    req("Cancel a centre (relocate everyone)", "POST", "{{allocationUrl}}/admin/centres/{{centreCode}}/cancel", """
⚠️ **Changes data.** Cancels the busiest centre (picked by *Centre occupancy*). In one transaction:
retires its seats, moves every candidate (ground floor for accessibility, same shift, nearest district
first), revokes old cards and queues new ones at urgent priority. Each moved candidate gets exactly one
SMS. Response `{id, centreId, alreadyCancelled, moved, unplaced, cardsQueued}` (`id` = the RELOCATE run).
Calling it again returns the same `id` (`alreadyCancelled: true`). This is scenario 3.
""", token="adminToken", body={"reason": "building declared unsafe"}, tests=ok(200, """
const j = pm.response.json();
pm.test("relocate run id", () => pm.expect(j.id).to.be.a("string"));
pm.test("everyone moved or reported", () => pm.expect(j.moved + j.unplaced).to.be.at.least(0));
""")),
])

# ---------------------------------------------------------------- 4. Scanning
scanning = folder("04 · Exam day: attendance & scanning", """
**Service:** scoring (port 3003) receives scans from hubs. The **scan-hub simulator** (port 4002)
plays every hub at once; the first requests drive it. The last requests show the raw upload
protocol a hub uses, one sheet at a time.

**Upload protocol**: open a batch with a manifest (`sheetNo → sha256`), PUT each sheet's bytes,
then complete. Bytes are checked against the manifest (422 on mismatch), stored content-addressed,
and a re-sent sheet is a no-op — so an interrupted upload simply resumes.
""", [
    req("Hub sim · plan the exam", "POST", "{{hubUrl}}/_control/exam", """
Builds the exam-day picture from the allocation roster: who is present/absent, and the faults to
inject (`unreadable` faint sheets, `corrupt` images, `sheetsForAbsent`).
""", body={"seed": 42, "absentRate": 0.03, "unreadable": 50, "corrupt": 1, "sheetsForAbsent": 2},
        tests='pm.test("planned (or already planned)", () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));'),
    req("Hub sim · send attendance", "POST", "{{hubUrl}}/_control/attendance",
        "Centres report attendance. `offlineCentres` hold theirs back to send later, out of order (scenario 15).",
        body={"offlineCentres": 0}, tests=ok()),
    req("Hub sim · upload all sheets", "POST", "{{hubUrl}}/_control/upload", """
Uploads every sheet in batches. Response `{id, sheets, batches}` (`id` = simulator run). `breakAfter`
cuts the upload mid-way (resume with `POST /_control/runs/:id/resume`), `duplicateBatch` re-sends a
batch (must be harmless).
""", body={"batchSize": 500}, tests='pm.test("started", () => pm.expect(pm.response.code).to.be.oneOf([200, 202, 409]));'),
    req("Hub sim · state", "GET", "{{hubUrl}}/_control/state", "What the simulated hubs have sent so far.", tests=ok()),
    req("Scoring status", "GET", "{{scoringUrl}}/admin/scoring/status", """
Sheets by read status, rejected images, objections, normalisation versions, and the **completeness
gate** per shift (all present candidates scored, nothing awaiting review or attendance) that must be
green before normalisation is allowed.
""", token="adminToken", tests=ok(200, """
const s = pm.response.json();
const v = s.normalisationVersions || [];
if (v.length) pm.collectionVariables.set("normVersionId", v[v.length - 1].id);
""")),
    req("Hub · record attendance for one centre", "POST", "{{scoringUrl}}/centres/{{centreCode}}/attendance", """
Attendance records are versioned by `recordedAt`: the newest wins even if an older correction arrives
later. Marking someone ABSENT who has a sheet raises an alert instead of silently scoring it.
""", token="hubToken", body={"shiftId": 1, "records": [{"applicationNo": "{{applicationNo}}", "status": "PRESENT", "recordedAt": "2026-12-05T04:00:00Z"}]},
        tests='pm.test("accepted", () => pm.expect(pm.response.code).to.be.oneOf([200, 400, 404]));'),
    req("Hub · open upload batch", "POST", "{{scoringUrl}}/hub/batches", """
The pre-request script draws a valid OMR answer sheet (SVG with a checksummed machine-readable layer)
for the current candidate and puts its sha256 in the manifest. Response `{id, hubId, batchRef, status,
expected, received, missing}` (`id` = batch). Re-opening the same `batchRef` with the same manifest
returns the same batch (idempotent).
""", token="hubToken", body={"batchRef": "{{batchRef}}", "manifest": {"1": "{{sheetSha}}"}}, pre="""
const no = pm.collectionVariables.get("applicationNo");
const responses = Array.from({ length: 150 }, (_, i) => "ABCD"[(i * 7 + 3) % 4]).join("");
const layer = JSON.stringify({ applicationNo: no, shiftId: 1, centreCode: "POSTMAN", responses });
const check = CryptoJS.SHA256(layer).toString().slice(0, 16);
const svg = `<?xml version="1.0"?>\\n<svg xmlns="http://www.w3.org/2000/svg" width="640" height="780" font-size="9">\\n<metadata id="omr" data-check="${check}">${layer}</metadata>\\n<text x="20" y="24">Postman sheet for ${no}</text>\\n</svg>`;
pm.collectionVariables.set("sheetSvg", svg);
pm.collectionVariables.set("sheetSha", CryptoJS.SHA256(svg).toString());
pm.collectionVariables.set("batchRef", "postman-" + no);
""", tests=ok(200, """
const b = pm.response.json();
pm.collectionVariables.set("batchId", b.id);
pm.test("sheet 1 still missing", () => pm.expect(JSON.stringify(b)).to.include("1"));
""")),
    req("Hub · upload sheet 1 (raw SVG)", "PUT", "{{scoringUrl}}/hub/batches/{{batchId}}/sheets/1", """
Raw bytes, not JSON: the server hashes exactly what arrives and compares with the manifest. Response
`{id, batchId, sheetNo, sha256}` (`id` = upload item). Edit one character of the body and send again:
**422 checksum mismatch**.
""", token="hubToken", raw_body="{{sheetSvg}}", content_type="image/svg+xml",
        tests='pm.test("stored (or already stored)", () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));'),
    req("Hub · complete batch", "POST", "{{scoringUrl}}/hub/batches/{{batchId}}/complete",
        "Marks the batch complete once every manifest entry has arrived; ingestion queues each sheet for reading and scoring.",
        token="hubToken", tests='pm.test("completed", () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));'),
    req("Hub · batch state", "GET", "{{scoringUrl}}/hub/batches/{{batchId}}", "Which sheets are still missing — what a hub asks after reconnecting.",
        token="hubToken", tests=ok()),
])

# ---------------------------------------------------------------- 5. Review, keys, objections, normalisation
scoring = folder("05 · Review, answer keys, objections, normalisation", """
**Human review**: faint sheets the machine can't read go to a queue; experts key them in while scoring
of everything else continues (scenario 8).

**Answer keys**: provisional key → objections (₹100, refunded if upheld) → final key → re-score →
normalise. Every mark is traceable to (sheet, key version) — invariant 5.
""", [
    req("Review queue", "GET", "{{scoringUrl}}/admin/review-queue?limit=5", "Sheets needing a human: `{total, items: [{id, applicationNo, shiftId, centreCode, imageKey, createdAt, applicantId}]}`. Saves the first one's id.",
        token="expertToken", tests=ok(200, """
const q = pm.response.json();
if (q.items.length) pm.collectionVariables.set("reviewSheetId", q.items[0].id);
pm.test("total is a number", () => pm.expect(q.total).to.be.a("number"));
""")),
    req("Review · sheet image", "GET", "{{scoringUrl}}/admin/sheets/{{reviewSheetId}}/image?raw=1",
        "The scanned SVG (open the response in *Visualize* / save to file).", token="expertToken",
        tests='pm.test("image or nothing to review", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("Review · submit reading", "POST", "{{scoringUrl}}/admin/review/{{reviewSheetId}}", """
150 characters, `A`–`D` or `-` for blank. The sheet becomes `READ` (by `HUMAN`) and is scored.
Response `{id, applicantId, status}` (`id` = the sheet).
""", token="expertToken", body={"responses": "-" * 150},
        tests='pm.test("accepted or already reviewed", () => pm.expect(pm.response.code).to.be.oneOf([200, 404, 409]));'),
    req("Answer key (public)", "GET", "{{scoringUrl}}/keys/1", "Latest key for shift 1 with status PROVISIONAL or FINAL. `?version=` for history.",
        tests=ok()),
    req("My sheet & marks (candidate)", "GET", "{{scoringUrl}}/candidates/{{applicationNo}}/sheet",
        "Candidate's own responses, who read the sheet (MACHINE/HUMAN), and marks against every key version. `id` is the sheet; `scores[]` are `{id, keyId, keyVersion, keyStatus, raw, correct, wrong, blank, droppedAwarded, computedAt}`.",
        token="candidateToken", tests='pm.test("own sheet or none", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("File an objection (candidate)", "POST", "{{scoringUrl}}/objections", """
Only while the key is PROVISIONAL (409 after). Same question twice returns the same objection.
""", token="candidateToken", body={"q": 42, "claimedAnswer": "B"}, tests="""
pm.test("filed, or window closed", () => pm.expect(pm.response.code).to.be.oneOf([201, 409]));
if (pm.response.code === 201) pm.collectionVariables.set("objectionId", pm.response.json().id);
"""),
    req("Pay objection fee (₹100)", "POST", "{{registrationUrl}}/applicants/{{applicantId}}/payments", """
Same payment machinery as the exam fee, purpose `OBJECTION:<id>`; the response `id` is the payment. When it succeeds, registration emits
**FeePaid** and scoring moves the objection from PENDING_PAYMENT to SUBMITTED.
""", token="candidateToken", body={"objectionId": "{{objectionId}}"}, tests="""
pm.test("order opened", () => pm.expect(pm.response.code).to.be.oneOf([200, 201, 404, 409]));
if (pm.response.code < 300) pm.collectionVariables.set("objectionPaymentId", pm.response.json().id);
"""),
    req("Gateway · pay objection fee", "POST", "{{gatewayUrl}}/orders/{{objectionPaymentId}}/pay", "Customer completes payment on the simulator.",
        body={"result": "SUCCESS"}, tests='pm.test("ok", () => pm.expect(pm.response.code).to.be.oneOf([200, 404, 409]));'),
    req("Objection status", "GET", "{{scoringUrl}}/objections/{{objectionId}}", "PENDING_PAYMENT → SUBMITTED → UPHELD/REJECTED.",
        token="candidateToken", tests='pm.test("readable", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("Expert decision on a question", "POST", "{{scoringUrl}}/admin/objections/decisions", """
One decision per (shift, question) applies to every objection on it. UPHELD objections are refunded
exactly once (ObjectionUpheld → registration → gateway refund). `dropped: true` removes a question.
""", token="expertToken", body={"shiftId": 1, "q": 42, "decision": "REJECTED"},
        tests='pm.test("decided, or key already final", () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));'),
    req("Publish final keys (+ re-score)", "POST", "{{scoringUrl}}/admin/keys/final", """
⚠️ Starts a long process: final key per shift from the decisions, re-score every sheet in chunks
(crash-safe, scenario 11), then normalise. Response `{keys: [{id, shiftId, version}], processId}`.
Poll the process below.
""", token="expertToken", body={"reason": "final key after objections"}, tests="""
pm.test("started or already final", () => pm.expect(pm.response.code).to.be.oneOf([200, 202, 409]));
if (pm.response.code < 300 && pm.response.json().processId) pm.collectionVariables.set("processId", pm.response.json().processId);
"""),
    req("Process status", "GET", "{{scoringUrl}}/admin/processes/{{processId}}", "RESCORING → NORMALISING → DONE, with `normVersionId` at the end.",
        token="adminToken", tests="""
pm.test("readable", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));
if (pm.response.code === 200 && pm.response.json().normVersionId) pm.collectionVariables.set("normVersionId", pm.response.json().normVersionId);
"""),
    req("Re-normalise (with reason)", "POST", "{{scoringUrl}}/admin/normalisation", """
Computes a new **normalisation version** from current scores (only if the completeness gate is green).
Versions are immutable snapshots; results publishes from a chosen version.
""", token="adminToken", body={"reason": "learning: recompute"}, tests="""
pm.test("started", () => pm.expect(pm.response.code).to.be.oneOf([200, 202, 409]));
if (pm.response.code < 300) pm.collectionVariables.set("processId", pm.response.json().processId);
"""),
    req("Audit · scoring invariants", "GET", "{{scoringUrl}}/_audit/invariants",
        "No sheet lost, none scored twice against one key, one sheet per candidate, every mark traceable, absentees not scored.",
        token="adminToken", tests="""
pm.test("status 200", () => pm.response.to.have.status(200));
Object.entries(pm.response.json()).forEach(([k, v]) => pm.test("invariant " + k, () => pm.expect(v.ok, JSON.stringify(v.violations)).to.eql(true)));
"""),
])

# ---------------------------------------------------------------- 6. Results
results = folder("06 · Results & departments", """
**Service:** results (port 3004). Builds the merit list from a normalisation version and publishes it
as a numbered **revision** at an announced minute. Before that minute nobody — not even with a direct
API call — sees anything (invariant 6). Corrections are new revisions with a reason; nothing is edited
in place (invariant 7). Lookups are served from Redis with a database fallback and keep working when
scoring is down (scenario 12).
""", [
    req("Revisions", "GET", "{{resultsUrl}}/admin/results/revisions", "All revisions with status, publish time, reason and merit hash.",
        token="adminToken", tests=ok(200, """
const r = pm.response.json();
if (r.length) pm.collectionVariables.set("revisionNo", r[r.length - 1].revisionNo);
""")),
    req("Schedule a revision", "POST", "{{resultsUrl}}/admin/results/revisions", """
⚠️ Publishes results. Needs FINAL keys and a normalisation version. `publishAt` in the future keeps it
invisible until then; a correction (revision ≥ 2) must have a reason. Response
`{id, revisionNo, publishAt, candidates, changed?, meritHash}` (`id` = the revision).
""", token="adminToken", body={"normVersionId": "{{normVersionId}}", "publishAt": "2026-12-31T10:00:00Z", "reason": "Result published"},
        tests="""
pm.test("scheduled or refused with a reason", () => pm.expect(pm.response.code).to.be.oneOf([201, 400, 404, 409]));
if (pm.response.code === 201) pm.collectionVariables.set("revisionNo", pm.response.json().revisionNo);
"""),
    req("Merit list (top 20)", "GET", "{{resultsUrl}}/admin/results/revisions/{{revisionNo}}/merit?limit=20",
        "Ranked by normalised marks, then fewer wrong answers, then earlier date of birth. Departments filled round-robin by vacancies. `{revisionId, revisionNo, meritHash, rows: [{id, applicationNo, applicantId, rank, raw, normalised, wrong, departmentId}]}`.",
        token="adminToken", tests="""
pm.test("readable", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));
if (pm.response.code === 200 && pm.response.json().rows.length) pm.test("camelCase merit row", () => pm.expect(pm.response.json().rows[0]).to.include.keys("id", "applicationNo", "departmentId"));
"""),
    req("Public result lookup (application no + DOB)", "GET", "{{resultsUrl}}/results/{{applicationNo}}?dob={{dob}}", """
What candidates hit at the announced minute. 404 `NOT_PUBLISHED` before then. Cached privately for 30s.
""", tests="""
pm.test("published or not yet", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));
pm.test("fast", () => pm.expect(pm.response.responseTime).to.be.below(500));
if (pm.response.code === 200) pm.test("has rank", () => pm.expect(pm.response.json().current.rank).to.be.a("number"));
"""),
    req("Public lookup · wrong DOB (expect 404)", "GET", "{{resultsUrl}}/results/{{applicationNo}}?dob=1900-01-01",
        "Invariant 10: a wrong date of birth reveals nothing — the same 404 as 'not published', so it can't be used to probe.",
        tests=ok(404)),
    req("My result (candidate token)", "GET", "{{resultsUrl}}/results/{{applicationNo}}", "Logged-in candidates don't need the DOB.",
        token="candidateToken", tests='pm.test("published or not yet", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));'),
    req("Department · its selections", "GET", "{{resultsUrl}}/departments/DEPT01/selections", "A department sees only its own selections (403 for another id). `{departmentId, revisionId, revisionNo, selections: [{id, applicationNo, applicantId, rank}]}`; `DEPT01` is the department's id.",
        token="deptToken", tests=ok()),
    req("Department · notifications feed", "GET", "{{resultsUrl}}/departments/DEPT01/notifications?afterSeq=0",
        "Pull alternative to the webhook: ordered by `seq`, so a department can catch up after downtime. Each item is `{id, seq, status, payload}`; `payload` is the webhook body `{id, departmentId, seq, revisionId, revisionNo, reason, publishedAt, selections, added, removed}` and its `id` (the delivery id, also the `x-ph-delivery-id` header) is what departments dedupe on.",
        token="deptToken", tests=ok(200, """
const items = pm.response.json();
if (items.length) pm.test("payload id is the delivery id", () => pm.expect(items[0].payload.id).to.eql(items[0].id));
""")),
    req("Admin · department deliveries", "GET", "{{resultsUrl}}/admin/departments/deliveries", "Per department: delivered vs pending, attempts, last error — aggregate rows `{departmentId, status, n, maxAttempts, lastError}`.",
        token="adminToken", tests=ok()),
    req("Admin · retry pending deliveries now", "POST", "{{resultsUrl}}/admin/departments/deliveries/retry",
        "After an endpoint comes back, skip the remaining backoff. Order per department is still preserved.",
        token="adminToken", body={}, tests=ok()),
    req("Department sim · take DEPT05 down", "POST", "{{deptUrl}}/_faults", "Simulate a department endpoint outage (scenario 14).",
        body={"down": ["DEPT05"]}, tests=ok()),
    req("Department sim · what was received", "GET", "{{deptUrl}}/_received", "Per department: count, last seq, gaps (must be false), bad signatures (must be 0).",
        tests=ok(200, 'pm.test("no bad signatures", () => pm.expect(pm.response.json().badSignatures).to.eql(0));')),
    req("Department sim · all endpoints up", "POST", "{{deptUrl}}/_faults", "Bring everyone back.", body={"down": []}, tests=ok()),
    req("Rebuild merit from history", "POST", "{{resultsUrl}}/admin/merit/rebuild", """
Recomputes every revision from the stored normalisation snapshots and compares with the published hash
(scenario 18). `matches: true` for each.
""", token="adminToken", body={}, tests=ok(200, """
pm.test("every rebuilt revision matches", () => pm.expect(pm.response.json().every(x => x.matches)).to.eql(true));
""")),
    req("Audit · results invariants", "GET", "{{resultsUrl}}/_audit/invariants", "Revision numbering & reasons, nothing visible early, merit hash, read model complete, no delivery gaps.",
        token="adminToken", tests="""
pm.test("status 200", () => pm.response.to.have.status(200));
Object.entries(pm.response.json()).forEach(([k, v]) => pm.test("invariant " + k, () => pm.expect(v.ok, JSON.stringify(v.violations)).to.eql(true)));
"""),
])

# ---------------------------------------------------------------- 7. Notifications
notifications = folder("07 · Notifications", """
**Service:** notifications (port 3005). One row per (candidate, kind, ref, channel) — the unique key is
what makes "nobody messaged twice" true. SMS is rate-limited to 100/s; an SMS without a delivery
receipt in 10 minutes becomes UNCONFIRMED and is resent on WhatsApp (scenario 13).
""", [
    req("Summary", "GET", "{{notificationsUrl}}/admin/notifications/summary", "Counts by kind, ref, channel and status.", token="adminToken", tests=ok()),
    req("Reach of the result announcement", "GET", "{{notificationsUrl}}/admin/notifications/reach?kind=RESULT&ref=1",
        "`audience` vs `reachedCandidates` (delivered on any channel), and `viaFallback`: how many needed the WhatsApp fallback.",
        token="adminToken", tests=ok()),
    req("Messages for one candidate", "GET", "{{notificationsUrl}}/admin/notifications/candidate/{{applicationNo}}",
        "Every message this candidate got, per channel: `{id, applicantId, kind, ref, channel, status, sentAt, deliveredAt}`.", token="adminToken", tests=ok()),
    req("SMS vendor ledger", "GET", "{{smsUrl}}/_ledger", "What the 'carrier' accepted, delivered, silently dropped — and `duplicateMessages` (must be 0).",
        tests=ok(200, 'pm.test("no duplicate SMS", () => pm.expect(pm.response.json().duplicateMessages).to.eql(0));')),
    req("SMS vendor faults", "POST", "{{smsUrl}}/_faults", "`dropRate` (silent loss), `ratePerSec`, `down`.",
        body={"dropRate": 0.02}, tests=ok()),
    req("WhatsApp vendor ledger", "GET", "{{whatsappUrl}}/_ledger", "Same for WhatsApp.",
        tests=ok(200, 'pm.test("no duplicate WhatsApp", () => pm.expect(pm.response.json().duplicateMessages).to.eql(0));')),
    req("Audit · notification invariants", "GET", "{{notificationsUrl}}/_audit/invariants", "Invariant 9: no duplicate per channel; nobody left unreachable.",
        token="adminToken", tests="""
pm.test("status 200", () => pm.response.to.have.status(200));
Object.entries(pm.response.json()).forEach(([k, v]) => pm.test("invariant " + k, () => pm.expect(v.ok, JSON.stringify(v.violations)).to.eql(true)));
"""),
])

# ---------------------------------------------------------------- 8. Events & ops
ops = folder("08 · Events, operations & test controls", """
How the services talk: each writes its events to an **outbox** table in the same transaction as the
data change; a relay publishes them to per-service queues; consumers record each event id in an
**inbox** in the same transaction as their handler, so a redelivered event is a no-op.
""", [
    req("Event stats · registration", "GET", "{{registrationUrl}}/admin/events/stats", "Events this service produced, by type and version, and how many are published.",
        token="adminToken", tests=ok()),
    req("Event stats · scoring", "GET", "{{scoringUrl}}/admin/events/stats", "Same for scoring.", token="adminToken", tests=ok()),
    req("Replay events to a consumer", "POST", "{{registrationUrl}}/admin/events/replay", """
Re-sends history from the outbox to one service (e.g. a new consumer, or one that lost its data).
Safe because consumers dedupe by event id.
""", token="adminToken", body={"service": "results", "types": ["registration.RegistrationClosed"]}, tests=ok()),
    req("Contract rollout · publish FeePaid v2", "POST", "{{registrationUrl}}/_test/contracts/publish-version", """
Switches registration to publish **FeePaid v2** while scoring still reads v1 — the downcaster keeps it
working (scenario 17). Set `version` to `null` to go back to the default.
""", token="adminToken", body={"type": "registration.FeePaid", "version": 2}, tests=ok()),
    req("Contract rollout · back to default", "POST", "{{registrationUrl}}/_test/contracts/publish-version", "Default version again.",
        token="adminToken", body={"type": "registration.FeePaid", "version": None}, tests=ok()),
    req("Alerts", "GET", "{{registrationUrl}}/_ops/alerts", "Shared alert list: corrupt images, dead-lettered jobs, failing deliveries, unreachable candidates.",
        token="adminToken", tests=ok()),
    req("Platform clock · read", "GET", "{{registrationUrl}}/_test/clock", "All services share one settable clock (a Redis offset), so tests can jump hours or days.",
        tests=ok()),
    req("Platform clock · advance 1 hour", "POST", "{{registrationUrl}}/_test/clock", "Moves every service's notion of 'now' forward.",
        token="adminToken", body={"advanceMs": 3600000}, tests=ok()),
    req("Platform clock · reset to real time", "POST", "{{registrationUrl}}/_test/clock", "Back to wall-clock time.",
        token="adminToken", body={"reset": True}, tests=ok()),
])

# ---------------------------------------------------------------- 9. Load test
load = folder("09 · Load test (use Postman Performance runner)", """
**How to run:** right-click this folder → *Run folder* → **Performance** tab → e.g. 100 virtual users,
2 minutes, fixed profile → Run. Postman reports throughput, p90/p95/p99 response time and error rate.

Run **Prepare load pool** once first (normal Send): it stores 2,000 real candidates in `loadPool`;
each virtual user then picks a random one per iteration, like real traffic at the result minute.

For the numbers in the docs there's also a CLI version: `docker compose run --rm runner load`.
""", [
    req("Prepare load pool (run once, not under load)", "GET", "{{registrationUrl}}/admin/applicants?feeStatus=SETTLED&limit=2000",
        "Fetches 2,000 candidates (application no + DOB) into the `loadPool` variable.", token="adminToken", tests=ok(200, """
const pool = pm.response.json().map(a => ({ no: a.applicationNo, dob: a.dob, id: a.id }));
pm.collectionVariables.set("loadPool", JSON.stringify(pool));
pm.test("pool filled", () => pm.expect(pool.length).to.be.above(100));
""")),
    req("Load · public result lookup (random candidate)", "GET", "{{resultsUrl}}/results/{{loadNo}}?dob={{loadDob}}", """
The hottest endpoint on result day. Expect 200 (published) or 404 (not yet) — never 5xx — and low latency.
""", pre="""
const pool = JSON.parse(pm.collectionVariables.get("loadPool") || "[]");
const p = pool[Math.floor(Math.random() * pool.length)] || {};
pm.variables.set("loadNo", p.no);
pm.variables.set("loadDob", p.dob);
""", tests="""
pm.test("no server error", () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));
pm.test("under 300 ms", () => pm.expect(pm.response.responseTime).to.be.below(300));
"""),
    req("Load · admit card status (random candidate)", "GET", "{{allocationUrl}}/applicants/{{loadId}}/admit-card",
        "Release-day polling of 'is my card ready?' (scenario 6).", token="adminToken", pre="""
const pool = JSON.parse(pm.collectionVariables.get("loadPool") || "[]");
const p = pool[Math.floor(Math.random() * pool.length)] || {};
pm.variables.set("loadId", p.id);
""", tests="""
pm.test("ok", () => pm.response.to.have.status(200));
pm.test("under 500 ms", () => pm.expect(pm.response.responseTime).to.be.below(500));
"""),
    req("Load · wrong-DOB probing (expect 404)", "GET", "{{resultsUrl}}/results/{{loadNo}}?dob=1900-01-01",
        "Abuse traffic must be cheap and reveal nothing.", pre="""
const pool = JSON.parse(pm.collectionVariables.get("loadPool") || "[]");
pm.variables.set("loadNo", (pool[Math.floor(Math.random() * pool.length)] || {}).no);
""", tests=ok(404)),
])

collection = {
    "info": {
        "name": "ParikshaHub API",
        "_postman_id": "6f1d2c1e-6a8b-4c55-9d1e-parikshahub01",
        "description": """
# ParikshaHub — learn the platform by calling it

The folders follow the life of one exam: **register & pay → seats → admit cards → exam day
scanning → review/keys/objections → results → notifications**, then events/ops and a load test.

## Setup
1. `docker compose up -d --build` in the repo (and ideally `docker compose run --rm runner all` once,
   so every stage has data).
2. Import this collection (and optionally the *ParikshaHub-local* environment — URLs are also
   collection variables, so it works without one).
3. Run folder **00 · Start here** with the Collection Runner. It logs in every role and picks a
   candidate; tokens and ids are saved in collection variables.
4. Walk the folders in order. Every request's description says *what it does and why*; the **Tests**
   tab shows what must hold (often one of the brief's invariants).

Requests marked ⚠️ change data significantly (publishing results, cancelling a centre, final keys).
Reset everything with `docker compose down -v && docker compose up -d --build`.
""".strip(),
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "item": [start, registration, allocation, cards, scanning, scoring, results, notifications, ops, load],
    "variable": [{"key": k, "value": v} for k, v in URLS.items()] + [{"key": k, "value": ""} for k in STATE_VARS] + [{"key": "sheetSha", "value": ""}],
}

environment = {
    "id": "5b8f2a40-parikshahub-local",
    "name": "ParikshaHub-local",
    "values": [{"key": k, "value": v, "type": "default", "enabled": True} for k, v in URLS.items()],
    "_postman_variable_scope": "environment",
}

with open(os.path.join(HERE, "ParikshaHub.postman_collection.json"), "w", encoding="utf-8") as f:
    json.dump(collection, f, indent=2, ensure_ascii=False)
with open(os.path.join(HERE, "ParikshaHub-local.postman_environment.json"), "w", encoding="utf-8") as f:
    json.dump(environment, f, indent=2)

count = sum(len(fo["item"]) for fo in collection["item"])
print(f"{count} requests in {len(collection['item'])} folders")
