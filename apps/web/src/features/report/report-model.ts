import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

// Reports (I5-LAB-05, boards F6, M5, M6, D3, M7, M9, C7). The API decides every rule; this decides
// what to offer and which refusal message fits.

/** Who uploads, drafts and submits a report (`report.submit`): the lab's Maker. */
export const REPORT_MAKER_ROLES: readonly RoleCode[] = ['LAB_MAKER'];
/** Who returns or publishes a report (`report.publish`): the lab's Checker, never the Maker. */
export const REPORT_CHECKER_ROLES: readonly RoleCode[] = ['LAB_CHECKER'];
/** Who downloads a report (`report.download`); the API narrows a requester to own bookings. */
export const REPORT_DOWNLOAD_ROLES: readonly RoleCode[] = [
  'LAB_MAKER',
  'LAB_CHECKER',
  'CUSTOMER_ADMIN',
  'CUSTOMER_FINANCE',
  'CUSTOMER_REQUESTER',
];

/** The report original's rule (FILES_AND_REPORTS §1): a PDF of at most 20 MB. */
export const REPORT_MAX_BYTES = 20 * 1024 * 1024;

export function checkReportFile(file: { type: string; size: number }): 'ok' | 'type' | 'size' {
  if (file.type !== 'application/pdf') return 'type';
  if (file.size < 1 || file.size > REPORT_MAX_BYTES) return 'size';
  return 'ok';
}

export type VersionStatus = 'DRAFT' | 'IN_REVIEW' | 'RETURNED' | 'RELEASED' | 'SUPERSEDED';

/**
 * Where a version is, as the lab reads it. A version in review without its stamped copy is
 * "preparing" (FILES_AND_REPORTS §3): the Checker can read it, but publish waits.
 */
export type VersionStage =
  'draft' | 'preparing' | 'in-review' | 'returned' | 'released' | 'superseded';

export function versionStage(version: {
  status: VersionStatus;
  stampedSha256: string | null;
}): VersionStage {
  switch (version.status) {
    case 'DRAFT':
      return 'draft';
    case 'IN_REVIEW':
      return version.stampedSha256 === null ? 'preparing' : 'in-review';
    case 'RETURNED':
      return 'returned';
    case 'RELEASED':
      return 'released';
    case 'SUPERSEDED':
      return 'superseded';
  }
}

/** The version a new draft would follow: while one is DRAFT or IN_REVIEW, no other is made. */
export function hasOpenVersion(versions: readonly { status: VersionStatus }[]): boolean {
  return versions.some((version) => version.status === 'DRAFT' || version.status === 'IN_REVIEW');
}

/** A new draft is made while the sample is under test and no version is open. */
export function canDraft(
  bookingStatus: string,
  versions: readonly { status: VersionStatus }[],
): boolean {
  return bookingStatus === 'UNDER_TEST' && !hasOpenVersion(versions);
}

/** The latest returned version's comments, which the Maker fixes in the next draft (F6). */
export function lastReturn(
  versions: readonly { status: VersionStatus; reviewComments: string | null; versionNo: number }[],
): { versionNo: number; comments: string } | null {
  const returned = versions
    .filter((version) => version.status === 'RETURNED' && version.reviewComments !== null)
    .sort((a, b) => b.versionNo - a.versionNo)[0];
  return returned === undefined
    ? null
    : { versionNo: returned.versionNo, comments: returned.reviewComments ?? '' };
}

/** "7GQ2X9KD4M1TRV8B" as the boards print it: "7GQ2 X9KD 4M1T RV8B". */
export function groupCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1 ');
}

export type ReportNotice =
  | 'changed'
  | 'state'
  | 'invalid'
  | 'file-pending'
  | 'ulr-taken'
  | 'parameter'
  | 'qr-invalid'
  | 'package-voided'
  | 'self'
  | 'step-up'
  | 'mfa-invalid'
  | 'mfa-locked'
  | 'mfa-enrol'
  | 'forbidden'
  | 'not-found'
  | 'busy'
  | 'signed-out'
  | 'failed';

export function reportNotice(problem: Problem): ReportNotice {
  switch (problem.code) {
    case 'CONCURRENT_MODIFICATION':
      return 'changed';
    case 'INVALID_STATE_TRANSITION':
      return 'state';
    case 'VALIDATION_FAILED':
      return 'invalid';
    case 'FILE_NOT_CLEAN':
      return 'file-pending';
    case 'ULR_NOT_UNIQUE':
      return 'ulr-taken';
    case 'REPORT_PARAMETER_NOT_BOOKED':
      return 'parameter';
    case 'QR_INVALID_SIGNATURE':
      return 'qr-invalid';
    case 'PACKAGE_VOIDED':
      return 'package-voided';
    case 'SELF_APPROVAL_FORBIDDEN':
      return 'self';
    case 'STEP_UP_REQUIRED':
      return 'step-up';
    case 'FORBIDDEN':
      return 'forbidden';
    case 'NOT_FOUND':
      return 'not-found';
    case 'REQUEST_IN_PROGRESS':
      return 'busy';
    case 'UNAUTHENTICATED':
      return 'signed-out';
    default:
      return 'failed';
  }
}

/** The custody events of the timeline, in the words of board C7. */
export const CUSTODY_EVENT_KEYS = {
  QR_ISSUED: 'report.eventQrIssued',
  LABELS_PRINTED: 'report.eventLabelsPrinted',
  LABEL_REPRINTED: 'report.eventLabelReprinted',
  LABEL_VOIDED: 'report.eventLabelVoided',
  SCAN_ACCEPTED: 'report.eventScanAccepted',
  SCAN_REJECTED: 'report.eventScanRejected',
  MANUAL_LOOKUP: 'report.eventManualLookup',
  RECEIPT_SUBMITTED: 'report.eventReceiptSubmitted',
  RECEIPT_APPROVED: 'report.eventReceiptApproved',
  RECEIPT_ON_HOLD: 'report.eventReceiptOnHold',
  SAMPLE_REJECTED: 'report.eventSampleRejected',
  REPORT_BOUND: 'report.eventReportBound',
} as const;

/**
 * Whether a download request came from this site (or was typed or bookmarked), not from another
 * site's page: the download is logged, so another site must not be able to make a signed-in
 * browser write log rows by sending it to the link. `Sec-Fetch-Site` first; without it, the
 * `Origin` or `Referer` must be this site's origin.
 */
export function isSameSiteRequest(
  headers: { get(name: string): string | null },
  ownOrigin: string,
): boolean {
  const site = headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin' || site === 'none';
  const origin = headers.get('origin');
  if (origin !== null) return origin === ownOrigin;
  const referer = headers.get('referer');
  if (referer === null) return true;
  try {
    return new URL(referer).origin === ownOrigin;
  } catch {
    return false;
  }
}
