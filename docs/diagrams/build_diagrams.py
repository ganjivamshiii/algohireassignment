"""
Generates the ParikshaHub HLD and LLD as Excalidraw files.

    python docs/diagrams/build_diagrams.py

Outputs docs/diagrams/hld.excalidraw and docs/diagrams/lld.excalidraw. Open them at
https://excalidraw.com (menu → Open) or with the VS Code "Excalidraw" extension; everything
stays editable. Layout is code so the diagrams can be regenerated when the design changes.
"""
import json
import os
import random

HERE = os.path.dirname(os.path.abspath(__file__))

COL = {
    "actor": "#e9ecef",
    "ui": "#b2f2bb",
    "service": "#a5d8ff",
    "worker": "#d0ebff",
    "bus": "#d0bfff",
    "data": "#ffec99",
    "external": "#ffc9c9",
    "state": "#ffffff",
    "good": "#b2f2bb",
    "bad": "#ffc9c9",
    "note": "#fff9db",
}


class Diagram:
    def __init__(self):
        self.els = []
        self.n = 0
        self.rng = random.Random(42)
        self.boxes = {}

    def _id(self, p):
        self.n += 1
        return f"{p}{self.n}"

    def _base(self, kind, x, y, w, h, **kw):
        el = {
            "id": kw.pop("id", None) or self._id(kind[:2]),
            "type": kind, "x": x, "y": y, "width": w, "height": h, "angle": 0,
            "strokeColor": kw.pop("stroke", "#1e1e1e"), "backgroundColor": kw.pop("bg", "transparent"),
            "fillStyle": "solid", "strokeWidth": kw.pop("sw", 2), "strokeStyle": kw.pop("style", "solid"),
            "roughness": 1, "opacity": 100, "groupIds": [], "frameId": None,
            "roundness": kw.pop("roundness", {"type": 3}), "seed": self.rng.randint(1, 2**31),
            "version": 1, "versionNonce": self.rng.randint(1, 2**31), "isDeleted": False,
            "boundElements": [], "updated": 1, "link": None, "locked": False,
        }
        el.update(kw)
        self.els.append(el)
        return el

    @staticmethod
    def _measure(text, fs):
        lines = text.split("\n")
        return max(len(l) for l in lines) * fs * 0.58, len(lines) * fs * 1.25

    def text(self, x, y, text, fs=20, color="#1e1e1e", container=None, align="left"):
        tw, th = self._measure(text, fs)
        el = self._base(
            "text", x, y, tw, th, stroke=color, roundness=None, sw=1,
            text=text, originalText=text, fontSize=fs, fontFamily=1, textAlign=align,
            verticalAlign="middle" if container else "top", containerId=container,
            lineHeight=1.25, autoResize=True,
        )
        return el

    def box(self, key, x, y, w, h, label, bg="#ffffff", fs=16, shape="rectangle", dashed=False, stroke="#1e1e1e"):
        tw, th = self._measure(label, fs)
        w, h = max(w, tw + 36), max(h, th + 26)
        el = self._base(shape, x, y, w, h, bg=bg, stroke=stroke, style="dashed" if dashed else "solid",
                        roundness={"type": 2} if shape == "ellipse" else {"type": 3})
        t = self.text(x + (w - tw) / 2, y + (h - th) / 2, label, fs, container=el["id"], align="center")
        el["boundElements"].append({"type": "text", "id": t["id"]})
        self.boxes[key] = el
        return el

    def panel(self, x, y, w, h, title, subtitle=None):
        self._base("rectangle", x, y, w, h, style="dashed", stroke="#868e96", sw=1)
        self.text(x + 20, y + 14, title, 26)
        if subtitle:
            self.text(x + 20, y + 52, subtitle, 15, color="#495057")

    @staticmethod
    def _clip(b, tx, ty):
        """Point where the line from b's centre towards (tx, ty) leaves b's rectangle."""
        cx, cy = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
        dx, dy = tx - cx, ty - cy
        if dx == 0 and dy == 0:
            return cx, cy
        sx = (b["width"] / 2) / abs(dx) if dx else float("inf")
        sy = (b["height"] / 2) / abs(dy) if dy else float("inf")
        s = min(sx, sy)
        return cx + dx * s, cy + dy * s

    def arrow(self, a, b, label=None, via=None, color="#1e1e1e", dashed=False, both=False, fs=14, offset=(0, 0)):
        A, B = self.boxes[a], self.boxes[b]
        via = via or []
        ac = (A["x"] + A["width"] / 2 + offset[0], A["y"] + A["height"] / 2 + offset[1])
        bc = (B["x"] + B["width"] / 2 + offset[0], B["y"] + B["height"] / 2 + offset[1])
        first = via[0] if via else bc
        last = via[-1] if via else ac
        sx, sy = self._clip({**A, "x": A["x"] + offset[0], "y": A["y"] + offset[1]}, *first)
        ex, ey = self._clip({**B, "x": B["x"] + offset[0], "y": B["y"] + offset[1]}, *last)
        pts_abs = [(sx, sy), *via, (ex, ey)]
        pts = [[px - sx, py - sy] for px, py in pts_abs]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        el = self._base(
            "arrow", sx, sy, max(xs) - min(xs), max(ys) - min(ys), stroke=color, roundness=None,
            style="dashed" if dashed else "solid", points=pts, lastCommittedPoint=None,
            startBinding={"elementId": A["id"], "focus": 0, "gap": 6} if not via else None,
            endBinding={"elementId": B["id"], "focus": 0, "gap": 6} if not via else None,
            startArrowhead="arrow" if both else None, endArrowhead="arrow", elbowed=False,
        )
        A["boundElements"].append({"type": "arrow", "id": el["id"]})
        B["boundElements"].append({"type": "arrow", "id": el["id"]})
        if label:
            mid = len(pts_abs) // 2
            if len(pts_abs) % 2 == 0:
                (x1, y1), (x2, y2) = pts_abs[mid - 1], pts_abs[mid]
                mx, my = (x1 + x2) / 2, (y1 + y2) / 2
            else:
                mx, my = pts_abs[mid]
            tw, th = self._measure(label, fs)
            t = self.text(mx - tw / 2, my - th / 2, label, fs, color=color, container=el["id"], align="center")
            el["boundElements"].append({"type": "text", "id": t["id"]})
        return el

    def save(self, name):
        doc = {"type": "excalidraw", "version": 2, "source": "https://excalidraw.com", "elements": self.els,
               "appState": {"viewBackgroundColor": "#ffffff", "gridSize": None}, "files": {}}
        with open(os.path.join(HERE, name), "w", encoding="utf-8") as f:
            json.dump(doc, f, indent=1, ensure_ascii=False)
        print(f"{name}: {len(self.els)} elements")


# ======================================================================= HLD
def hld():
    d = Diagram()
    d.text(80, 10, "ParikshaHub: High-Level Design", 40)
    d.text(80, 64, "Event-driven services · one Postgres schema per service · Redis/BullMQ bus · S3 snapshots · every external system simulated with fault switches", 17, "#495057")

    d.box("cand", 180, 120, 200, 70, "Candidates\n(9 lakh at scale)", COL["actor"], shape="ellipse")
    d.box("staff", 430, 120, 250, 70, "Board staff\nadmin · expert · finance", COL["actor"], shape="ellipse")
    d.box("centres", 960, 120, 230, 70, "Scan centres\n(hub staff)", COL["actor"], shape="ellipse")

    d.box("ui", 180, 250, 500, 90, "Web UI: React + Vite + shadcn/ui\nnginx :8080 · proxies /api/<service>/*", COL["ui"])
    d.box("hub", 940, 250, 270, 90, "Scan-hub simulator :4002\nmanifest → PUT sheets", COL["external"])

    d.box("frame", 80, 390, 1330, 210, " ", "transparent", dashed=True, stroke="#1971c2")
    d.text(92, 396, "Services (API + workers, each owns its schema)", 15, "#1971c2")
    svc = [
        ("reg", "registration\napi :3001 · worker\napplicants · payments\nrefunds · snapshot"),
        ("alloc", "allocation\napi :3002 · worker\n+ admitcard-worker ×N\nseats · cards · relocation"),
        ("score", "scoring\napi :3003 · scan-worker\n+ scoring-worker\nOMR · review · keys\nobjections · normalise"),
        ("res", "results\napi :3004 · worker\nmerit · revisions\nlookup read model"),
        ("notif", "notifications\napi :3005 · worker\nSMS · WhatsApp\nreceipts · fallback"),
    ]
    for i, (k, label) in enumerate(svc):
        d.box(k, 100 + i * 262, 425, 235, 160, label, COL["service"], fs=15)

    d.box("gw", -230, 440, 240, 110, "Payment gateway sim\n:4001\norders · signed callbacks\nrefunds", COL["external"], fs=15)
    d.box("sms", 1500, 400, 250, 90, "SMS vendor :4003\nWhatsApp vendor :4004", COL["external"], fs=15)
    d.box("dept", 1500, 520, 250, 90, "40 department\nendpoints :4005", COL["external"], fs=15)

    d.box("bus", 80, 660, 1330, 80, "Redis + BullMQ: events.<service> queues · work queues (priorities, rate limits) · retries with backoff · dead-letter + alerts", COL["bus"], fs=16)
    d.box("pg", 80, 820, 560, 120, "PostgreSQL 17\none schema + migration history per service\nbusiness tables · outbox · inbox\nevery table: entity() = uuid id + audit columns", COL["data"], fs=15)
    d.box("s3", 680, 820, 340, 120, "MinIO (S3)\nregistration & normalisation snapshots\nphotos · answer sheets · admit-card PDFs", COL["data"], fs=15)
    d.box("redis", 1060, 820, 350, 120, "Redis\nresult lookup cache · platform clock\nalerts · chaos points", COL["data"], fs=15)

    d.arrow("cand", "ui", "HTTPS")
    d.arrow("staff", "ui", "HTTPS")
    d.arrow("centres", "hub")
    d.arrow("ui", "frame", "/api/<service>  (JWT)")
    d.arrow("hub", "score", "upload protocol\n+ attendance")
    d.arrow("reg", "gw", "pay · status · refund\n↔ HMAC callbacks", both=True)
    d.arrow("notif", "sms", "send ↔ DLR", both=True)
    d.arrow("res", "dept", "signed webhooks\n(ordered, retried)", via=[(997, 630), (1625, 630)])
    d.arrow("frame", "bus", "outbox relay → events · jobs", both=True)
    d.arrow("bus", "pg", "own schema only", via=[(360, 780)], dashed=True)
    d.arrow("bus", "s3", "hashed snapshots", via=[(850, 780)], dashed=True)
    d.arrow("bus", "redis", "cache · clock", via=[(1235, 780)], dashed=True)

    # -------------------------------------------------- event choreography
    y0 = 1040
    d.text(80, y0, "Event choreography: who tells whom (all via outbox → bus → inbox)", 30)
    d.text(80, y0 + 44, "Arrows are events. No service calls another's database; big data sets travel as hashed S3 snapshots referenced by the event.", 16, "#495057")
    d.box("e_reg", 80, y0 + 260, 250, 110, "registration", COL["service"], fs=20)
    d.box("e_alloc", 640, y0 + 110, 250, 100, "allocation", COL["service"], fs=20)
    d.box("e_score", 640, y0 + 470, 250, 100, "scoring", COL["service"], fs=20)
    d.box("e_res", 1160, y0 + 470, 250, 100, "results", COL["service"], fs=20)
    d.box("e_notif", 1500, y0 + 260, 250, 110, "notifications", COL["service"], fs=20)
    d.box("e_dept", 1500, y0 + 600, 250, 80, "departments", COL["external"], fs=18)

    d.arrow("e_reg", "e_alloc", "RegistrationClosed\nApplicantPhotoUpdated", color="#1971c2")
    d.arrow("e_reg", "e_notif", "RegistrationClosed (contacts)", color="#1971c2")
    d.arrow("e_reg", "e_res", "RegistrationClosed (candidates)", color="#1971c2", via=[(560, y0 + 420), (1100, y0 + 420)])
    d.arrow("e_reg", "e_score", "FeePaid v1/v2\n(objection fee)", color="#2f9e44", offset=(-14, 10))
    d.arrow("e_score", "e_reg", "ObjectionUpheld\n(refund once)", color="#e03131", offset=(14, -10))
    d.arrow("e_score", "e_res", "NormalisationCompleted", color="#1971c2")
    d.arrow("e_alloc", "e_notif", "AdmitCardIssued\n(reissues)", color="#1971c2")
    d.arrow("e_res", "e_notif", "ResultPublished", color="#1971c2")
    d.arrow("e_res", "e_dept", "HMAC webhooks\nper-dept sequence", color="#e8590c", dashed=True)

    d.box("legend", 80, y0 + 640, 560, 130,
          "Producer writes state + event in ONE transaction (outbox).\nRelay fans out to events.<consumer> (jobId = eventId__consumer).\nConsumer records eventId in its inbox in the SAME transaction\nas its handler → redelivery is a no-op. Outbox = replayable history.",
          COL["note"], fs=15)
    d.save("hld.excalidraw")


# ======================================================================= LLD
def lld():
    d = Diagram()
    d.text(80, 10, "ParikshaHub: Low-Level Design", 40)
    d.text(80, 64, "One panel per mechanism. Names match the code (packages/common, apps/*).", 17, "#495057")

    # ---------------------------------------------- 1. messaging
    X, Y = 60, 130
    d.panel(X, Y, 1180, 560, "1 · Reliable messaging (outbox → relay → inbox)", "packages/common: outbox.ts · consumer.ts · queues.ts · contracts.ts")
    d.box("m_h", X + 30, Y + 110, 220, 90, "API handler / worker\nchanges state", COL["service"])
    d.box("m_tx", X + 300, Y + 110, 260, 90, "ONE DB transaction\nbusiness rows + outbox row", COL["data"])
    d.box("m_rel", X + 610, Y + 110, 250, 90, "Outbox relay\nFOR UPDATE SKIP LOCKED\nmark published_at", COL["worker"], fs=15)
    d.box("m_q", X + 910, Y + 110, 240, 90, "BullMQ events.<svc>\njobId = eventId__svc\n(dedupe)", COL["bus"], fs=15)
    d.box("m_c", X + 870, Y + 290, 280, 110, "Consumer: ONE transaction\ninsert inbox(eventId) + handler\nduplicate eventId → no-op", COL["service"], fs=15)
    d.box("m_v", X + 520, Y + 290, 290, 110, "Convert to handler's version\nupcasters (v1→v2)\ndowncasters (v2→v1)\nmissing step → fail loudly", COL["note"], fs=15)
    d.box("m_r", X + 870, Y + 450, 280, 80, "6 retries, exp. backoff\nthen dead-letter + alert", COL["bad"], fs=15)
    d.box("m_rep", X + 30, Y + 290, 400, 110, "Outbox rows are KEPT = event history\nPOST /admin/events/replay → re-send to one service\nGET /admin/events/stats → events by type/version", COL["note"], fs=15)
    d.arrow("m_h", "m_tx")
    d.arrow("m_tx", "m_rel", "commit")
    d.arrow("m_rel", "m_q", "fan-out per\nSUBSCRIPTIONS")
    d.arrow("m_q", "m_c", "deliver")
    d.arrow("m_c", "m_v", "before handle", dashed=True)
    d.arrow("m_c", "m_r", "throws")

    # ---------------------------------------------- 2. payments
    X, Y = 1300, 130
    d.panel(X, Y, 1180, 560, "2 · Payment state machine (registration)", "payments.ts applySignal(): signals = signed callback · status query (reconcile) · cancel after TTL")
    d.box("p_c", X + 40, Y + 130, 170, 70, "CREATED", COL["state"])
    d.box("p_p", X + 300, Y + 130, 170, 70, "PENDING", COL["state"])
    d.box("p_s", X + 580, Y + 130, 170, 70, "SUCCESS", COL["good"])
    d.box("p_f", X + 300, Y + 290, 170, 70, "FAILED", COL["bad"])
    d.box("p_x", X + 40, Y + 290, 170, 70, "CANCELLED\n(TTL expired)", COL["bad"], fs=15)
    d.box("p_sup", X + 580, Y + 290, 200, 70, "SUPERSEDED\n(other attempt won)", COL["state"], fs=15)
    d.box("p_d", X + 860, Y + 130, 250, 70, "DUPLICATE\n(2nd capture)", COL["bad"], fs=15)
    d.box("p_rf", X + 860, Y + 290, 250, 80, "Refund REQUESTED → ISSUED\nunique per payment\nRefundIssued event", COL["note"], fs=15)
    d.box("p_rule", X + 40, Y + 420, 1070, 110,
          "Rules: one open order per (applicant, purpose) — partial unique index · payment id = gateway order id (create is idempotent)\n"
          "SUCCESS beats FAILED (FAILED after SUCCESS is alerted, never applied) · first SUCCESS marks fee PAID + emits FeePaid in the same tx\n"
          "Objection fee = same machine, purpose OBJECTION:<id> (₹100); ObjectionUpheld → refund exactly once",
          COL["note"], fs=14)
    d.arrow("p_c", "p_p", "pay page")
    d.arrow("p_p", "p_s", "callback / status")
    d.arrow("p_p", "p_f", "declined")
    d.arrow("p_c", "p_x", "15 min, cancel\nat gateway")
    d.arrow("p_s", "p_sup", "siblings", dashed=True)
    d.arrow("p_s", "p_d", "another\ncapture")
    d.arrow("p_d", "p_rf", "auto refund")

    # ---------------------------------------------- 3. admit cards
    X, Y = 60, 760
    d.panel(X, Y, 1180, 600, "3 · Allocation & admit cards", "allocate.ts (pure) · runs.ts · cards.ts · relocate.ts · cards-worker.ts")
    d.box("a_snap", X + 30, Y + 110, 230, 90, "registration snapshot\n(S3, sha256 verified)", COL["data"], fs=15)
    d.box("a_run", X + 310, Y + 110, 290, 90, "COMMIT run (one per snapshot)\nallocate(): accessibility first,\nground floor; time order; prefs", COL["service"], fs=14)
    d.box("a_seat", X + 650, Y + 110, 230, 90, "seat_assignments\nunique ACTIVE per seat\n& per applicant", COL["data"], fs=15)
    d.box("a_ver", X + 920, Y + 110, 230, 90, "VERIFY run\nrecompute → same hash?", COL["note"], fs=15)
    d.box("a_rows", X + 30, Y + 280, 260, 90, "card run: admit_cards rows\nQUEUED, chunk_no (500)", COL["data"], fs=15)
    d.box("a_bulk", X + 340, Y + 260, 230, 60, "admitcards (bulk chunks)", COL["bus"], fs=15)
    d.box("a_urg", X + 340, Y + 340, 230, 60, "admitcards.urgent\n(own worker slots)", COL["bus"], fs=15)
    d.box("a_gen", X + 640, Y + 280, 270, 100, "generateCard: 1 tx per card\nSKIP LOCKED · PDF → S3\nGENERATED + AdmitCardIssued", COL["worker"], fs=14)
    d.box("a_sweep", X + 960, Y + 280, 190, 100, "sweep / 20 s\nre-queue lost\nwork", COL["note"], fs=15)
    d.box("a_photo", X + 30, Y + 450, 260, 90, "ApplicantPhotoUpdated\n→ reissueCard()", COL["service"], fs=15)
    d.box("a_reloc", X + 340, Y + 450, 330, 90, "cancelCentre(): one tx\nretire seats · re-seat (same shift)\nrevoke old card · queue new", COL["service"], fs=14)
    d.box("a_qr", X + 720, Y + 450, 430, 90, "QR verify (public): valid only if latest version,\nstatus GENERATED and centre ACTIVE\n(no name / photo / DOB revealed)", COL["note"], fs=14)
    d.arrow("a_snap", "a_run")
    d.arrow("a_run", "a_seat", "1 tx")
    d.arrow("a_seat", "a_ver", dashed=True)
    d.arrow("a_rows", "a_bulk", "priority 10")
    d.arrow("a_bulk", "a_gen")
    d.arrow("a_urg", "a_gen")
    d.arrow("a_photo", "a_urg", "revoke v1,\nqueue v2")
    d.arrow("a_reloc", "a_urg")
    d.arrow("a_sweep", "a_gen", dashed=True)

    # ---------------------------------------------- 4. scanning & scoring
    X, Y = 1300, 760
    d.panel(X, Y, 1180, 600, "4 · Scanning → scoring → normalisation", "ingest.ts · score.ts · scoring.ts · keys.ts · objections.ts")
    d.box("s_open", X + 30, Y + 110, 250, 90, "open batch\nmanifest sheetNo → sha256\n(idempotent per hub+ref)", COL["service"], fs=14)
    d.box("s_put", X + 320, Y + 110, 230, 90, "PUT sheet bytes\nsha mismatch → 422\nstored by content hash", COL["service"], fs=14)
    d.box("s_ing", X + 600, Y + 110, 240, 90, "scan.ingest: read OMR\nmachine layer + checksum", COL["worker"], fs=15)
    d.box("s_cor", X + 890, Y + 60, 260, 70, "corrupt → rejected\n+ alert, queue moves on", COL["bad"], fs=14)
    d.box("s_rev", X + 890, Y + 160, 260, 70, "faint → NEEDS_REVIEW\nexpert keys it in", COL["note"], fs=14)
    d.box("s_att", X + 30, Y + 290, 250, 90, "attendance (latest\nrecorded_at wins)\nABSENT with sheet → alert", COL["service"], fs=14)
    d.box("s_sc", X + 330, Y + 290, 270, 90, "scores (sheet, key version)\nunique → never twice,\nevery mark traceable", COL["data"], fs=14)
    d.box("s_key", X + 650, Y + 290, 230, 90, "keys: PROVISIONAL →\nobjections → FINAL\n→ chunked re-score", COL["service"], fs=14)
    d.box("s_gate", X + 930, Y + 290, 220, 90, "completeness gate\nevery shift scored\nvs FINAL key", COL["good"], fs=14)
    d.box("s_norm", X + 650, Y + 450, 500, 100, "normalisation version (immutable)\nsnapshot → S3 with sha256 → NormalisationCompleted\n→ results imports and builds merit", COL["data"], fs=14)
    d.arrow("s_open", "s_put")
    d.arrow("s_put", "s_ing", "complete")
    d.arrow("s_ing", "s_cor")
    d.arrow("s_ing", "s_rev")
    d.arrow("s_ing", "s_sc", "READ")
    d.arrow("s_att", "s_sc", "gate", dashed=True)
    d.arrow("s_key", "s_sc", "re-score")
    d.arrow("s_sc", "s_gate", via=[(X + 465, Y + 410), (X + 1040, Y + 410)])
    d.arrow("s_gate", "s_norm")

    # ---------------------------------------------- 5. results
    X, Y = 60, 1430
    d.panel(X, Y, 1180, 620, "5 · Results publication & department delivery", "publish.ts · merit.ts · worker.ts (results.tick every 1 s)")
    d.box("r_imp", X + 30, Y + 110, 240, 90, "norm_imports\n(sha verified)", COL["data"], fs=15)
    d.box("r_sch", X + 320, Y + 110, 300, 100, "scheduleRevision(publishAt, reason)\nmerit: normalised ↓, wrong ↑, dob ↑\ndepartments round-robin", COL["service"], fs=14)
    d.box("r_look", X + 670, Y + 110, 260, 100, "result_lookup rows\nvisible_from = publishAt\n+ Redis warmed early", COL["data"], fs=14)
    d.box("r_tick", X + 320, Y + 280, 300, 90, "tick: publishAt ≤ clock\n→ PUBLISHED + ResultPublished", COL["worker"], fs=14)
    d.box("r_get", X + 670, Y + 280, 480, 110, "GET /results/:no?dob — Redis → Postgres fallback\nfilters visible_from ≤ clock (nothing early)\nwrong DOB = same 404 · survives scoring outage", COL["good"], fs=14)
    d.box("r_del", X + 30, Y + 450, 380, 120, "department_deliveries\n(dept, seq) unique · HMAC signed\nstrict order per department\nbackoff on platform clock · alert at 5", COL["data"], fs=14)
    d.box("r_corr", X + 460, Y + 450, 340, 120, "Correction = new revision N+1\nreason required · nothing edited\nonly changed candidates messaged\nmerit hash → rebuild & compare", COL["note"], fs=14)
    d.box("r_dept", X + 850, Y + 470, 300, 80, "departments (webhook)\n+ pull feed ?afterSeq", COL["external"], fs=15)
    d.arrow("r_imp", "r_sch")
    d.arrow("r_sch", "r_look")
    d.arrow("r_sch", "r_tick", "SCHEDULED")
    d.arrow("r_tick", "r_del", "per dept")
    d.arrow("r_del", "r_dept", via=[(X + 220, Y + 600), (X + 1000, Y + 600)])
    d.arrow("r_look", "r_get", dashed=True)

    # ---------------------------------------------- 6. notifications
    X, Y = 1300, 1430
    d.panel(X, Y, 1180, 620, "6 · Notifications (SMS → WhatsApp fallback)", "notify.ts · unique (application_no, kind, ref, channel) = never messaged twice")
    d.box("n_q", X + 40, Y + 120, 170, 70, "QUEUED", COL["state"])
    d.box("n_e", X + 270, Y + 120, 170, 70, "ENQUEUED", COL["state"])
    d.box("n_s", X + 500, Y + 120, 170, 70, "SENT", COL["state"])
    d.box("n_d", X + 760, Y + 120, 190, 70, "DELIVERED", COL["good"])
    d.box("n_u", X + 500, Y + 280, 200, 80, "UNCONFIRMED\nno DLR in 10 min", COL["bad"], fs=15)
    d.box("n_f", X + 270, Y + 280, 170, 80, "FAILED\nvendor 4xx", COL["bad"], fs=15)
    d.box("n_w", X + 760, Y + 280, 280, 80, "new WHATSAPP row\n(same kind + ref)", COL["note"], fs=15)
    d.box("n_rl", X + 40, Y + 440, 1100, 120,
          "Global rate limiters: SMS 100/s · WhatsApp 500/s (BullMQ limiter) · 429 → retry with backoff · clientRef = notification id → vendor dedupes\n"
          "dispatch() claims rows with SKIP LOCKED in batches of 5,000 · stale ENQUEUED re-queued · reach = delivered on any channel\n"
          "At 9 lakh: SMS alone ≈ 2.5 h → recommendation: WhatsApp primary for the result announcement (≈ 30 min)",
          COL["note"], fs=14)
    d.arrow("n_q", "n_e", "dispatch")
    d.arrow("n_e", "n_s", "vendor 2xx")
    d.arrow("n_s", "n_d", "DLR")
    d.arrow("n_s", "n_u", "reconcile")
    d.arrow("n_e", "n_f", "4xx")
    d.arrow("n_u", "n_w", "fallback")
    d.arrow("n_f", "n_w", via=[(X + 355, Y + 400), (X + 900, Y + 400)])

    # ---------------------------------------------- 7. data model
    X, Y = 60, 2120
    d.panel(X, Y, 2420, 520, "7 · Data model conventions (packages/common/src/entity.ts)", "Same shape everywhere, like a JPA @MappedSuperclass BaseEntity")
    d.box("dm_ent", X + 40, Y + 110, 420, 200,
          "entity()\nid uuid PK (gen_random_uuid)\ncreated_at · created_by\nlast_modified_at · last_modified_by\n= baseEntity() + uuid id",
          COL["service"], fs=16)
    d.box("dm_uid", X + 500, Y + 110, 420, 200,
          "publicUid() + baseEntity()\nfor tables whose PK is a business key:\nshifts (1/2/3) · seats (bigserial)\ndepartments (DEPT05) · outbox (sequence)",
          COL["worker"], fs=16)
    d.box("dm_nat", X + 960, Y + 110, 420, 200,
          "natural keys → UNIQUE\n<table>_natural_key\nON CONFLICT upserts keep working\n(e.g. merit (revision, application))",
          COL["data"], fs=16)
    d.box("dm_act", X + 1420, Y + 110, 460, 200,
          "Who changed it?\nORM hooks: $defaultFn / $onUpdateFn\nactor from JWT via AsyncLocalStorage\n(role:subject) · workers: system:<service>",
          COL["note"], fs=16)
    d.box("dm_trg", X + 1920, Y + 110, 460, 200,
          "stamp_audit trigger\ninstalled on every table at migrate\ncovers raw SQL updates\nexplicit values always win",
          COL["note"], fs=16)
    d.box("dm_sch", X + 40, Y + 360, 2340, 110,
          "Schemas: registration (applicants, payments, payment_signals, refunds, snapshots) · allocation (candidates, centres, shifts, seats, seat_assignments, allocation_runs, card_runs, admit_cards) · "
          "scoring (sheets, upload_batches/items, attendance, answer_keys/items, scores, objections, objection_decisions, processes, normalisation_versions, normalised_scores)\n"
          "results (candidates, departments, revisions, merit, result_lookup, department_deliveries) · notifications (contacts, notifications) · each also has outbox + inbox · history kept in drizzle_<schema>",
          COL["data"], fs=14)
    d.arrow("dm_ent", "dm_act", via=[(X + 250, Y + 335), (X + 1650, Y + 335)], dashed=True)
    d.save("lld.excalidraw")


# ======================================================================= PROBLEM STATEMENT
def problem():
    """The exam lifecycle, what broke last year at each stage, and what the build must guarantee."""
    d = Diagram()
    d.text(80, 10, "ParikshaHub: Problem statement", 40)
    d.text(80, 64, "A state recruitment board runs one exam for ~9 lakh candidates. Last year it failed publicly at almost every stage. Rebuild the platform so it cannot fail the same way.", 17, "#495057")

    stages = [
        ("st_reg", "Registration\n& photo"),
        ("st_pay", "Fee payment\n(gateway)"),
        ("st_alloc", "Centre & seat\nallocation"),
        ("st_card", "Admit cards\n+ QR check"),
        ("st_scan", "Exam day:\nattendance & OMR scan"),
        ("st_score", "Scoring, answer key\n& objections"),
        ("st_norm", "Normalisation\nacross 3 shifts"),
        ("st_res", "Results\npublication"),
        ("st_notif", "SMS / WhatsApp\nto candidates"),
        ("st_dept", "Selection lists to\n40 departments"),
    ]
    # (stage, kind, text): kind "fail" = happened last year, "risk" = what the brief says will go wrong
    issues = {
        "st_reg": ("risk", "Photos change after\ncards are printed\nSome fees waived"),
        "st_pay": ("fail", "LAST YEAR\nFee charged twice\n(timeouts, late &\nduplicate callbacks)"),
        "st_alloc": ("fail", "LAST YEAR\nCentres overfilled\nAccessibility needs\nmissed"),
        "st_card": ("fail", "LAST YEAR\nOld photo printed\non admit cards"),
        "st_scan": ("risk", "Uploads break halfway\ncorrupt / faint sheets\nattendance late &\nout of order"),
        "st_score": ("fail", "LAST YEAR\nRevised key applied\nto only 2 of 3 shifts"),
        "st_norm": ("risk", "Workers crash mid\nre-score; merit must\nbe rebuildable"),
        "st_res": ("fail", "LAST YEAR\nResults site went\ndown at peak"),
        "st_notif": ("fail", "LAST YEAR\nSMS duplicated\nor never arrived"),
        "st_dept": ("risk", "Endpoints down for a\nday; corrections must\narrive in order"),
    }
    musts = {
        "st_reg": "New photo → old card\nrevoked, reissued\nurgently",
        "st_pay": "Charged at most once;\nany double capture\nrefunded exactly once",
        "st_alloc": "Never overfill;\naccessibility first;\nre-run = same result",
        "st_card": "Cards versioned;\nQR says only\nvalid / invalid",
        "st_scan": "Resume uploads, never\ndouble-count; bad sheets\n→ humans, queue moves",
        "st_score": "Every mark traceable\nto sheet + key version",
        "st_norm": "Blocked until every\nshift scored on the\nFINAL key",
        "st_res": "Visible exactly at the\nannounced minute; up\neven if scoring is down",
        "st_notif": "Each candidate told\nonce; drops detected\n→ WhatsApp fallback",
        "st_dept": "Never dropped; signed;\nretried in order;\ncorrections = revisions",
    }
    W, STEP, Y = 230, 262, 150
    for i, (k, label) in enumerate(stages):
        x = 80 + i * STEP
        d.box(k, x, Y, W, 90, label, COL["service"], fs=16)
        kind, txt = issues[k]
        d.box(k + "_i", x, Y + 150, W, 120, txt, COL["bad"] if kind == "fail" else COL["note"], fs=14,
              dashed=kind == "risk")
        d.box(k + "_m", x, Y + 340, W, 110, musts[k], COL["good"], fs=14)
        d.arrow(k, k + "_i")
        d.arrow(k + "_i", k + "_m", "must")
        if i:
            d.arrow(stages[i - 1][0], k)
    d.text(80, Y - 40, "Exam lifecycle →", 20, "#1971c2")
    d.text(80, Y + 470, "red = failed last year · yellow (dashed) = will be stress-tested · green = guarantee", 14, "#495057")

    Y2 = Y + 520
    d.box("scale", 80, Y2, 760, 250,
          "Scale & hard limits\n\n~9 lakh candidates · 3 exam shifts · 40 departments\n"
          "SMS vendor 100 msg/s (2% silently dropped) · WhatsApp 500 msg/s\n"
          "Everyone checks results within minutes of the announced time\n"
          "Payment gateway times out, sends late & duplicate callbacks\n"
          "Every external system is unreliable (simulated with fault switches)",
          COL["actor"], fs=16)
    d.box("conflicts", 880, Y2, 900, 250,
          "Conflicts the brief leaves open (decided in docs/solution.md)\n\n"
          "Allocate by application time  vs  accessibility must be met\n"
          "Re-run must give the same result  vs  a centre cancels after cards are out\n"
          "SMS everyone in 30 min  vs  100 SMS/s → 9 lakh needs ~2.5 h\n"
          "Anyone may check a card / result  vs  never leak personal data\n"
          "Results are final  vs  a correction after publication",
          COL["note"], fs=16)
    d.box("cross", 1820, Y2, 820, 250,
          "Cross-cutting: last year nobody could prove what happened\n\n"
          "Every row: uuid id + created/last-modified at/by\n"
          "History is append-only: payments, card versions, key versions,\n"
          "normalisation versions, result revisions\n"
          "One trace id per request · invariants re-checked after every scenario\n"
          "18 scripted failure scenarios prove each guarantee",
          COL["worker"], fs=16)
    d.box("goal", 80, Y2 + 310, 2560, 80,
          "Goal: one event-driven platform where every stage is idempotent, auditable and keeps working while its neighbours fail",
          COL["ui"], fs=22)
    d.save("problem.excalidraw")


# ======================================================================= SCENARIOS
# (number, title, stage colour key, fault injected, [(what could go wrong, how it is prevented), ...])
SCENARIOS = [
    ("1", "Payment: timeout, duplicate & late callback", "service",
     "Gateway times out, success callback arrives\ntwice (one an hour late); another never comes",
     [("Retry after timeout = second charge", "One open order per applicant; retry gets same order"),
      ("Duplicate / late callback applied twice", "Idempotent, forward-only; SUCCESS beats FAILED"),
      ("No callback: stuck PENDING forever", "15 s sweep asks gateway; TTL cancel is final"),
      ("Gateway captured twice anyway", "DUPLICATE auto-refunded exactly once")]),
    ("2", "Allocation: overfill, accessibility, re-run", "service",
     "Allocate every complete applicant,\nthen run it again on the same data",
     [("Centre overfilled (counter race)", "Seat = row; unique index, 1 candidate per seat"),
      ("PwD candidate seated upstairs", "Accessibility placed first, ground floor only"),
      ("Re-run gives a different result", "Hashed snapshot + total order; VERIFY compares"),
      ("Someone silently gets no seat", "Unplaced recorded with a reason")]),
    ("3", "Centre cancelled after cards issued", "service",
     "Centre with ~900 candidates cancels\n3 days before the exam",
     [("Others disturbed / half-moved on crash", "Only that centre moves; one transaction"),
      ("Exam time or accessibility lost", "Same shift kept; ground floor kept"),
      ("Queued card prints old centre", "Queued cards re-pointed to the new seat"),
      ("Old card still valid; told twice", "QR: latest + ACTIVE centre; 1 msg per reason")]),
    ("4", "Admit cards: worker killed halfway", "worker",
     "Bulk generation running;\nworker process killed mid-run",
     [("Gaps: some never get a card", "QUEUED rows; done = none left; 20 s sweep"),
      ("Duplicate cards", "1 tx per card; unique live card per candidate"),
      ("Killed after upload, before commit", "Fixed PDF key per version: retry overwrites"),
      ("Card printed without a photo", "Worker refuses + alert; invariant checks it")]),
    ("5", "Photo changed during bulk run", "worker",
     "New photo uploaded while 19,000\nbulk cards are still waiting",
     [("New card shows the old photo", "Photos versioned; card records photo version"),
      ("Old and new card both valid", "v1 revoked; QR accepts latest only"),
      ("Reissue waits behind bulk work", "Own urgent queue + workers: ready in 1.0 s"),
      ("Out-of-order events roll photo back", "Version-guarded update")]),
    ("6", "Card status under load", "worker",
     "Thousands check card status while\ngeneration is still running",
     [("Status checks slow generation", "Indexed read of card rows only"),
      ("Errors under load", "549 req/s, p95 143 ms, 0 errors"),
      ("Candidate can't tell where it is", "QUEUED / READY + link / REVOKED")]),
    ("7", "Upload breaks; batch sent twice", "data",
     "Hub connection drops mid-batch then\nresumes; another hub re-sends a batch",
     [("Half batch counted as complete", "Manifest of sha256 first; complete needs all"),
      ("Re-sent sheets scored twice", "Content-addressed; score unique (sheet, key)"),
      ("Corrupted bytes accepted", "Fingerprint mismatch refused with 422")]),
    ("16", "Corrupt image", "data",
     "Some uploaded sheet images\nare garbage",
     [("Poison sheet blocks the queue", "Marked rejected; job completes; queue moves"),
      ("Silently ignored", "Alert raised: someone is told"),
      ("No way to recover", "Rescan replaces the image")]),
    ("8", "3,000 unreadable sheets", "data",
     "3,000 faint sheets the machine\ncannot read",
     [("All scoring waits for them", "NEEDS_REVIEW; other sheets keep scoring"),
      ("Normalised before resolved", "Completeness gate: 'when it must' wait"),
      ("Expert decision applied twice", "Review leaves NEEDS_REVIEW once")]),
    ("15", "Attendance late & out of order", "data",
     "Attendance arrives late, reversed, with a\nstale ABSENT; absentees have sheets",
     [("Stale ABSENT overwrites PRESENT", "Latest recorded_at wins, not latest arrival"),
      ("Scored before attendance known", "AWAITING_ATTENDANCE; gate waits"),
      ("Absentee's sheet scored silently", "Flagged + alert")]),
    ("9", "12,000 objections, refunds once", "service",
     "12,000 objections filed and paid (Rs 100);\nexperts uphold some",
     [("Objection fee charged twice", "Same payment machine (OBJECTION:<id>)"),
      ("Question decided twice", "One decision per question"),
      ("Refund issued twice (redelivery)", "Unique refund per payment + inbox dedupe"),
      ("Rejected objection refunded", "Refund only from ObjectionUpheld")]),
    ("17", "Event versions side by side", "bus",
     "Registration sends FeePaid v2 while\nscoring still reads v1; then rolls back",
     [("Old consumer misreads v2 (100x)", "Converted to the consumer's version first"),
      ("Missing conversion corrupts data", "Throws loudly: retried, then alerted"),
      ("Rollback breaks", "Rollback = version switch; tested")]),
    ("11", "Scoring worker crashes mid re-score", "worker",
     "Worker killed while re-scoring\n(3 lakh sheets at full scale)",
     [("Half on new key, half on old", "Chunks; scores per (sheet, key version)"),
      ("Chunks lost", "Failed chunks retried"),
      ("Normalised on a mixed state", "Gate: every sheet scored on FINAL key")]),
    ("10", "Revised key: 3 changed, 1 dropped", "worker",
     "Final key changes 3 answers\nand drops 1 question",
     [("Applied to 2 of 3 shifts (last year)", "Gate refuses until all 3 shifts on FINAL"),
      ("Dropped question not awarded", "+1 for everyone"),
      ("Two correct answers", "Any of them accepted"),
      ("Candidate can't see why", "Provisional + final kept per question")]),
    ("12", "Publish at the minute; peak load", "ui",
     "Results go live at a set minute, at peak,\nwith scoring services stopped",
     [("Visible early (leak) or uneven", "visible_from on platform clock, for all"),
      ("Site down at peak (last year)", "Precomputed read model; Redis pre-warmed"),
      ("Depends on scoring being up", "Lookups never call scoring"),
      ("Probing with wrong DOB", "Same 404 as 'not published'")]),
    ("13", "SMS 100/s, 2% silent drops", "external",
     "Vendor limited to 100/s silently drops\n2%; WhatsApp is the fallback",
     [("429 storms", "Global limiter 100/s + backoff"),
      ("Duplicates on retry (last year)", "Unique (candidate, kind, ref, channel)"),
      ("Drops never noticed", "No receipt in 10 min = UNCONFIRMED"),
      ("Never reached (last year)", "UNCONFIRMED -> WhatsApp, also unique")]),
    ("14", "Correction; 2 departments down a day", "ui",
     "Wrong normalisation found after publication;\n2 department endpoints down for a day",
     [("Published result edited, history lost", "New revision with a mandatory reason"),
      ("Unchanged candidates spammed", "Only changed marks/ranks messaged"),
      ("Department misses it / out of order", "Never dropped; strict per-dept sequence"),
      ("Forged delivery", "HMAC signature on every delivery")]),
    ("18", "Merit deleted and rebuilt", "ui",
     "Merit list deleted, rebuilt\nfrom history",
     [("Rebuild ranks differently", "Hashed snapshot + fixed tie-breaks"),
      ("Can't prove it's identical", "Merit fingerprint compared"),
      ("Row ids change", "Merit row ids derived from data")]),
]


def scenarios():
    """One card per scenario: the fault injected, what could go wrong, and how it is prevented."""
    d = Diagram()
    d.text(80, 10, "ParikshaHub: the 18 failure scenarios", 40)
    d.text(80, 64, "Each card: the fault the test injects (yellow), what could go wrong (✗) and how the platform prevents it (✓). "
                   "Cards follow the exam lifecycle, left to right, top to bottom.", 17, "#495057")
    W, STEP_X, STEP_Y, Y0 = 500, 530, 560, 140
    for i, (no, title, stage, fault, pairs) in enumerate(SCENARIOS):
        x, y = 80 + (i % 6) * STEP_X, Y0 + (i // 6) * STEP_Y
        d.box(f"s{no}", x, y, W, 64, f"Scenario {no}\n{title}", COL[stage], fs=16)
        d.box(f"s{no}_f", x, y + 84, W, 70, "FAULT: " + fault, COL["note"], fs=14, dashed=True)
        body = "\n".join(f"✗ {risk}\n   ✓ {fix}" for risk, fix in pairs)
        d.box(f"s{no}_d", x, y + 174, W, 340, body, COL["good"], fs=14)
        d.arrow(f"s{no}", f"s{no}_f")
        d.arrow(f"s{no}_f", f"s{no}_d", "prevented by")
    yb = Y0 + 3 * STEP_Y + 10
    d.box("audit", 80, yb, 6 * STEP_X - 30, 130,
          "After EVERY scenario: invariant audit across all 5 services (~40 checks) + the simulators' own ledgers\n"
          "no overfill · one seat & one live card per candidate · every card has a photo · nobody charged or refunded twice ·\n"
          "nobody messaged twice · no gaps in department sequences · nothing visible early · stored merit matches its hash",
          COL["bus"], fs=17)
    d.box("legend", 80, yb + 160, 6 * STEP_X - 30, 60,
          "Card header colour = where it happens:  blue = service API · light blue = background worker · yellow = scanning data · "
          "purple = event bus · green = results · red = external vendor", COL["actor"], fs=15)
    d.save("scenarios.excalidraw")


if __name__ == "__main__":
    scenarios()
    problem()
    hld()
    lld()
