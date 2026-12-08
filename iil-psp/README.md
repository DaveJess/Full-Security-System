# IIL-PSP: Integrated Industrial Logistics, Yard ATC & Perimeter Security Platform

One platform for an agro-industrial group (Lagos complex, Ibadan depots, Okiiri staging yard, Cross River farms) that stops weighbridge fraud, clears road congestion with aviation-style truck control, verifies every visitor and guard biometrically, and detects fence breaches in seconds.

| Module | What it solves | Where |
|---|---|---|
| 1. VMS & biometrics | Visitor impersonation, repeat NIMC fees | `/vms` |
| 2. Guard audit & fence-tripping | Ghost guards, perimeter theft | `/security` |
| 3. Yard ATC & MD algorithm | Road queues, idle bays, rigid slots | `/atc-queue`, `/` |
| 4. Weighbridge IoT & SITREP | Weight manipulation, floor-to-gate silos | `/weighbridge` |

## 1. Architecture

```mermaid
flowchart LR
  subgraph Edge["Edge (site hardware)"]
    WB["Weighbridge daemon (Python)\nserial / Modbus, 5 Hz\nHMAC-SHA256 signing\nencrypted offline outbox"]
    FS["Fence sensors\nvibration / taut-wire / optical"]
    CAM["IP / PTZ cameras"]
  end
  subgraph Cloud["Core platform"]
    API["API (Node + Express + TypeScript)\nREST + Socket.io"]
    DB[("PostgreSQL 16 + pgvector\npublic schema + segregated security schema")]
    ENG["ATC engine (30 s + event driven)"]
  end
  subgraph UI["Web app (Next.js)"]
    DASH["MD dashboard & rule builder"]
    GATE["Gate VMS kiosk"]
    YARD["Yard ATC board"]
    SEC["Security command map"]
  end
  WB -- "signed readings" --> API
  FS -- "signed events" --> API
  API -- "PTZ preset" --> CAM
  API <--> DB
  API --- ENG
  API -- "WebSocket events" --> UI
  UI -- "REST" --> API
```

Key design decisions
- **Tamper-proof weights:** the edge signs the exact JSON bytes with HMAC-SHA256. The API rejects unsigned or altered payloads with `401` before any logic runs. Operators cannot type weights; supervisor overrides are signed and written to an append-only audit table.
- **Local-first biometrics:** first visit calls NIMC (match 85% or higher) and stores a 512-d embedding in pgvector; repeat visits match locally (88% or higher) in well under 2 s with no API fee. Embeddings are stored searchable plus an AES-256-GCM encrypted copy.
- **Segregated guard data:** guard tables live in a separate Postgres `security` schema, isolated from factory HR (BRD rule 4).
- **Always-online with edge continuity:** the weighbridge daemon buffers readings in an encrypted SQLite outbox and re-sends when the network returns; duplicate sends are ignored.

## 2. Workflows

### Truck ATC with MD timing-reordering

```mermaid
sequenceDiagram
  participant S as Supplier
  participant A as ATC engine
  participant Y as Okiiri staging yard
  participant G as Gate / weighbridge
  S->>A: Register consignment, book slot
  Note over A: Slot time + grace passes, truck A not at yard
  A->>A: Mark A DELAYED (RED), keep its priority
  Y->>A: Truck B checks in at staging
  A->>G: B promoted to GREEN ahead of A
  Y->>A: Truck A finally arrives
  A->>A: Re-insertion bonus: A is first in the next wave
  A->>G: A GREEN (or AMBER if the bay is full)
```

Score = seasonal tier weight (spot / contract / depot) + waiting time + "physically at the yard" bonus + overdue-slot bonus + re-insertion bonus for a delayed truck that has now arrived. GREEN is granted only up to the bay capacity per product; a factory Stop Work for a product forces RED and re-holds trucks not yet inside.

### Tamper-proof weighbridge

```mermaid
sequenceDiagram
  participant L as Load cell
  participant E as Edge daemon
  participant API
  participant D as Dashboards
  L->>E: weight stream (5 Hz)
  E->>E: stable within 5 kg for 5 s, lock
  E->>E: camera snapshot, sign body (HMAC-SHA256)
  E->>API: POST /weighbridge/readings
  API->>API: verify signature, pair with GREEN truck
  API->>D: live reading (WebSocket)
  Note over API: 2nd pass: net = abs(pass1 - pass2), variance vs waybill
  API->>D: VARIANCE_ALERT if over 0.5%
```

### Visitor VMS

First visit: online slot or walk-in request, host approves, live face plus NIN, NIMC match at 85% or higher, embedding stored. Repeat visit: instant local match at 88% or higher. Internal checkpoints enforce zone permissions and pass expiry; overstays raise alerts.

### SITREP and fence-tripping

A supervisor's one-tap Stop Work (with mandatory reason and ETA) is broadcast to everyone and the ATC engine flips affected gate clearances to RED. A signed fence-sensor event creates an ACTIVE alert, highlights the sector on the command map, plays the alarm, and records the PTZ preset sent to the nearest camera.

## 3. Data model (core)

```mermaid
erDiagram
  Facility ||--o{ Zone : has
  Facility ||--o{ TruckQueueSlot : receives
  Consignment ||--o{ TruckQueueSlot : contains
  TruckQueueSlot ||--o{ WeighbridgeRecord : "two passes"
  VisitorIdentity ||--o{ VisitSlot : books
  VisitorIdentity ||--o{ CheckpointScan : scanned
  Zone ||--o{ CheckpointScan : at
  Zone ||--o{ PerimeterFenceEvent : sector
  DutyPost ||--o{ SecurityGuard : assigned
  SecurityGuard ||--o{ GuardShiftLog : works
```

`AlgorithmConfig` (MD rules), `BayCapacity`, `DepartmentSitrep`, `WeightOverrideAudit` and `VendorInvoiceAudit` complete the model. Guard tables are in the `security` schema.

## 4. Setup (development)

Prerequisites: Node.js 20 or 22 LTS, a Neon (or any PostgreSQL 16 with `pgvector`) database. Docker is only needed for deployment.

```powershell
# 1) API
cd apps/api
# create .env from ../../.env.example and set DATABASE_URL to your database (direct connection, sslmode=require)
npm install
npx prisma generate
npx prisma db push
npm run seed          # demo data; re-run any time to reset the demo
npm run dev           # http://localhost:4000

# 2) Web (second terminal)
cd apps/web
npm install
npm run dev           # http://localhost:3000

# 3) Verify the backend end to end (third terminal, in apps/api)
npm run smoke         # expects: ALL CHECKS PASSED
```

Optional hardware simulators (Python 3.11+):
```powershell
cd edge-agent
pip install -r requirements.txt
$env:EDGE_SECRET_KEY="<same value as in apps/api/.env>"
python weighbridge_reader.py --source sim --plate <a GREEN truck plate>
python fence_sensor_simulator.py --sector LAGOS-PERIM-N --once
```
The simulator accepts a real indicator too: `--source serial --port COM3` or `--source modbus --host <ip>`.

## 5. MD / CSO demo script (about 12 minutes)

Before you start: sign in as `md@iilpsp.demo` (password `Demo@12345`), open **Demo Lab** and press **Reset demo data** (or run `npm run seed` in `apps/api`), open `http://localhost:3000`, and keep the API terminal visible. Say that no hardware is connected: every button drives the same live API and database the real devices use.

| # | Where | Do this | What they should see | What it proves |
|---|---|---|---|---|
| 1 | `/` | Point at the KPI cards and queue preview | Live counts, banner shows LIVE and production operational | One view across gate, yard, scale, guards and fence |
| 2 | `/` MD builder | Tick **Seasonal storage mode**, set Spot 80 / Contract 60 / Depot 20, **Save** | Queue preview re-orders instantly | Operations change the algorithm without developers (Problem 4) |
| 3 | `/atc-queue` | Demo buttons **1**, then **2**, then **3** | Delayed truck held RED while the ready truck goes GREEN; on arrival it keeps priority (AMBER if the bay is full); when the bay frees it goes GREEN first | The MD directive: ready trucks are not blocked, delayed trucks are not dropped (BO-03) |
| 4 | `/atc-queue` | Divert **SEED-CON-PKC**: 1 truck to IBADAN1, 2 to LAGOS | Driver notices listed, trucks move | Multi-depot consignment split |
| 5 | `/vms` | Approve a walk-in; press **Scan Repeat Contractor Face** | Granted via local match, clearance time under 2 s, no NIMC call | Zero-trust gate, no repeat API fees (BO-05) |
| 6 | `/vms` | Checkpoint: Emeka at LAGOS-PROD, then LAGOS-WH, then Unknown person | Zone denied, then granted, then denied | Zone-based access control (Problem 9) |
| 7 | `/vms` | Show Tunde Bakare's overstay alert | Expired pass flagged | Overstay detection |
| 8 | `/` or `/weighbridge` | **Trigger STOP WORK** (Conveyor) | Red flashing banner, OIL trucks drop to RED within seconds, propagation time shown | Floor-to-gate sync under 5 s (BO-06) |
| 9 | `/weighbridge` | **Resume Work** | Banner turns green, trucks recover | |
| 10 | `/weighbridge` | **Simulate Weighbridge Truck Scale Lock** twice | Scale stabilises and locks, gross then tare, net weight and variance appear on the ticket | No manual entry, signed readings (BO-01) |
| 11 | `/weighbridge` | Show the flagged historical tickets and the empty override trail | Variance alerts in red; overrides: zero | Auditability |
| 12 | `/security` | Show **200 billed vs 114 verified** | Overbilling in naira per day | Ghost-guard fraud made visible (BO-04) |
| 13 | `/security` | **Run Guard Missed Check-in Sweep**, then **Check in now** | Guards flagged POST UNATTENDED, then cleared | Duty-post accountability |
| 14 | `/security` | **Trigger Fence-Tripping Breach** | Alarm sound, flashing banner, sector pulses on the map, PTZ preset and response time shown | Breach to camera in under 10 s (BO-07) |

Closing line: each module deploys independently, so the group can start with the gate and guards, then add the truck yard, then the weighbridge and SITREP (Problem 10).

## 5b. Who can see what

| Role | Gate & Visitors | Truck Yard | Weighbridge & Factory | Security & Perimeter | Operations Rules | Demo Lab | Users |
|---|---|---|---|---|---|---|---|
| Managing Director | yes | yes | yes | yes | yes (edit) | yes | no |
| Chief Security Officer | yes | no | no | yes (edit) | no | no | no |
| Supply Chain Manager | no | yes | yes (view) | no | yes (edit) | no | no |
| Production Supervisor | no | no | yes (Stop/Resume Work, overrides) | no | no | no | no |
| Gate Security | yes | yes | no | no | no | no | no |
| Yard Marshal | no | yes | no | no | no | no | no |
| System Administrator | all | all | all | all | all | no (MD only) | yes |

Everyone signed in sees the Overview and the alert strip (stop-work and fence alerts). Pages the person cannot open are hidden from the menu and refused by the API.

## 6. Environment variables (`apps/api/.env`)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection (needs the `vector` extension) |
| `JWT_SECRET` | 32+ chars; also seeds the placeholder supervisor-override signature |
| `EDGE_SECRET_KEY` | 32+ chars; shared with edge daemons for HMAC signing |
| `NIN_HASH_PEPPER` | 32+ chars; keyed hash for NINs and guard biometric templates |
| `EMBEDDING_ENC_KEY` | 64 hex chars (AES-256-GCM for stored embeddings) |
| `NIMC_MATCH_THRESHOLD`, `LOCAL_MATCH_THRESHOLD` | 0.85 and 0.88 |
| `NIMC_PROVIDER` | `mock` today |
| `REDIS_URL` | Optional; nothing depends on it yet |
| `DEMO_OPEN` | `false` (default) = login + role checks enforced; `true` = open demo |
| `ENABLE_DEMO_TOOLS` | `true` (default) shows the Demo Lab and simulator endpoints to MD/Admin; set `false` in production |

Web app: `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` (default `http://localhost:4000/api/v1`).

## 7. Current limitations (read before a real deployment)

- **Face recognition and NIMC are mocks.** Repeat-visit recognition works only for the demo faces (`demo:<name>`); real webcam frames enroll on the first visit but do not match later until a real engine (InsightFace, AWS Rekognition or Prembly) is plugged into `FaceEmbeddingExtractor` and `NimcProvider`.
- **Login is ON by default** (`DEMO_OPEN=false`). Roles are enforced on the API and on the live socket feed. Set `DEMO_OPEN=true` only for an open, no-login demo. Seeded accounts use the password `Demo@12345`: change them (Users page, or the Password button) before any real use. Logins are rate-limited (5 failures per 10 minutes). Tokens last 12 hours and there is no refresh or logout-everywhere yet.
- **Driver SMS/WhatsApp, real ONVIF PTZ calls and the MQTT sensor subscriber are not wired.** Diversion notices are logged and shown in the UI; PTZ dispatch records the preset; fence sensors use the signed HTTP endpoint.
- **Biometric and NIN data is sensitive personal data** (Nigeria Data Protection Act 2023). Settle hosting region, consent, retention and access controls before using real data.
- Database changes use `prisma db push`; generate proper migrations before production.

## 8. Deployment outline

1. Linux server with Docker, a managed or self-hosted PostgreSQL 16 with `pgvector`, HTTPS reverse proxy (for example Caddy) in front of the web app and API.
2. Fresh random secrets for every variable above; do not reuse development values.
3. Prisma migrations instead of `db push`; daily database backups.
4. Edge daemons run on mini-PCs at each weighbridge and sensor cabinet, pointing at the HTTPS API with the shared signing key.
5. Roll out module by module as agreed with the MD.
