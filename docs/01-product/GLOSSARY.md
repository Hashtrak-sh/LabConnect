# Glossary

| Term | Meaning |
|---|---|
| **Accreditation** | Formal recognition by NABL that a lab site is competent for specific tests. Stored per lab site with a certificate number, standard, validity and status. |
| **Accreditation status** | `VALID`, `SUSPENDED`, `WITHDRAWN`, `EXPIRED`. Only `VALID` sites can be booked. |
| **ADR** | Architecture Decision Record, kept in `08-project/DECISION_LOG.md`. |
| **Arrival watch** | The timer that flags a booking `NOT_ARRIVED` when the sample isn't at the lab by the drop deadline, or the expected arrival, plus the grace. |
| **Booking** | One customer request for testing at one lab site for one item. It's the central aggregate and has a single state machine. |
| **Booking line** | One parameter (scope line) on a booking, with a frozen price. Only an accepted counter-offer changes it. |
| **Booking number** | Human-readable reference, e.g. `LC-2611-0004821`. |
| **Break-glass** | Logged, time-limited emergency access by platform staff to restricted data (e.g. a report file in a dispute). |
| **Counter-offer** | The lab's proposal of a different slot, a revised price of a line and/or extra sample quantity. Never a different method. |
| **Custody event** | Append-only record of something that happened to a booking's samples (slips printed, dispatched, intake recorded, consent given, report bound). |
| **Customer organisation** | The tenant for customers. An individual has a single-member organisation with segment `INDIVIDUAL`. |
| **Deviation** | A difference from the booking found at intake that the customer must accept (proceed), answer with a replacement, or cancel. |
| **Discipline** | Top level of the NABL scope hierarchy (e.g. Mechanical, Chemical, Electrical). |
| **Dispatch** | The customer's record of how the sample travels: own courier or in person, with the confirmed sample count and batch. |
| **Drop deadline** | The latest time the customer should bring the sample to the lab. |
| **DLT** | TRAI's Distributed Ledger Technology registration, needed for commercial SMS in India. |
| **DPDP Act** | Digital Personal Data Protection Act, 2023. |
| **GIGW** | Guidelines for Indian Government Websites. |
| **GSTIN** | GST Identification Number. |
| **Handover** | The customer brings the sample to the lab or sends it by their own courier, from the `HANDOVER_SET` state. |
| **ICICI** | ICICI Bank, the intended payment gateway provider. |
| **Intake** | The lab user's one record of what arrived: count, batch, checklist and photos, with the outcome accept, ask the customer or reject. |
| **Lab organisation** | The legal laboratory entity (tenant). It owns one or more lab sites. |
| **Lab sample ID** | The lab's internal identifier for a received sample, assigned when the intake is accepted. |
| **Lab site** | One accredited physical location of a lab organisation, with its own certificate, scope, prices, slots and users. This is the thing that gets booked. |
| **Lab user** | The `LAB_USER` of a lab site, its authorised signatory: decides on bookings, records intake, tests, signs and releases reports, manages the lab's configuration. |
| **Ledger** | The double-entry record of all money movements and obligations. |
| **Listed / Bookable** | A Listed site is visible but can't be booked (unclaimed, not onboarded, calibration, or invalid). A Bookable site meets BR-001. |
| **Master data** | Reference data such as taxonomies, standards, accreditation and scope. |
| **NABL** | National Accreditation Board for Testing and Calibration Laboratories, a constituent board of QCI. |
| **ON_HOLD** | Booking state after the lab user found a deviation at intake. The customer decides what happens next. |
| **Outbox** | A table where domain events are written in the same transaction as the state change, then relayed to SQS. |
| **Payout** | Transfer of the lab's due amount after the dispute window. |
| **QCI** | Quality Council of India. |
| **Report version** | One uploaded report file and its review lifecycle. Amendments create new versions. |
| **Review checklist** | The items the signatory confirms before a report is released. |
| **RLS** | PostgreSQL Row-Level Security. |
| **Sample** | One physical sample of a booking, with its batch and a plain slip (`<booking number>-S<n>`). |
| **Scope line** | One accredited test capability: discipline → group → product → parameter → method → range at a site. |
| **Slot** | A time window at a lab site with a capacity for sample drops. |
| **Snapshot** | Copy of master-data and price values frozen onto a booking at submission. |
| **Stamped report** | A copy of the report PDF with the verification QR added. The original is kept unchanged. |
| **TAT** | Turnaround time. |
| **Tenant** | An organisation whose data is isolated from other organisations. |
| **UAT** | User acceptance testing environment, deployed from `main`. |
| **ULR** | Unique Lab Report number required by NABL on accredited reports. |
| **Verification code** | Public, non-guessable code in the report QR URL. The report's ULR verifies it too. |
