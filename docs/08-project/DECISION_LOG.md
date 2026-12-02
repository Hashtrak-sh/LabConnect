# Architecture decision log

**Status:** Living document. New ADRs are appended. A changed decision gets a new ADR that supersedes the old one, and the old one is never edited (except its status line).

Template:
```
## ADR-NNN: Title
- Status: Proposed | Accepted | Superseded by ADR-XXX
- Date: YYYY-MM-DD · Deciders: …
- Context: …
- Decision: …
- Alternatives: …
- Consequences: …
```

---

## ADR-001: Modular monolith with API + worker
- Status: **Accepted** (G1, 2026-11-24) · Deciders: both developers
- Context: Two developers, an MVP at B2B scale (2k bookings/day peak), strong transactional consistency needs around bookings and money.
- Decision: One NestJS codebase deployed as `api` and `worker` services, one PostgreSQL database, strict module boundaries enforced by lint, and integration through an outbox to SQS.
- Alternatives: Microservices (operational overhead too high), a single process (timers and consumers would compete with HTTP).
- Consequences: Simple transactions. Services can be extracted later along module lines.

## ADR-002: Monorepo with pnpm workspaces and Turborepo
- Status: **Accepted** (HS) · Context: Shared types, contract and state machine between web and API. Decision: as stated. Consequences: one CI pipeline, CODEOWNERS per path.

## ADR-003: Contract-first OpenAPI
- Status: **Accepted** (G2, 2026-11-25)
- Context: Two developers building opposite sides of the same workflows in parallel.
- Decision: `packages/api-contract/openapi.yaml` (split per module) is the source. Types and the client are generated. Contract tests validate the implementation.
- Alternatives: Code-first (Nest Swagger decorators). It's easier for one developer but makes parallel work riskier.
- Consequences: Contract PRs come before feature PRs (COLLABORATION_GUIDE §2).

## ADR-004: Prisma ORM with raw SQL migrations for advanced constraints
- Status: **Accepted** (G1, 2026-11-24)
- Decision: Prisma for models and queries. Raw SQL in migrations for CHECK constraints, partial indexes, triggers, PostGIS, RLS and partitions.
- Consequences: Two migration sources in one folder. Drift checks in CI.

## ADR-005: PostgreSQL RLS as defence in depth for tenant isolation
- Status: **Accepted** (G1, 2026-11-24). Spike P1-08 passed on 2026-11-24.
- Decision: Application-level scoping is primary. RLS uses `SET LOCAL app.*` inside per-request transactions, set by `withDbContext` in `packages/database`.
- Spike result: with Prisma 7.10, the `pg` driver adapter and transaction-local settings, tenants stayed isolated across reused connections, under 600 concurrent units of work on a pool of 4, and through PgBouncer in transaction mode. The fallback (application scoping plus a nightly audit query) is not needed. Details and limits are in `TENANT_ISOLATION.md` §3.
- Alternatives: App-level only (simpler, but a single bug leaks data), schema-per-tenant (doesn't fit shared booking rows).
- Alternatives for setting the context: a per-query client extension. Rejected: inside an interactive transaction its writes were committed although the transaction rolled back.
- Consequences: Every request uses an interactive transaction, which holds one pooled connection for its whole length, so no slow external call (payment gateway, S3, email) is made inside one. Prisma's defaults (2 s to get a connection, 5 s per transaction) are set deliberately per use. The application connects as login users that inherit `app_rw` or `app_worker`, never as the owner. RDS Proxy is not verified.

## ADR-006: In-house passwordless authentication
- Status: **Accepted** (G2, 2026-11-25)
- Decision: NestJS-implemented email OTP, TOTP MFA, rotating refresh tokens, sessions in Postgres, throttles in Redis.
- Alternatives: Amazon Cognito (custom auth flows for OTP are complex, and role-based MFA and step-up are awkward), a third-party IdP (data residency and cost questions for a government operator).
- Consequences: A security-critical code path, so it needs thorough tests and a pen-test focus.

## ADR-007: OpenSearch for discovery, behind a SearchService interface
- Status: **Accepted** (G2, 2026-11-25). Postgres fallback implementation retained. Revisit if benchmarks show Postgres meets NFR-03.

## ADR-008: Database-backed timers processed by the worker
- Status: **Accepted** (G1, 2026-11-24)
- Decision: A `timer` table, `FOR UPDATE SKIP LOCKED` polling every 15 s, idempotent handlers that re-check state.
- Alternatives: Temporal (powerful, but adds infrastructure), EventBridge Scheduler per timer (high cardinality, harder to test), SQS delay (maximum 15 min).
- Consequences: Simple to test with a fake clock. Throughput is ample for the MVP.

## ADR-009: Settlement and payout mechanism
- Status: **Pending**, depends on OQ-01/02. Options A/B/C in `ICICI_PAYMENT_INTEGRATION.md` §5. Interim: Option C (manual payout file).

## ADR-010: Malware scanning with GuardDuty Malware Protection for S3
- Status: **Proposed**. Verify availability and pricing in ap-south-1. Alternative: ClamAV in a Lambda or ECS task. The `MalwareScanner` interface allows either.

## ADR-011: One endpoint per state transition
- Status: **Accepted** (G2, 2026-11-25)
- Decision: `/accept`, `/reject` and `/counter` replace the FS's single `/decision` endpoint. Likewise for receipts and reports.
- Consequences: Precise permissions, simpler validation, clearer audit.

## ADR-012: Four platform roles
- Status: **Accepted** (G1, 2026-11-24). `PLATFORM_OPS`, `PLATFORM_DATA_STEWARD`, `PLATFORM_FINANCE`, `PLATFORM_ADMIN`, to support four-eyes on master data and segregation of finance duties.

## ADR-013: OpenStreetMap-based maps via self-hosted tiles and geocoder
- Status: **Proposed**, pending OQ-17. Provider interfaces allow switching (CD-34).

## ADR-014: Stamp the verification QR at report submission
- Status: **Accepted** (G2, 2026-11-25)
- Decision: The worker stamps the copy when the Maker submits. The Checker reviews the stamped copy. Publishing is a synchronous transaction. The code resolves to Not found until release.
- Consequences: No asynchronous gap between approval and release. Stamping failures surface before approval.

## ADR-015: AWS CDK (TypeScript) for infrastructure as code
- Status: **Proposed. Adopted as the default for P3-11 (2026-11-25) under the single-developer MVP defaults; to be confirmed by @Hashtrak-sh and reviewed by @akshit-anand.** Nobody has approved it yet: if the choice changes, `infrastructure/` is replaced. Alternative: Terraform. CDK chosen for a single-language codebase.
- As built (P3-11): `infrastructure/` is the CDK v2 app (TypeScript, `aws-cdk-lib` 2.x, `tsc` plus the `aws-cdk` CLI, no extra tooling), with offline assertion tests in Vitest. See `infrastructure/README.md`. Nothing is deployed.

## ADR-016: Identifiers and money representation
- Status: **Accepted** (G1, 2026-11-24). UUIDv7 primary keys generated in the application, separate human-readable references, integer paise for money, basis points for rates.

## ADR-017: Branching model
- Status: **Accepted** (product owner, Nov 2026). `production` (prod), `main` (UAT), `dev-lab`, `dev-customer`, optional feature branches. See GIT_WORKFLOW.

## ADR-018: Test tooling
- Status: **Superseded by ADR-019** (test runner only). Jest for NestJS apps, Vitest for web and packages, Testcontainers, Playwright, k6, fast-check.

## ADR-019: Vitest as the single test runner; NestJS 12 (ESM)
- Status: **Proposed** (@Hashtrak-sh agreed 2026-11-24; needs @akshit-anand's review as a shared change)
- Date: 2026-11-24 · Deciders: both developers
- Context: ADR-018 chose Jest for the NestJS apps. The current NestJS major (12) is published as ES modules only, and its official starter tests with Vitest. Jest's ES-module support is still experimental. NestJS 11, the last CommonJS line, is now tagged `legacy`.
- Decision: Use NestJS 12 with ES modules for `apps/api` and `apps/worker`, and Vitest for every app and package. Testcontainers, Playwright, k6 and fast-check from ADR-018 are unchanged. TypeScript stays on 6.0.x until `@nestjs/cli` and `typescript-eslint` support 7.
- Alternatives: NestJS 11 + Jest (matches ADR-018 as written, but starts one major behind with an ESM migration ahead). NestJS 12 + Jest in experimental ESM mode (fragile).
- Consequences: One runner and one configuration style across the monorepo. Relative imports in the NestJS apps carry the `.js` extension. `CLAUDE.md` section 6 and `TESTING_STRATEGY.md` now say Vitest where they said Jest.

## ADR-020: `packages/core` for server-side code shared by the API and the worker
- Status: **Accepted** (2026-11-25), decided by @Hashtrak-sh alone during the single-developer period. @akshit-anand reviews it when he starts (shared change).
- Date: 2026-11-25
- Context: `MODULE_BOUNDARIES.md` says `apps/api`, `apps/worker` and `apps/web` share code only through `packages/*`. The platform services (Clock, config parameters, audit with its hash chain, outbox and relay, `processed_event`) are needed by both the API (it writes audit rows and events) and the worker (it relays events and seals the audit chain). The existing packages do not fit: `packages/shared` is pure data and helpers, `packages/database` is the schema and client.
- Decision: Add a workspace package `packages/core` (`@labconnect/core`): framework-free server-side code shared by `apps/api` and `apps/worker`, organised by module folder (`packages/core/src/platform/` now, `booking/` and others as they are built). It depends on `@labconnect/database` and `@labconnect/shared` only, never on `apps/*` or on a Nest package. The apps wrap it in thin Nest providers. The module-boundary rules of `MODULE_BOUNDARIES.md` apply to `packages/core/src/<module>/` as they do to `apps/*/src/modules/<module>/`, and `dependency-cruiser` enforces both. Everything in the package takes its time from an injected `Clock` (an ESLint rule forbids `new Date()` and `Date.now()` there). Its database tests run in `pnpm test:db` on the same Testcontainers setup as `packages/database`.
- Alternatives: duplicate the services in both apps (two copies of audit and outbox logic, which must not drift); put them in `packages/shared` (mixes server-only code with the code the web app imports); have the worker import from `apps/api` (breaks the rule that apps never import each other).
- Consequences: Domain logic that both processes need has one home and can be unit-tested without Nest. `apps/<app>/src/modules/<module>` holds only wiring (providers, controllers, queue consumers). A change to `packages/core` is a shared change, like `packages/database`.

## ADR-021: `packages/ui` on Tailwind CSS 4 and Radix, with the approved tokens as the Tailwind theme; maps on MapLibre GL
- Status: **Proposed** (2026-11-26) by @akshit-anand, for review by @Hashtrak-sh (shared change, D-04).
- Date: 2026-11-26
- Context: D-04 builds the design tokens and core components that every screen uses. `DESIGN_SYSTEM.md` (draft) names Tailwind CSS with shadcn/ui on Radix; the approved boards (`designs-pass-2/`, D-03) are drawn with a plain stylesheet, `lc.css`, whose semantic tokens already use the `--color-*`, `--radius-*`, `--shadow-*` and `--font-*` names that Tailwind 4 uses for its theme. `MAPS_AND_GEOCODING.md` leaves MapLibre GL or Leaflet to the design phase, with tiles behind a configurable URL (ADR-013, OQ-17).
- Decision: (1) `packages/ui` uses **Tailwind CSS 4**; `@labconnect/ui/styles.css` declares the approved semantic tokens as the Tailwind theme and clears the default palette (`--color-*: initial`), so a component can only use a semantic colour; the provisional brand primitives (`--qci-*`, OQ-19) stay in `:root` and are the one place to change for the QCI brand. (2) Interactive primitives (tabs, dialog and sheet, checkbox, slot) come from **Radix** (`radix-ui`), styled in the package, in the shadcn/ui way, without copying shadcn's files. (3) Maps use **MapLibre GL JS** with a raster tile URL from configuration and the attribution always shown; the map is loaded on the client only, when shown, and the list view stays the accessible way to every lab. (4) Components take all user-facing text as props from the app's messages. (5) Dependencies are pinned to exact versions published at least two weeks before they are added.
- Alternatives: port `lc.css` as plain CSS classes (closest to the boards, but hand-built dialog, tab and listbox accessibility, and no guard against raw colours); copy shadcn/ui's generated components (more code to own, and its default palette fights the semantic-only rule); Leaflet (simpler, but no vector tiles later and weaker clustering styling).
- Consequences: The web app imports `tailwindcss` and `@labconnect/ui/styles.css` and lists `packages/ui/src` with `@source`. A raw palette class or a hex literal in a component fails `packages/ui/src/tokens.test.ts` (DR-13). The token test also holds `styles.css` to every semantic token of the approved `lc.css`. Production map tiles remain open (OQ-17); on a developer machine the public OpenStreetMap tiles are acceptable for light use only.

## ADR-022: A prototype UAT on one EC2 instance with Docker Compose
- Status: **Proposed** (2026-11-27) by @akshit-anand, for review by @Hashtrak-sh (shared change: deployment).
- Date: 2026-11-27
- Context: The v0.1 prototype needs a shared UAT soon so people other than the developers can try it. The planned UAT (ADR-015, `infrastructure/`, P3-11 and P3-12) runs on ECS Fargate with RDS, SES, S3 and GuardDuty, and still waits for the account decisions (OQ-18, OQ-170, OQ-171), a verified SES sender (OQ-172, OQ-175) and a by-hand first deployment. An AWS account is available now.
- Decision: Until that UAT exists, run a **prototype UAT on a single EC2 instance**: Docker Compose (`deploy/ec2/`) with PostgreSQL and PostGIS, Redis, Mailpit, the API and the web app built from the repository's `Dockerfile` (the same images ECS would run), the `migrate` image on every start, and Caddy as the only published service (HTTPS through Let's Encrypt when a domain points at the instance). The processes run with `NODE_ENV=production` and `APP_ENV=uat`, so the fake payment gateway and SMTP mail are allowed and nothing production-only is weakened. All email is caught by Mailpit, whose page is password protected. The worker, S3 and OpenSearch are left out for now; search runs on PostgreSQL. Secrets are generated on the instance by `make-env.sh` into a git-ignored `.env`.
- Alternatives: the ECS stacks now (the right target, but blocked on the decisions above and a heavier first deployment); a developer machine exposed through a tunnel (not shared, not stable); Lightsail or another host (another account and toolchain).
- Consequences: A shared UAT in about an hour once an instance and, ideally, a domain exist. It is one machine: no high availability, backups by hand (`pg_dump`, EBS snapshots), no managed database, real email not delivered (testers read codes in Mailpit). Behind the proxy the web app needs three things, which come with the sign-in work (#70): cookies `Secure` when `WEB_BASE_URL` is HTTPS rather than when `NODE_ENV=production`; the return page checked against the public origin; and the visitor's address (`X-Forwarded-For`, last entry) passed to the API's sign-in calls, so the per-address code limits count visitors, not the web server (OQ-89). ADR-021 is proposed in #68. The ECS stacks in `infrastructure/` are unchanged and remain the path to the real UAT and production.

## ADR-023: One booking transition registry for every process; the booking reads compose other modules' read functions
- Status: **Proposed** (2026-11-28) by @akshit-anand, for review by @Hashtrak-sh (shared change: `packages/core`, booking engine, module boundaries). Built in #88, #89 and I3-LAB-01 during the solo period.
- Date: 2026-11-28
- Context: Booking transitions run in two processes: the API (a Checker accepts) and the worker (a timer expires a request, a payment notification confirms it). Each built its own `TransitionRegistry`, so a guard or an effect added for one could be missing in the other (for example, the slot hold released on reject but not when the same request expires). The booking module must not import `payments` (MODULE_BOUNDARIES rule 3), so the T-09 guard cannot be registered inside it. Separately, `getBooking` must show data that custody (hold case), disputes (ratings) and labs (the site's private contact) own, and booking may not call custody synchronously.
- Decision:
  1. **One registry builder** at the root of `packages/core` (`booking-transitions.ts`: `createBookingTransitionRegistry`, `createBookingEngine`), outside every module folder because it is wiring. Each module contributes its guards and effects there; the API's `BookingModule` and the worker each build one engine with it, and `PaymentsRuntime` takes the engine it is given.
  2. **Booking reads compose read functions.** `getBookingDetail` reads what booking owns; the API's booking module adds the read-only functions of the owning modules (`latestBookingHoldCase`, `bookingRating`, `labSitePublicContact`), only after `getBookingDetail` has shown that the actor may read the booking. This is rule 7 (UI composition through query services), not a command call; MODULE_BOUNDARIES says so. The booking reads join the reference tables of labs and masterdata in their own read-only SQL.
  3. **Snapshots read as stored, with a fallback.** A field of `booking.lab_snapshot` or `booking_line.snapshot` that is missing or not in the contract's shape is filled from what the row points to (scope line, price item, site, booked accreditation), as they are now. Today only the test-data factory writes such rows (the demo data, on EC2 too); T-01 (I3-CUS-01) writes full snapshots. The immutable `scope_line_version.snapshot` carries names only, not the codes the contract needs, so it cannot be the fallback.
  4. **"Paid" is a T-09 row in the status history**, the only way into PAID; from then on the customer sees the site's public contact (read under a system scope, listed in the `runAsSystem` source scan).
- Alternatives: a registry per app (the drift this removes); events from custody and disputes into a booking read model (right later, more moving parts now); writing full snapshots into the factory and re-seeding every environment (breaks the existing demo data until re-seeded).
- Consequences: A transition behaves the same in both processes, and a new guard or effect is registered once. `dependency-cruiser` cannot see calls made through the `@labconnect/core` barrel from an app module, so reviews check them. A fallback field shows today's reference data, not the data at booking time; that matters only for rows written before T-01 writes full snapshots.

## ADR-024: Sign-in by one-time code only
- **Status:** Accepted (2026-12-02, product decision). Needs the client's written agreement: specification of 30 November 2026, section 7.7, asks for MFA for lab users and Ops.
- **Decision:** Remove the authenticator (TOTP), recovery codes, the partial session and the step-up from the API, the contract, the web app and the permission model. Every role signs in with an emailed one-time code.
- **Consequences:** Supersedes the MFA parts of ADR-006 and of `AUTHENTICATION_AND_AUTHORISATION.md`. Report release, payouts and refunds rest on the session alone until the report is e-signed. The one-time code rules become the only protection of an account: a new request must not cancel a code for its owner, the code should be tied to the browser that asked, and wrong guesses need a limit over time. On a demonstration server the fixed code opens every demo account, Platform Ops included.

## ADR-025: Samples, dispatch and intake with one lab user; price on the test; the tables they replace removed
- **Status:** Accepted (2026-12-02, product decision), from the specification of 30 November 2026.
- **Context:** The specification replaces the scanned packages, the two-person receipt and the published price lists: the customer sends samples by their own courier with a plain slip, one lab user per site receives, signs and releases, and the price is set per test.
- **Decision:**
  1. **One lab role.** `LAB_MAKER` and `LAB_CHECKER` become `LAB_USER`. Self-approval rules (CD-22, CD-23 and the Maker/Checker parts of other documents) no longer apply; who prepared, reviewed and signed is recorded on the report.
  2. **Samples, dispatch, intake.** `sample`, `dispatch`, `intake` and `sample_lab_id` replace the request form, packages, receipts and hold cases. The state machine gains SHIPPED and INTAKE_REJECTED and loses SAMPLE_RECORDED and NO_SHOW; a late sample is flagged, not closed.
  3. **Price on `scope_line`.** A counter-offer may change the price of a line (supersedes CD-08).
  4. **Report release** needs the signatory's checklist and is verified publicly by ULR or code.
  5. **Removal.** Migration `20261202120000_remove_replaced_tables` drops 29 tables: 81 remain. Data with a new home is copied; request forms, packages, receipts, holds and price lists have none.
- **Not decided here:** the membership tables stay for now; `organisation_private` stays separate, because `organisation` is publicly readable and a row rule cannot hide its columns.
- **Consequences:** The bulk-import, change-set and lab-proposal operations that served the removed tables left the contract; none was built. How Ops edits a master list is still to be specified. Refunds (a rejected sample, a cancellation on hold), disputes, payouts and ledger postings are not built.
