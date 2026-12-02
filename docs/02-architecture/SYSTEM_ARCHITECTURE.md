# System architecture

**Status:** Approved at gates G1 and G2 (2026-11-25).

## 1. Style
A **modular monolith**, deployed as two runtime services that share one codebase and one database:
- `api`: NestJS HTTP API (synchronous requests, webhooks).
- `worker`: NestJS standalone application that runs the outbox relay, SQS consumers, the timer processor, scheduled jobs (reconciliation, search sync, expiry sweeps) and file post-processing.

Plus `web`, the Next.js application (SSR for public lab pages and verification, and client dashboards for customer, lab and admin).

Services are split out only if load or team size demands it (ADR-001).

## 2. Context diagram

```mermaid
flowchart LR
  subgraph Users
    C[Customer users]
    L[Lab users]
    O[Platform staff]
    P[Public verifier]
  end
  subgraph LabConnect[AWS ap-south-1]
    WEB[web - Next.js]
    API[api - NestJS]
    WRK[worker - NestJS]
    PG[(PostgreSQL + PostGIS)]
    OS[(OpenSearch)]
    RD[(Redis)]
    S3[(S3: files, reports)]
    SQS[[SQS queues]]
    KMS[KMS: encryption keys]
  end
  ICICI[ICICI payment gateway]
  MAIL[Email provider - SES]
  OSM[Map tiles / geocoder]
  C & L & O & P --> WEB
  WEB --> API
  API --> PG & RD & S3 & KMS & OS
  API -- outbox rows --> PG
  WRK --> PG & SQS & OS & S3 & KMS & MAIL
  ICICI -- webhooks --> API
  API & WRK --> ICICI
  WEB --> OSM
  WRK --> OSM
```

## 3. Components

| Component | Responsibility | Tech |
|---|---|---|
| web | Public search, lab pages, verification page (SSR), dashboards | Next.js App Router, React, TypeScript, Tailwind, shadcn/ui, TanStack Query |
| api | REST `/v1`, auth, RBAC, domain modules, webhook intake | NestJS, Prisma, Zod/class-validator |
| worker | Outbox relay → SQS, consumers (notifications, search indexing, files), timers, reconciliation, sweeps | NestJS standalone, AWS SDK |
| PostgreSQL 16 + PostGIS | Source of truth, including geo queries | Amazon RDS (Multi-AZ in prod) |
| OpenSearch | Derived search index (scope lines with geo_point) | Amazon OpenSearch Service |
| Redis | Rate limits, OTP throttles, short-lived caches. **Not** used for business locks that must survive a restart (those use Postgres). | ElastiCache for Redis / Valkey |
| S3 | Report originals and stamped copies, photos, attachments, KYC docs, imports, financial PDFs | Versioning, SSE-KMS, Block Public Access |
| SQS | Event distribution, with a DLQ per queue | Standard queues. FIFO where per-booking order matters (`notifications`). |
| KMS | Data keys for S3 and RDS. The HMAC keys of the QR purposes are still created for `qr_signing_key`; nothing signs with them. | — |
| SES | Transactional email (ap-south-1) | Behind the `EmailChannel` interface |
| Malware scanning | Scan every upload before it's usable | GuardDuty Malware Protection for S3 (availability to verify, ADR-010) |

## 4. Key flows

### 4.1 Write path for any state change
1. The API guard authenticates, resolves the membership and checks permission.
2. The domain service opens a transaction, loads the aggregate with `SELECT … FOR UPDATE`, and validates the state transition and rules.
3. It writes the changes, a `booking_status_history` row, an `audit_log` row and an `outbox_event` row **in the same transaction**.
4. Commit. The worker relays outbox rows to SQS. Consumers send notifications, update search, schedule timers, and so on.

### 4.2 Payment
Customer: Pay → API creates a `payment_order` (idempotency key) → `PaymentGateway.createOrder()` → hosted checkout (no card data touches LabConnect) → the gateway webhook hits `/v1/webhooks/payments/icici` → signature verified, `gateway_webhook_event` stored (unique event id) → the Payments module marks it captured → the Booking engine moves `ACCEPTED → PAID → HANDOVER_SET` → events (ledger postings are not built). Reconciliation polls `fetchStatus()` for pending orders.

### 4.3 Dispatch and intake
On HANDOVER_SET, Custody sets the drop deadline and the arrival watch → the customer prints a plain slip per sample (from the booking's samples) → records the dispatch, confirming the sample count and the batch: own courier (→ SHIPPED) or in person (no state change) → at the lab, the lab user records one intake (`POST /v1/bookings/{id}/intake`: count, batch, checklist, photos) → accept (RECEIVED, lab sample IDs), ask the customer (ON_HOLD) or reject (INTAKE_REJECTED). On ON_HOLD the customer proceeds (RECEIVED) or sends a replacement (HANDOVER_SET); cancelling waits for refunds. If nothing arrives by the deadline or the expected arrival plus the grace, the worker flags the booking `NOT_ARRIVED`.

### 4.4 Report release
The lab user requests an upload URL → uploads the PDF straight to the S3 quarantine prefix → a malware scan result event arrives → the worker validates the PDF, computes SHA-256 and promotes the file to the clean prefix → the lab user binds it to a received sample (confirming booking number and batch) and submits → the worker stamps the verification QR onto a copy (the original is kept) and hashes it → the lab user reviews the stamped copy, completes the review checklist and releases it → in one transaction: version RELEASED with the signatory recorded, booking REPORT_RELEASED, 15-day timer (ADR-014). At its end the booking is COMPLETED; payouts are not built.

## 5. Cross-cutting
- **Time:** UTC in storage. Business calculations use the `Asia/Kolkata` business calendar. An injectable `Clock` keeps timers testable.
- **Idempotency:** `Idempotency-Key` on every POST that has side effects. Stored in Postgres for financial and state operations.
- **Concurrency:** optimistic `lock_version` on aggregates for API updates (`If-Match`), plus row locks inside transitions.
- **Adapters:** `PaymentGateway`, `EmailChannel`, `SmsChannel` (stub), `WhatsAppChannel` (stub), `Geocoder`, `MapTiles`, `MalwareScanner`, `SearchIndex`, `PdfStamper`. Each has a fake implementation for tests and local work.
- **Feature flags:** `config_parameter` entries with code-level defaults (no third-party service).

## 6. Environments
Local (docker-compose + LocalStack), UAT (from `main`), Production (from `production`). See `07-operations/AWS_ENVIRONMENTS_AND_DEPLOYMENT.md`.
