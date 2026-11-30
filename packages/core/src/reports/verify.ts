import { type Prisma, uuidv7 } from '@labconnect/database';
import type { Clock } from '../platform/clock.js';

/**
 * Public report verification (`verifyReport`, the page `/v/<code>`, QR_AND_VERIFICATION.md §5,
 * FR-RPT-08). Only a RELEASED or SUPERSEDED version verifies as genuine; any other code, also one
 * of a version in review, is "Not found" (FILES_AND_REPORTS §3). The answer carries the report's
 * numbers, the lab site, the accreditation, the approving Checker and the stamped copy's hash,
 * never the customer, the item, the results or a file. Every lookup writes `verification_event`
 * with the visitor's hashed IP.
 *
 * It reads across organisations (any lab's report), so the caller runs it in the system context.
 * `REVOKED` is never given: revocation is not built.
 */

export type VerificationResultCode =
  'GENUINE_CURRENT' | 'GENUINE_SUPERSEDED' | 'NOT_FOUND' | 'REVOKED';

export interface VerifiedReportView {
  reportNo: string;
  ulrNo: string | null;
  versionNo: number;
  issueDate: string;
  stampedSha256: string;
  labSite: { name: string; city: string };
  accreditation: {
    certificateNo: string;
    status: 'VALID' | 'SUSPENDED' | 'WITHDRAWN' | 'EXPIRED';
  };
  approvedBy: { name: string; designation: string | null };
  supersededBy: { versionNo: number; releasedAt: Date } | null;
}

export interface VerificationView {
  result: VerificationResultCode;
  report: VerifiedReportView | null;
}

interface Row {
  version_no: number;
  status: 'RELEASED' | 'SUPERSEDED';
  issue_date: Date;
  stamped_sha256: Uint8Array;
  report_no: string;
  ulr_no: string | null;
  site_id: string;
  site_name: string;
  city: string | null;
  certificate_no: string | null;
  checker_name: string | null;
  checker_designation: string | null;
  next_version_no: number | null;
  next_released_at: Date | null;
}

export async function verifyReportCode(
  tx: Prisma.TransactionClient,
  deps: { clock: Clock },
  input: { verificationCode: string; ipHash: Uint8Array; userAgentFamily: string | null },
): Promise<VerificationView> {
  const rows = await tx.$queryRaw<Row[]>`
    SELECT v.version_no, v.status::text AS status, v.issue_date, v.stamped_sha256,
           r.report_no, r.ulr_no, s.id::text AS site_id, s.name AS site_name,
           s.address->>'city' AS city,
           -- The accreditation booked (the lab snapshot), else the one of the first line's scope.
           COALESCE(
             b.lab_snapshot->'accreditation'->>'certificateNo',
             (SELECT a.certificate_no
                FROM booking_line l
                JOIN scope_line sl ON sl.id = l.scope_line_id
                JOIN accreditation a ON a.id = sl.accreditation_id
               WHERE l.booking_id = b.id
               ORDER BY l.line_no LIMIT 1)
           ) AS certificate_no,
           u.full_name AS checker_name, u.designation AS checker_designation,
           n.version_no AS next_version_no, n.released_at AS next_released_at
      FROM report_version v
      JOIN report r ON r.id = v.report_id
      JOIN lab_site s ON s.id = r.lab_site_id
      JOIN booking b ON b.id = v.booking_id
      LEFT JOIN app_user u ON u.id = v.checker_user_id
      LEFT JOIN report_version n ON n.id = v.superseded_by_version_id
     WHERE v.verification_code = ${input.verificationCode}
       AND v.status IN ('RELEASED', 'SUPERSEDED')`;
  const row = rows[0];
  let view: VerificationView;
  if (row === undefined || row.certificate_no === null || row.checker_name === null) {
    view = { result: 'NOT_FOUND', report: null };
  } else {
    const issueDate = row.issue_date.toISOString().slice(0, 10);
    view = {
      result: row.status === 'RELEASED' ? 'GENUINE_CURRENT' : 'GENUINE_SUPERSEDED',
      report: {
        reportNo: row.report_no,
        ulrNo: row.ulr_no,
        versionNo: row.version_no,
        issueDate,
        stampedSha256: Buffer.from(row.stamped_sha256).toString('hex'),
        labSite: { name: row.site_name, city: row.city ?? '' },
        accreditation: {
          certificateNo: row.certificate_no,
          status: await accreditationStatusOn(tx, row.site_id, row.certificate_no, issueDate),
        },
        approvedBy: { name: row.checker_name, designation: row.checker_designation },
        supersededBy:
          row.status === 'SUPERSEDED' &&
          row.next_version_no !== null &&
          row.next_released_at !== null
            ? { versionNo: row.next_version_no, releasedAt: row.next_released_at }
            : null,
      },
    };
  }
  const now = deps.clock.now();
  await tx.verificationEvent.create({
    data: {
      id: uuidv7(now.getTime()),
      verificationCode: input.verificationCode,
      result: view.result,
      ipHash: Buffer.from(input.ipHash),
      userAgentFamily: input.userAgentFamily,
      occurredAt: now,
    },
  });
  return view;
}

/**
 * The accreditation's status on the issue date. The status history is not kept per day (OQ-278):
 * a date outside the validity is EXPIRED, otherwise the current status is given.
 */
async function accreditationStatusOn(
  tx: Prisma.TransactionClient,
  labSiteId: string,
  certificateNo: string,
  issueDate: string,
): Promise<VerifiedReportView['accreditation']['status']> {
  const rows = await tx.$queryRaw<
    { status: VerifiedReportView['accreditation']['status']; valid_from: Date; valid_to: Date }[]
  >`
    SELECT status::text AS status, valid_from, valid_to FROM accreditation
     WHERE lab_site_id = ${labSiteId}::uuid AND certificate_no = ${certificateNo}
     ORDER BY valid_to DESC LIMIT 1`;
  const row = rows[0];
  if (row === undefined) return 'EXPIRED';
  const from = row.valid_from.toISOString().slice(0, 10);
  const to = row.valid_to.toISOString().slice(0, 10);
  if (issueDate < from || issueDate > to) return 'EXPIRED';
  return row.status;
}

/** A browser family for `verification_event.user_agent_family` (at most 40 characters, no version). */
export function userAgentFamily(userAgent: string | undefined): string | null {
  if (userAgent === undefined || userAgent === '') return null;
  const families: [RegExp, string][] = [
    [/Edg\//, 'Edge'],
    [/OPR\/|Opera/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Chrome\//, 'Chrome'],
    [/Firefox\//, 'Firefox'],
    [/Safari\//, 'Safari'],
    [/curl\//i, 'curl'],
  ];
  for (const [pattern, name] of families) if (pattern.test(userAgent)) return name;
  return 'Other';
}
