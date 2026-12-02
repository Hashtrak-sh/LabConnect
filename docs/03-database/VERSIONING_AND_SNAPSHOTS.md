# Versioning and historical snapshots

**Status:** Approved at gate G1 (2026-11-24).

## 1. Two versioning patterns

| Pattern | Used for | How |
|---|---|---|
| **A. Versioned document, immutable when recorded or released** | `report_version`, `dispatch`, `intake`, `sample_lab_id` | A new version is a new row. Recorded or released rows are frozen by triggers; an `intake` only gains the customer's answer once. |
| **B. Append-only record** | `booking_status_history`, `custody_event`, `accreditation_event`, `consent`, `financial_document`, `ledger_*`, `audit_log` | Never updated. State is derived or denormalised onto the aggregate. |

Master data, labs, accreditations, scope lines and prices are current rows only: a change is made in place and audited, and bookings keep their own snapshot. How Ops edits a master list is still to be specified (ADR-025).

## 2. Effective dating
- Master data has `effective_from` and `effective_to` where they apply (`md_node`, `scope_line`, `accreditation.valid_from/valid_to`, `config_parameter`, `fee_rule`).
- "Active" means `status='ACTIVE'` **and** `now()` (or the booking date) falls in the effective window.

## 3. Booking snapshots (CD-39)
When a booking is submitted (T-01) or edited (T-02), the engine copies:

| Source | Into | Fields |
|---|---|---|
| `lab_site` + `accreditation` (current) | `booking.lab_snapshot` | Site, certificate no., body and standard (constants), category, valid_from/to, status, status_as_of, verification URL |
| `scope_line` (current) | `booking_line.scope_line_id` + `snapshot` | Discipline, group, product, parameter (codes and names), method, range, site type, sample quantity and unit, packaging, TAT |
| `scope_line` price columns | `booking_line` price columns | Unit price, prep charge, GST rate |
| Declared samples | `sample` rows | Item, batch, quantity, container, hazard class, retention preference. `item_name` and `batch_no` of the first are copied to `booking`. |

Once the booking status is no longer REQUESTED, line price columns can't be changed (C-11) and neither can the booking totals (C-43), except by a counter-offer: when the customer accepts a revised price, T-07 writes the agreed prices and totals. Sample descriptions are frozen at the same point. **Totals are never restated**: when a line is cancelled later (EC-02, BR-073), the line gets status CANCELLED and the money moves through a refund; `booking.total_paise` still shows what was sold. If an accepted counter-offer changed a sample quantity, T-07 writes it to `booking_line.required_sample_qty`; the snapshot keeps the original. Financial documents copy their own `line_snapshot` at issue, so they never depend on mutable rows.

## 4. What changes after a booking, and what doesn't

| Change | Effect on an existing booking |
|---|---|
| The lab changes the price of a test | None. The booking keeps its snapshot price (EC-56). |
| A method or parameter name is corrected in master data | None on the booking display (snapshot). The search index updates. |
| A scope line is deactivated (EC-02) | Snapshot unchanged. An event flags affected open bookings for line cancellation and refund. |
| Accreditation is suspended (EC-01) | Snapshot unchanged (it shows what was valid at booking). The event triggers the EC-01 workflow. |
| The lab changes receiving hours | Open timers aren't recalculated. New instructions are shown live (operational data, not a snapshot). |

## 5. Report versions
- v1..vn per report. Only one version can be DRAFT or IN_REVIEW at a time, and only one can be RELEASED.
- A reopened version stays RETURNED for the record. The resubmission is a new version; it is **not** an amendment. An amendment is a version created while an earlier one is RELEASED (`is_amendment`), and needs `amendment_reason`.
- The report number and ULR belong to the report, not to a version, so every version carries the same ones.
- The verification code and the stamped copy are produced at submission (ADR-014). The code resolves only once the version is RELEASED.
- On release, the new version is RELEASED and the previous RELEASED version becomes SUPERSEDED with `superseded_by_version_id`. Both stay verifiable.
- The original upload is never modified. Stamping creates a separate file object.
