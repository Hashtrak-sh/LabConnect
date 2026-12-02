# Runbook

**Status:** DRAFT. Expand before go-live (task H-06).

## 1. Contacts and escalation
| Role | Who | Contact |
|---|---|---|
| Technical owner | @Hashtrak-sh | _tbd_ |
| Developer | @akshit-anand | _tbd_ |
| Platform Ops lead | _tbd_ (operating authority) | _tbd_ |
| Finance | _tbd_ | _tbd_ |
| ICICI support | _tbd_ | _tbd_ |

## 2. Daily checks
Ops board (SLA breaches, holds, samples not arrived) · reconciliation exceptions · DLQs empty · stuck-booking alert list · new lab claims and KYC queue · geocode pin queue.

## 3. Common procedures
- **Payment debited, booking not PAID:** check `payment_order` status and the webhook events → run `reconcile --order <id>` → if captured, the system transitions the booking. If not, confirm the gateway auto-refund. Never set the status manually.
- **Lab can't log in or the lab user is unavailable:** verify membership. If the site has no other lab user, contact the lab to add one. Ops can't accept an intake or release a report on the lab's behalf (RR-7).
- **Sample not arrived (`NOT_ARRIVED` flag):** check the booking's latest `dispatch` (courier, AWB, expected arrival) and contact the customer and the lab. The flag is released when the lab records the intake.
- **Sample brought to the wrong lab:** that lab can't record an intake for the booking. Guide the customer to the booked site.
- **Report issued to the wrong booking (EC-40):** revoke share links → the lab creates an amendment → incident record → notify the affected parties.
- **DLQ replay:** inspect the message → fix the cause → `worker replay-dlq <queue> --dry-run` then run it for real. Consumers are idempotent.

## 4. Deployments
Follow `GIT_WORKFLOW.md` §3. Before approving a production deploy: UAT sign-off, migration review (expand-only?), backup snapshot confirmed, rollback plan noted in the release PR.

## 5. Rollback
App: redeploy the previous task definition (automatic on smoke failure). DB: forward-fix only. Restore from PITR only for data corruption, with an incident commander's decision.

## 6. QR key rotation
Not needed (ADR-025): samples travel with plain slips, and a report's QR holds its public verification address, so nothing is signed. `qr_signing_key` must hold one ACTIVE `REPORT` key, which a report version records at submission; the reference seed creates it.

## 7. Master data import (production)
Upload → preview → resolve errors → commit → verify search freshness → spot-check 10 labs. The import operations are in the contract and not built; how Ops edits a master list is still to be specified (ADR-025).

## 8. Disaster recovery
Declare the incident → decide on failover to ap-south-2 → deploy the stack with IaC → restore RDS from the latest cross-region snapshot or PITR → point DNS → verify → communicate. Target RTO 4 h.

## 9. Security incident and data breach
Contain (revoke sessions or keys, block via WAF) → preserve evidence (logs, audit) → assess personal-data impact → notify per the legal requirements (DPDP, CERT-In timelines, to be confirmed in legal review) → remediate → post-incident review.
