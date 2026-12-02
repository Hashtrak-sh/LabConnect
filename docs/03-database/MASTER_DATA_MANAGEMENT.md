# Master data management

**Status:** Approved at gate G1 (2026-11-24). Covers FR-MDM-01..10 and FR-DAT-01..09.

## 1. Goals
- Scope hierarchies and attributes can change **without code changes** to transactional tables.
- Every change is audited and attributable.
- Imports from multiple sources and formats are previewed before anything is committed.
- There's a path to automated NABL ingestion that uses the same import pipeline.

## 2. Configurable model
```
md_taxonomy (SCOPE, METHOD, UNIT, SAMPLE_CONDITION, REJECTION_REASON, CANCELLATION_REASON,
             DISPUTE_TYPE, REFUND_REASON, KYC_DOCUMENT_TYPE, HOLD_REASON, ...)
  └─ md_node_type (levels, e.g. SCOPE: DISCIPLINE(1) → GROUP(2) → PRODUCT(3) → PARAMETER(4))
  └─ md_node (values; parent_id; code; aliases; attributes JSONB; ltree path)
```
- A new **level** (e.g. "Sub-group") is added by inserting an `md_node_type`. Transactional tables reference nodes by ID and don't care about depth. `scope_line` keeps explicit columns for the four levels used in search. A level added between them is reachable through `path` and doesn't need a schema change.
- Extension **attributes** of a value are plain JSON on `md_node.attributes` (e.g. `standard_code` of a METHOD). There are no attribute definitions.
- The accreditation framework is NABL only: the body and the standard of each lab category are constants in `packages/core/src/labs/accreditation-scheme.ts`.
- **Controlled:** taxonomies marked `is_system` (SCOPE, METHOD, UNIT, and the reason-code taxonomies the code relies on) can't be deleted, and their codes are referenced by seed data.

## 3. Editing
- `PLATFORM_DATA_STEWARD` and `PLATFORM_ADMIN` hold `masterdata.manage`. Master records are edited directly, with no second approver and no version history; every change is audited (RR-6).
- How Ops edits a master list is still to be specified (ADR-025). The API reads taxonomies, levels and public values; the only documented write path is the import below.
- A lab sets its own prices directly on `scope_line` (contract: `PUT /lab/sites/{siteId}/scope-lines/{id}/price`, CD-06).

## 4. Import pipeline

1. **Upload:** the file is stored as `IMPORT_SOURCE` and malware-scanned.
2. **Parse** into `import_row.raw`.
3. **Map** into `import_row.mapped`. There are no stored mapping templates; how the columns of a source are mapped is still to be specified.
4. **Validate:** required fields, formats (certificate no., pincode, dates), and taxonomy resolution (code or alias, otherwise "unknown value" with suggested nearest matches using trigram).
5. **Match:**
   - Labs: by certificate number (primary), then name + pincode (secondary, warning only).
   - Accreditation: `certificate_no`.
   - Scope lines: `natural_key_hash` within the site.
   - Duplicates within the file: same natural key, which shows `DUPLICATE_IN_FILE`.
   - Inconsistencies: valid_to < valid_from, scope under an expired accreditation, an ISO 15189 standard (rejected per CD-03), a calibration scope on a testing certificate.
6. **Geocode** new or changed addresses (worker, rate-limited). Low confidence is flagged `LOW_CONFIDENCE` for the Ops pin queue.
7. **Preview:** counts by action, a downloadable error report (CSV), and row-level drill-down. How unknown taxonomy values are resolved is still to be specified.
8. **Commit:** creates or updates one master record per row and is audited.

The pipeline is in the API contract; it is not built.

## 5. Sources and formats
- MVP: CSV and XLSX. NABL data exports supplied by the operating authority (permission to use: OQ-03).
- Later: an automated NABL fetcher writes the same `import_job`.

## 6. Admin UI requirements (for the design phase)
Taxonomy browser, import wizard (upload → preview → commit), and the geocode pin-review queue. An editor waits for section 3.

## 7. Search synchronisation
On `masterdata.published`, the worker re-indexes the affected sites and scope lines (see `05-integrations/SEARCH.md`); nothing emits that event yet. A full nightly rebuild acts as a backstop.
