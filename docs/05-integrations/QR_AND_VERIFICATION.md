# QR codes and public verification

**Status:** Approved at gates G1 and G2 (2026-11-25).

## 1. Report QR
- The only QR code is the one on a released report: the URL `https://<public-host>/v/<verificationCode>`, for example `https://…/v/7GQ2X9KD4M1TRV8B`. No names, batches or results (FS §8.1).
- It has no MAC, because the verification code is a random, unguessable server-side lookup key. The authenticity check is the server lookup plus the hash comparison.
- Samples travel with plain slips; nothing on them is signed or scanned.

## 2. Sample slips
- One slip per sample: the sample reference (`<bookingNo>-S<n>`), booking number, sample `n` of `N`, batch and lab site name. Nothing about the customer or the tests.
- `getBookingSlips` renders the PDF in the API on each request (`apps/api/src/modules/booking/slips-pdf.ts`, pdf-lib): an A4 sheet of 2 x 7 stickers or one 50 x 25 mm thermal slip per page. Printable by the owner, a `CUSTOMER_ADMIN` or a `LAB_USER` of the site while the booking is `HANDOVER_SET`, `SHIPPED` or `ON_HOLD`.
- Every print writes one `SLIPS_PRINTED` custody event (format and number of slips), in the transaction that read the samples.

## 3. Signing keys
- `qr_signing_key` holds one ACTIVE key per purpose, pointing at the environment's KMS HMAC key. Only the `REPORT` key is used: a report version records its `key_id` at submission (C-55). Nothing is signed with it.
- The `BOOKING` and `PACKAGE` purposes are still seeded and have no use.

## 4. Arrival at the lab
There is no scanner. The lab user types what they see at intake: the slip reference, the batch, the sample count, the checklist and at least one photo (`packages/core/src/custody/intake.ts`). A slip that names another booking is refused. An acceptance that does not match the booking (count, batch, checklist) is `INTAKE_MISMATCH`. A `clientRequestId` makes a repeated intake one intake.

## 5. Public verification page (`/v/<ULR or code>`)
SSR page, no login, rate-limited (30/min/IP), `noindex`.

| Shown | Not shown |
|---|---|
| Result: **Genuine – current**, **Genuine – superseded by vN** (with the date), **Not found**, **Revoked** | The PDF or any download |
| Report number, ULR, issue date, version | Customer identity, item, batch, results |
| Lab site name, city, NABL certificate number and accreditation status as of the issue date | Contact details |
| The signatory's name and designation (FR-RPT-08). **Data-minimisation review pending (OQ-15).** | |
| SHA-256 of the stamped file | |
| **"Compare a copy"**: the user selects a PDF, the browser computes SHA-256 **locally** (Web Crypto) and compares. **The file isn't uploaded.** | |

Lookups are not logged.

## 6. As built (public verification)

- **API.** `GET /v1/public/verify/{code}` (no sign-in, `Cache-Control: no-store`, `X-Robots-Tag: noindex`) runs `verifyReportCode` (`packages/core/src/reports/verify.ts`) in the system context, because a code may belong to any lab. The code is the ULR printed on the report or the verification code of a version; a ULR answers with the latest released version of its report. A RELEASED version is `GENUINE_CURRENT`, a SUPERSEDED one `GENUINE_SUPERSEDED` with the newer version and its release time; every other code, including one of a version in review, is `NOT_FOUND`. `REVOKED` is never given (revocation is not built). A value that is not 4 to 40 letters, digits, slashes or dashes is 422.
- **What is shown.** Report number, ULR, version, issue date, lab site name and city, the booked NABL certificate and its status on the issue date (OQ-278), the signatory's name and designation (OQ-15), and the stamped copy's SHA-256. Nothing about the customer, the item, the batch or the results.
- **Web.** `/v/<ULR or code>` (board B3) shows the result, the facts above and "Compare a copy": the browser hashes the chosen PDF with Web Crypto and compares it with the stamped hash; the file is not uploaded. `/v` takes a typed ULR or code (spaces, dashes and lower case are accepted).
- **Not built.** The 30-a-minute limit per IP waits for the shared limiter (OQ-88), as the public search does. It should count by the proxy's trusted address, not by a forwarded header.
