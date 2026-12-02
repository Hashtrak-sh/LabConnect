# Scope and exclusions

**Status:** Approved baseline, updated for ADR-024 and ADR-025. In scope does not mean built: refunds, disputes, payouts, ledger postings and Ops editing of master lists are not built yet.

## 1. In scope for the MVP

| Capability | MVP scope |
|---|---|
| Master data | Configurable taxonomies. Manual import (CSV/Excel) of NABL lab, accreditation and scope data with preview and duplicate detection. How Ops edits a master list is still to be specified (ADR-025). |
| Lab directory and search | Public search by text, location radius, discipline, product, parameter, method/standard, TAT, price, accreditation status. Map and list. Lab site profile pages. "Request a lab" lead capture. |
| Lab onboarding | Claim (certificate no. + OTP to the NABL-registered email; manual fallback), KYC documents, bank details, lab users, receiving hours, closures, slots, submission instructions, retention periods, price per test. |
| Customer onboarding | Sign-up via email OTP, organisation creation (individual or organisation), customer sites, user invitations, roles. |
| Booking | One lab site, one or more samples, one or more parameters from that site's scope, request details, preferred slot, estimate, attachments, duplicate warning. |
| Lab decision | The lab user accepts, rejects (with reason) or counters (slot, price of a line and/or quantity). Decision SLA timers and expiry. |
| Payment | Online payment through ICICI (methods to be confirmed), webhook verification, reconciliation, refunds, payment receipts. |
| Handover | Drop instructions, sample slips, dispatch by own courier or in person, drop deadline, arrival watch (`NOT_ARRIVED` flag). |
| Receipt | One intake by the lab user: count, batch, checklist, photos; accept, ask the customer, or reject. Customer consent to a deviation (proceed, replace, cancel). |
| Testing and report | Status updates, expected report date, the lab user uploads a PDF and binds it to a received sample, completes the review checklist, signs and releases it or reopens it, QR stamping, amendments and superseded versions. |
| Verification | Public verification page by ULR or code (authenticity and limited metadata), in-browser hash comparison, time-limited revocable share links. |
| Post-release | 15-day dispute window, disputes with evidence, Ops decisions, refunds, payout holds, ratings (Should). |
| Finance | Ledger, refunds, payouts (mechanism to be decided), financial documents (invoice, receipt, credit note, refund note), reconciliation exports. |
| Admin | Ops board, lab and user management, master data, configuration (SLAs, windows, fees set to zero, policies), audit log viewer, dispute management. |
| Notifications | Email and in-app, with preferences for non-action notifications. |
| Platform | Audit log, outbox and events, timers, file handling with malware scanning, observability. |

## 2. Deferred (designed for, not built)

| Item | Earliest phase | Design hook |
|---|---|---|
| Booking calibration labs | Phase 2 | `accreditation.lab_category`, bookable rule |
| SMS, WhatsApp, phone OTP | Phase 2 | `NotificationChannel` interface, `app_user.phone_verified_at` |
| Hindi UI | Phase 2 | i18n keys from day one |
| Automated NABL ingestion | Phase 2 | — |
| Saved searches, compare 3 labs (FR-DIS-08) | Phase 2 | — |
| Multi-item cart, recurring bookings | Phase 2 | `booking` stays single-item |
| Structured results entry, ULR auto-numbering | Phase 2 | `report_parameter_result` |
| Lab group (multi-site) dashboards | Phase 3 | `lab_site.organisation_id` |
| Supplementary payments (FR-PAY-08) | Later | — |
| In-booking chat (FR-SUP-04) | Phase 2 | — |
| Lab Android app | Phase 2 | — |
| LIMS integration | Phase 3 | — |
| Platform fee or commission | Policy decision | `fee_rule`, ledger account `PLATFORM_FEE_REVENUE` |

## 3. Excluded from the MVP (do not build)

- Platform-arranged pickup, delivery, riders, logistics partners, pickup OTP, GPS tracking, transit states (`IN_TRANSIT`), logistics webhooks, transport charges, cold-chain services. (The customer recording a dispatch by their own courier is in scope, ADR-025.)
- Medical laboratories (ISO 15189) and any patient data.
- Subcontracting tests to another lab.
- Negotiated quotations (a lab's revised price in a counter-offer is in scope, ADR-025), purchase orders, credit terms, bank transfer against PO.
- Lab roles other than the lab user.
- Hazardous, radioactive or Dangerous Goods samples.
- On-site testing at the customer's premises.
- Native mobile apps.
- Interpreting results or giving compliance advice.
- Any change to report content by the platform.
