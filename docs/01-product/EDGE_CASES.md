# Edge cases and exception handling

**Status:** DRAFT, updated for ADR-024 and ADR-025. Refunds, disputes and payouts are not built yet: the rows that mention them state the target. These are the edge cases from the feature specification (§9 and amendment A.8), with their MVP disposition. Each one needs at least one automated test, and the RTM links them.

| ID | Scenario | MVP behaviour | Disposition |
|---|---|---|---|
| EC-01 | Accreditation suspended, withdrawn or expired with open bookings | Removed from search. REQUESTED → auto-cancelled. PAID, HANDOVER_SET or SHIPPED → frozen, and the customer is offered a full refund (transfer is a manual Ops rebook). UNDER_TEST continues only if the lab user confirms the scope was valid on the date of receipt. Ops is alerted. | MVP |
| EC-02 | Parameter removed from scope after booking | As EC-01, applied per line. The line is cancelled with a partial refund. | MVP |
| EC-03 | Duplicate lab in dataset | De-duplicate by certificate number in the import preview. Ops review queue. | MVP |
| EC-04 | Wrong geocode | The lab user proposes a pin move and Ops approves it. Only approved pins are used. | MVP |
| EC-05 | No nearby lab offers the test | Widen-radius suggestion, show labs further away, capture a lead | MVP |
| EC-06 | Only an unclaimed lab matches | "Listed, not yet on LabConnect". The request is captured, and the customer is notified when the lab becomes bookable. | MVP |
| EC-07 | Two customers race for the last slot | Row lock and capacity check. The loser gets `409 SLOT_UNAVAILABLE` and the next slots. | MVP |
| EC-08 | Lab misses the decision SLA | Reminders, then EXPIRED. Top 3 alternatives offered, with one-tap rebook (request details copied). Responsiveness score updated. | MVP |
| EC-09 | Lab rejects | Mandatory reason code. Customer sees the reason and alternatives. | MVP |
| EC-10 | Lab counters | 24 h for the customer to respond. Silence means expired. | MVP* (slot, price of a test and quantity; never a method) |
| EC-11 | Customer edits after submission | Allowed in REQUESTED only (samples replaced, lines re-priced, SLA restarts). After acceptance, cancel and rebook. | MVP |
| EC-12 | Parameters need different quantities | The required quantity is shown per parameter, and each sample states its own quantity. The lab can counter with extra quantity. | MVP |
| EC-13 | Holiday or outside hours | Those slots are never generated. A lab ad hoc closure cancels affected slots and notifies the holders. | MVP |
| EC-14 | Abandoned bookings | Limit on open REQUESTED bookings per org. A no-pay counter feeds a trust flag (no prepayment fee in the MVP). | MVP* |
| EC-15 | Debited but no webhook | Payment order PENDING. Poll every 5 min for 2 h. Mark PAID or rely on the gateway's auto-refund. Customer informed. | MVP (depends on ICICI status API) |
| EC-16 | Duplicate payment | Idempotency per booking attempt. The second capture is auto-refunded. | MVP |
| EC-17 | Payment window expires | EXPIRED_UNPAID, slot released, lab notified | MVP |
| EC-18 | Cancel after payment, before handover | Refund minus the cancellation fee | MVP |
| EC-19 | Cancel after receipt | Refund lines not started | MVP |
| EC-20 | Lab cancels after payment | Full refund, lab penalty (scoring), Ops assists | MVP |
| EC-21 | Extra work found | Supplementary payment is deferred. Cancel the untested lines and rebook. | DEFERRED |
| EC-22 | Bank transfer against PO | Excluded | EXCLUDED |
| EC-23 | Sample not at the lab by the deadline | The arrival watch fires the grace (48 h) after the drop deadline, or after the expected arrival of a dispatch. The booking is flagged `NOT_ARRIVED` and the customer, the lab and Ops are told. The state doesn't change and nothing is closed automatically. | MVP (ADR-025) |
| EC-24 | Arrives outside hours | Hours shown everywhere. No platform action. | MVP |
| EC-25 | Fewer samples than booked | The lab records the actual count. It can't accept the intake: it asks the customer (ON_HOLD, 24 h) or rejects. | MVP |
| EC-26 | Slip missing or unreadable | The checklist item "label legible" fails, so the intake can't be accepted: the lab asks the customer or rejects. QR labels, short codes and reprints: Removed (ADR-025). | MVP |
| EC-27 | Wrong lab | Scanning: Removed (ADR-025). A lab records an intake only for a booking of its own site, and a slip that names another booking is refused. | MVP |
| EC-28 | Lab closed during hours | Customer reports in the booking. Ops contacts the lab. Rebook or cancel with a full refund. | MVP |
| EC-29 | Damaged or unsuitable sample | The lab user records it with a photo and asks the customer (ON_HOLD) or rejects the sample. | MVP |
| EC-30 | Perishable arrives late or warm | The lab publishes a max sampling-to-receipt time per category. The lab user records the temperature and may ask the customer. | MVP |
| EC-33 | Batch mismatch | The intake can't be accepted. The lab records the observed batch and asks the customer. "Proceed" makes it ACCEPTED_WITH_DEVIATION and sets the deviation flag on the booking. | MVP |
| EC-34 | Insufficient quantity | Deviation at intake: the customer proceeds, or sends a replacement (dispatched again). | MVP |
| EC-35 | Sample unfit | The lab user rejects it at intake with a reason and a photo: INTAKE_REJECTED, slot released. The refund minus the handling fee is not built yet. | MVP |
| EC-36 | Equipment breakdown | The lab user updates the ETA with a reason. The customer can cancel untested lines. **No subcontracting.** | MVP* |
| EC-37 | Report overdue | Auto-flag, new date. A delay of more than 3 days lets the customer raise a delay dispute. | MVP |
| EC-38 | Result fails specification | Published normally. The platform never edits results. Re-test is a new booking. | MVP |
| EC-39 | Retained sample | `retain_until` is shown. Collection is arranged directly with the lab. | MVP |
| EC-40 | Report uploaded to the wrong booking | Prevented by binding checks: a received sample of the booking, with its booking number and batch confirmed. If released anyway: amendment, access revoked, incident logged. | MVP |
| EC-41 | Correction after release | Amendment, new version, new verification code. The old code shows "Superseded by vN"; the ULR answers with the latest version. | MVP |
| EC-42 | Corrupt, encrypted or non-PDF upload | Rejected with a clear error. Malware scan. | MVP |
| EC-43 | Customer disputes the result | Dispute. Lab responds within 2 business days. Technical matters go to the lab's complaint process. | MVP |
| EC-44 | Forged report circulated | Verification shows not-found or a hash mismatch | MVP |
| EC-45 | Customer account closed | Reports retained. The org admin can request them. | MVP |
| EC-46 | Requester leaves | The admin reassigns open bookings. Access is revoked immediately. | MVP |
| EC-47 | The lab user leaves | Removed. Pending items wait for another lab user of the site. With no active lab user, the site becomes non-bookable. | MVP |
| EC-48 | Credential stuffing or hijack | OTP rate limits, attempt limits, session anomaly alerts. MFA: Removed (ADR-024). | MVP |
| EC-49 | Partner outage | Circuit breaker, queued retries, status banner | MVP |
| EC-50 | Offline scanner or clock drift | There is no scanner. | Removed (ADR-025) |
| EC-51 | Both lab roles on one user | There is one lab role, `LAB_USER`. The DB index and the API allow it once per membership. | Removed (ADR-025) |
| EC-52 | Report reopened | Back to UNDER_TEST with comments. Versions are kept. | MVP |
| EC-53 | Report review waits too long | Reminders at 50% and 90%. Ops alerted on breach. | MVP |
| EC-54 | Only Checker is the Maker, or is on leave | Self-approval is no longer blocked. If the lab user is away, the item waits; Ops can't accept an intake or release a report on the lab's behalf (RR-7). | Removed (ADR-025) |
| EC-55 | ON_HOLD with no customer response (new) | Reminder at 50%. Escalate to Ops at expiry. Ops contacts the customer and may cancel. | MVP (OQ-07) |
| EC-56 | Price of a test changes while a booking is REQUESTED (new) | The booking keeps its snapshot price. The lab's acceptance confirms it. The lab changes the price of a booking only through a counter-offer. | MVP |
| EC-57 | Webhook arrives for an expired or cancelled booking (new) | Record the payment, then auto-refund. Finance exception raised. | MVP |
| EC-58 | Master-data change retires a scope line used by open bookings (new) | Change sets: Removed (ADR-025); how Ops edits master data is still to be specified. The booking keeps its snapshot, and EC-02 handling applies. | MVP |

(EC-31 and EC-32 aren't used in the source specification.)
