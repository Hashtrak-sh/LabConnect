# Roles and permissions

**Status:** Approved at gate G1 (2026-11-24). Permission codes here are implemented in `packages/shared/src/permissions.ts` and enforced by API guards.

## 1. Roles

| Code | Org type | Description |
|---|---|---|
| `CUSTOMER_ADMIN` | Customer | Manages the org profile, users, sites and settings. Can book and pay. |
| `CUSTOMER_REQUESTER` | Customer | Searches, creates and tracks bookings, views own bookings' reports |
| `CUSTOMER_FINANCE` | Customer | Pays, sees invoices, receipts, refunds and all org reports |
| `LAB_USER` | Lab | The authorised signatory of one lab site: decides on bookings, records intake, tests, uploads results, signs and releases reports, manages the lab's configuration |
| `PLATFORM_OPS` | Platform | Operations board, disputes, claims, KYC review, overrides as defined below |
| `PLATFORM_DATA_STEWARD` | Platform | Prepares master-data imports and change sets |
| `PLATFORM_FINANCE` | Platform | Reconciliation, refunds approval, payout release, financial documents |
| `PLATFORM_ADMIN` | Platform | Platform users, roles, global configuration, break-glass approval |

The handoff summary only names "Platform Operations". The split into four platform roles above is a proposal (ADR-012) for review at G1.

### Role rules
- **RR-1.** A user can hold several customer roles within one customer organisation.
- **RR-2.** A lab site has one lab user, who is its authorised signatory. There is no second approver (30 November specification).
- **RR-3.** Lab users are assigned to one or more lab sites of their organisation. They act only on bookings at those sites.
- **RR-4.** A user can be a member of several organisations (e.g. a consultant). One membership is active per session.
- **RR-5.** Platform roles can't be combined with customer or lab memberships on the same user account.
- **RR-6.** (Removed: master data is edited directly and every change is audited.)
- **RR-7.** `PLATFORM_OPS` can never accept an intake or release a report on the lab's behalf (EC-54).

## 2. Permission matrix

Legend: ✔ allowed · ○ own records only · ◐ condition applies (see note) · — not allowed.

| Capability | C-Admin | C-Req | C-Fin | L-User | P-Ops | P-Data | P-Fin | P-Admin |
|---|---|---|---|---|---|---|---|---|
| Search labs (also anonymous) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Create / edit booking (REQUESTED) | ✔ | ○ | — | — | ◐¹ | — | — | — |
| Cancel booking | ✔ | ○ | — | ◐² | ◐² | — | — | — |
| Respond to counter-offer | ✔ | ○ | — | — | — | — | — | — |
| Pay | ✔ | — | ✔ | — | — | — | — | — |
| View and print sample slips and drop instructions | ✔ | ○ | — | ✔ | ✔ | — | — | — |
| Record dispatch | ✔ | ○ | — | — | — | — | — | — |
| View lab inbox | — | — | — | ✔ | ◐⁸ | — | — | — |
| Accept / reject / counter | — | — | — | ✔ | ◐³ | — | — | — |
| Manage profile, prices, slots, hours | — | — | — | ✔ | ◐⁴ | — | — | — |
| Manage lab users | — | — | — | ✔ | ✔ | — | — | — |
| Record intake (accept, deviation, reject) | — | — | — | ✔ | — | — | — | — |
| Decide on an intake deviation (proceed/replace/cancel) | ✔ | ○ | — | — | — | — | — | — |
| Start testing, update ETA | — | — | — | ✔ | — | — | — | — |
| Upload results and report | — | — | — | ✔ | — | — | — | — |
| Review, sign and release / reopen report | — | — | — | ✔ | — | — | — | — |
| Download report | ✔ | ○ | ✔ | ✔ | ◐⁵ | — | — | — |
| Create / revoke share link | ✔ | ○ | ✔ | — | — | — | — | — |
| Raise dispute | ✔ | ○ | ✔ | ✔ | — | — | — | — |
| Decide dispute | — | — | — | — | ✔ | — | — | — |
| Payout hold / release | — | — | — | — | ◐⁶ | — | ✔ | — |
| Approve refund | — | — | — | — | ◐⁶ | — | ✔ | — |
| View invoices / receipts | ✔ | — | ✔ | ✔ | ✔ | — | ✔ | — |
| Manage org users and sites | ✔ | — | — | ✔ | ✔ | — | — | ✔ |
| Manage master data | — | — | — | — | — | ✔ | — | ✔ |
| Verify KYC and bank, approve claims | — | — | — | — | ✔ | — | ◐⁷ | — |
| Configure SLAs, policies, fees | — | — | — | — | — | — | — | ✔ |
| View audit log | — | — | — | — | ✔ | ✔ | ✔ | ✔ |

Notes:
1. On behalf of a customer, recorded with `on_behalf_of`. The customer must still pay.
2. The lab cancels after payment (EC-20, counts against the lab). Ops can cancel at any non-terminal state, with a reason. *The transition table covers Ops cancellation up to UNDER_TEST only; later states are open (OQ-24).*
3. Override in exceptional cases only, with a reason, and visible to the lab. *Not in the transition table yet (OQ-24); not built until decided.*
4. Review and approve map-pin changes. No direct price edits.
5. Metadata only by default. The file needs break-glass access: a `break_glass_grant` approved by a `PLATFORM_ADMIN` other than the requester, time-boxed, with each access logged.
6. Ops can place a hold. `PLATFORM_FINANCE` releases payouts and approves refunds above a configurable threshold.
7. Bank verification needs `PLATFORM_FINANCE`.
8. Ops see lab bookings in the admin console (`/admin/bookings`). The lab inbox (`getLabInbox`) lists the bookings of the caller's assigned lab sites and answers 403 to any role but `LAB_USER`, as the contract says (decided 2026-11-28, I3-LAB-01).

## 3. Enforcement layers
1. **API guards:** `@RequirePermission('booking.decide')`. Membership and role are resolved from the session, never from the request body.
2. **Domain service checks:** state and ownership are checked inside the transaction.
3. **Database:** an index that allows one lab role per membership, and RLS as defence in depth (see `02-architecture/TENANT_ISOLATION.md`).
4. **Tests:** a generated permission-matrix test suite asserts every cell of this table for every endpoint.
