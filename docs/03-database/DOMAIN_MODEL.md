# Domain model

**Status:** DRAFT. Review is gate **G1**. Reviewers: @Hashtrak-sh, @akshit-anand.

This document explains *what* the entities are and *why* they're shaped this way. Column-level detail is in `SCHEMA_SPECIFICATION.md`. Diagrams are in `ERD.md`.

## 1. Design principles
1. **Booking is the aggregate root** of the transaction. Every change to booking state goes through `BookingEngine.transition()`.
2. **Configurable master data, controlled transactions.** Taxonomies (disciplines, groups, products, parameters, methods, units, reason codes) are configurable data. Transactional entities (booking, payment, report…) are fixed tables with real columns, foreign keys and CHECK constraints. JSONB is used only for (a) extension attributes on master data, (b) small structured values such as an address or a report's review checklist, (c) frozen snapshots, (d) raw import and webhook payloads.
3. **Immutability of history.** Published or released things are never updated in place: report versions, dispatches, recorded intakes, ledger entries, custody events, status history, audit log, issued financial documents. Corrections are new rows.
4. **Snapshots at commitment points.** A booking stores what it was sold: price, GST rate, method, range, and accreditation certificate and validity. Later master-data changes never change existing bookings or financial records.
5. **Who did what is part of the data.** A report version records who prepared and who signed it; an intake records who received the samples. One lab user may do all of it (ADR-025). Break-glass access is the one rule that needs two people, enforced by a CHECK.
6. **Tenant keys on every row** that belongs to an organisation, so RLS and repository scoping are possible. Composite foreign keys guarantee that a child's keys equal its parent's.
7. **Money as integer paise**, and a **double-entry ledger** keeps customer money, lab payables, refunds, credits and (future) platform fees separate.

## 2. Bounded areas and aggregates

### 2.1 Identity and organisations
- **Organisation** (tenant): `CUSTOMER`, `LAB` or `PLATFORM`. Customer segment: `INDIVIDUAL`, `BUSINESS`, `INDUSTRY`, `GOVERNMENT`. A lab organisation can exist **unclaimed** (no members), created from NABL import.
- **AppUser**: a global identity (email, later phone). It isn't tied to one organisation.
- **Membership**: user ↔ organisation, with roles (`membership_role`). Lab memberships hold the one lab role, `LAB_USER`, and are assigned to sites (`membership_site`).
- Authentication artefacts: OTP challenges, sessions, invitations. **Consent**: which terms a user accepted, and when.

### 2.2 Master data
- **Taxonomy → NodeType (levels) → Node (values)**. The scope hierarchy is one taxonomy (`SCOPE`) with levels `DISCIPLINE → GROUP → PRODUCT → PARAMETER`. Test methods and standards are a separate taxonomy (`METHOD`), because one method serves many parameters. Reason codes, units, sample conditions and so on are further taxonomies.
- Each node has a stable `id` and a stable `code`. There is no version history; changes are audited.
- **Import jobs** stage rows from CSV or Excel. How Ops edits a master list is still to be specified (ADR-025).
- **SearchSynonym**: abbreviations and the terms they expand to.
- The accreditation body (NABL) and the standard of each lab category are constants in `packages/core/src/labs/accreditation-scheme.ts`, not tables.

### 2.3 Labs
- **LabSite** belongs to a lab organisation. It holds address, geo point (approved), receiving setup and the derived `is_bookable`. Claim status is on the organisation. Non-public contact details are in **LabSitePrivate**. `missed_sla_count` on the site counts missed SLAs for scoring.
- **Accreditation** belongs to a lab site: certificate number, standard, category (`TESTING` / `CALIBRATION`), validity and status. **AccreditationEvent** lists what NABL did to it.
- **ScopeLine** belongs to a site and an accreditation and points to taxonomy nodes (discipline, group, product, parameter) and a method node, plus a range and a site type. It also carries the lab's price, prep charge, GST rate, sample quantity and packaging, TAT and availability. The price is changed in place.
- **TestPackage** and **TestPackageLine**: several tests a lab sells at one price.
- Operational configuration: **ReceivingHours**, **SiteClosure**, **RetentionRule**, **SlotTemplate**, **Slot**.
- Onboarding: **LabClaimRequest**, **KycDocument**, **BankAccount** (encrypted, verified).

### 2.4 Customers
- **CustomerSite** (plants and offices, geo, billing details), **LeadRequest** ("request this lab" and no-result leads). An organisation's default site and report recipients are columns of `organisation`.

### 2.5 Booking (aggregate root)
- **Booking**: customer org, requester, lab site (and lab org, denormalised), status, slot, money totals (snapshotted), deadlines, flags (deviation, on-behalf-of).
- **BookingLine**: one per parameter. Points to the `scope_line`, and holds a frozen snapshot, its own prices and a line status.
- **Sample**: one per sample the customer declares (item, batch, quantity, container, hazard class, retention preference), with the lab's sample id and status once received.
- **BookingStatusHistory**: every transition.
- **CounterOffer**: the slot, quantity and/or price proposal and the response.
- **SlotHold**: capacity reservation while REQUESTED or COUNTERED.
- **BookingFlag**: something to watch that is not a state: sample not arrived, payout hold, accreditation lapsed.
- **BookingTransition**: the legal transitions as reference data, read by the status guard trigger.

### 2.6 Custody
- **Dispatch**: how the customer sends the samples (in person or own courier). A correction is a new version.
- **Intake**: what the lab found on arrival (count, batch, checklist, photos through the custody event), the outcome, and the customer's answer to a deviation. A replacement is a new version.
- **SampleLabId**: every id the lab gave a sample.
- **CustodyEvent**: append-only events per booking, with **CustodyEventPhoto**.
- **QrSigningKey**: key registry (KMS key references, status, rotation). Only the `REPORT` key is in use.

### 2.7 Reports
- **Report**: one logical report per booking. It owns the report number and the ULR.
- **ReportVersion**: each upload and its review lifecycle. The bound sample, who prepared and who signed it, the review checklist, original and stamped file, hashes, verification code, supersession.
- **ReportShareLink**, **ReportAccessLog**, **BreakGlassGrant** (time-boxed platform access to a report file, approved by a second person).

### 2.8 Payments and finance
- **PaymentOrder** (an attempt) → **PaymentTransaction** (gateway-confirmed movements). **GatewayWebhookEvent** (raw, deduplicated).
- **Refund**, **Payout** with **PayoutItem** (bookings included in a payout). A payout hold is a `PAYOUT_HOLD` **BookingFlag**.
- **Ledger**: `ledger_journal` (one business event), `ledger_entry` (debit/credit lines, balanced per journal, each with its account code and, for a party account, the organisation).
- **FinancialDocument** (invoice, receipt, credit note, refund note) with **DocumentSeries** for gapless numbering per issuer and financial year.
- **FeeRule** (platform fee, zero in the MVP), **SettlementReportLine** (imported gateway settlement data for reconciliation).

### 2.9 Disputes and ratings
- **Dispute** (type, status, assignment, decision, outcome), **DisputeMessage**, **Rating**. Evidence files are attached through `file_link`.

### 2.10 Notifications
- **NotificationTemplate** (event × channel × locale × version), **Notification** (per recipient per channel, with in-app read state), **NotificationPreference**.

### 2.11 Platform
- **AuditLog** with **AuditLogChain** (the hash chain, sealed by the worker), **OutboxEvent**, **ProcessedEvent**, **Timer**, **IdempotencyRecord**, **ConfigParameter**, **HolidayCalendar**.

## 3. Key relationships (prose)
- Organisation(LAB) 1—N LabSite 1—N Accreditation 1—N ScopeLine N—1 Node(PARAMETER), N—1 Node(METHOD).
- LabSite 1—N TestPackage N—N ScopeLine (through TestPackageLine).
- Organisation(CUSTOMER) 1—N Booking N—1 LabSite. Booking 1—N BookingLine N—1 ScopeLine.
- Booking 1—N Sample 1—N SampleLabId. Booking 1—N Dispatch, 1—N Intake, 1—N CustodyEvent, 1—N BookingFlag, 0..1 Report 1—N ReportVersion N—1 Sample.
- Booking 1—N PaymentOrder 1—N PaymentTransaction. Booking 1—N Refund. Payout 1—N PayoutItem N—1 Booking.
- LedgerJournal 1—N LedgerEntry. Journals reference the booking, payment, refund or payout that caused them.
- Booking 0..N Dispute. Booking 0..2 Rating (customer→lab, lab→customer).

## 4. Questions for the G1 review
1. Four platform roles (ADR-012), or a single `PLATFORM_OPS` role plus permissions?
2. RLS as defence in depth (ADR-005): confirm after the spike.
3. Booking numbers: is `LC-YYMM-NNNNNNN` acceptable, or does the owning authority have a numbering standard?
4. Does each lab site invoice separately (site GSTIN), or the lab organisation (OQ-08)?
5. Should `CustomerSite` be required for every non-individual booking (billing address source)?
