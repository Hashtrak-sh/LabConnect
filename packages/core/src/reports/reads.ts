import { type Prisma, uuidv7 } from '@labconnect/database';
import { BookingError } from '../booking/errors.js';
import type { Clock } from '../platform/clock.js';

/**
 * The report reads (I5-LAB-04): what the lab and the customer see of a booking's report, and the
 * file a download opens. Call them only after the booking module has shown that the actor may
 * read the booking (`getBookingDetail`): RLS limits these rows to the booking's two
 * organisations, not to a lab member's sites or a requester's own bookings.
 */

export interface ReportParameterResultView {
  bookingLineId: string;
  conformity: 'CONFORMS' | 'DOES_NOT_CONFORM' | 'NOT_STATED' | 'NOT_APPLICABLE';
}

export interface ReportVersionView {
  id: string;
  reportId: string;
  bookingId: string;
  versionNo: number;
  status: 'DRAFT' | 'IN_REVIEW' | 'RETURNED' | 'RELEASED' | 'SUPERSEDED';
  isAmendment: boolean;
  amendmentReason: string | null;
  issueDate: string | null;
  originalSha256: string | null;
  stampedSha256: string | null;
  verificationCode: string | null;
  boundPackage: {
    id: string;
    seqNo: number;
    total: number;
    labelVersion: number;
    isTopUp: boolean;
    status: 'ISSUED' | 'RECEIVED' | 'MISSING' | 'VOIDED';
  } | null;
  parameterResults: ReportParameterResultView[];
  makerUserId: string;
  submittedAt: Date | null;
  checkerUserId: string | null;
  decidedAt: Date | null;
  reviewComments: string | null;
  releasedAt: Date | null;
  supersededByVersionId: string | null;
  lockVersion: number;
}

export interface ReportView {
  bookingId: string;
  reportId: string | null;
  reportNo: string | null;
  ulrNo: string | null;
  status: 'IN_PROGRESS' | 'RELEASED' | 'AMENDMENT_IN_PROGRESS' | null;
  currentReleasedVersionId: string | null;
  /** Newest first. */
  versions: ReportVersionView[];
}

const VERSION_INCLUDE = {
  boundPackage: {
    select: {
      id: true,
      seqNo: true,
      totalPackages: true,
      labelVersion: true,
      isTopUp: true,
      status: true,
    },
  },
  reportParameterResults: {
    select: { bookingLineId: true, conformity: true },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.ReportVersionInclude;

type VersionRow = Prisma.ReportVersionGetPayload<{ include: typeof VERSION_INCLUDE }>;

const hex = (bytes: Uint8Array | null): string | null =>
  bytes === null ? null : Buffer.from(bytes).toString('hex');

function toVersionView(row: VersionRow): ReportVersionView {
  const pkg = row.boundPackage;
  return {
    id: row.id,
    reportId: row.reportId,
    bookingId: row.bookingId,
    versionNo: row.versionNo,
    status: row.status,
    isAmendment: row.isAmendment,
    amendmentReason: row.amendmentReason,
    issueDate: row.issueDate === null ? null : row.issueDate.toISOString().slice(0, 10),
    originalSha256: hex(row.originalSha256),
    stampedSha256: hex(row.stampedSha256),
    verificationCode: row.verificationCode,
    boundPackage:
      pkg === null
        ? null
        : {
            id: pkg.id,
            seqNo: pkg.seqNo,
            total: pkg.totalPackages,
            labelVersion: pkg.labelVersion,
            isTopUp: pkg.isTopUp,
            status: pkg.status,
          },
    parameterResults: row.reportParameterResults.map((result) => ({
      bookingLineId: result.bookingLineId,
      conformity: result.conformity,
    })),
    makerUserId: row.makerUserId,
    submittedAt: row.submittedAt,
    checkerUserId: row.checkerUserId,
    decidedAt: row.decidedAt,
    reviewComments: row.reviewComments,
    releasedAt: row.releasedAt,
    supersededByVersionId: row.supersededByVersionId,
    lockVersion: row.lockVersion,
  };
}

/**
 * The booking's report. `released: true` (the customer's view) keeps RELEASED and SUPERSEDED
 * versions only, and shows the numbers only once a version is released.
 */
export async function getBookingReport(
  tx: Prisma.TransactionClient,
  bookingId: string,
  options: { released: boolean },
): Promise<ReportView> {
  const report = await tx.report.findUnique({ where: { bookingId } });
  const rows =
    report === null
      ? []
      : await tx.reportVersion.findMany({
          where: {
            reportId: report.id,
            ...(options.released && { status: { in: ['RELEASED', 'SUPERSEDED'] } }),
          },
          include: VERSION_INCLUDE,
          orderBy: { versionNo: 'desc' },
        });
  const hidden = options.released && report?.currentReleasedVersionId == null;
  return {
    bookingId,
    reportId: report?.id ?? null,
    reportNo: hidden ? null : (report?.reportNo ?? null),
    ulrNo: hidden ? null : (report?.ulrNo ?? null),
    status: report?.status ?? null,
    currentReleasedVersionId: report?.currentReleasedVersionId ?? null,
    versions: rows.map(toVersionView),
  };
}

/** One version by id, or `null`. Same visibility rule as `getBookingReport`. */
export async function getReportVersion(
  tx: Prisma.TransactionClient,
  reportVersionId: string,
): Promise<ReportVersionView | null> {
  const row = await tx.reportVersion.findUnique({
    where: { id: reportVersionId },
    include: VERSION_INCLUDE,
  });
  return row === null ? null : toVersionView(row);
}

/** The booking and status of a version the caller's organisation can see (RLS), or `null`. */
export async function reportVersionBooking(
  tx: Prisma.TransactionClient,
  reportVersionId: string,
): Promise<{ bookingId: string; status: ReportVersionView['status'] } | null> {
  const row = await tx.reportVersion.findUnique({
    where: { id: reportVersionId },
    select: { bookingId: true, status: true },
  });
  return row;
}

/**
 * `createReportDownloadUrl`'s file: for the customer the stamped copy of a RELEASED or
 * SUPERSEDED version (any other version is `404`); for the lab the stamped copy once it exists,
 * otherwise the original. Every call writes `report_access_log` (`DOWNLOAD`, BR-066); nothing of
 * the report's content is logged. The caller presigns the file after the commit.
 */
export async function reportDownloadTarget(
  tx: Prisma.TransactionClient,
  deps: { clock: Clock },
  input: {
    reportVersionId: string;
    party: 'customer' | 'lab';
    accessorUserId: string;
    ipAddress?: string;
  },
): Promise<{ fileId: string; copy: 'STAMPED' | 'ORIGINAL' }> {
  const row = await tx.reportVersion.findUnique({
    where: { id: input.reportVersionId },
    select: {
      id: true,
      status: true,
      customerOrgId: true,
      labOrgId: true,
      stampedFileId: true,
      originalFileId: true,
    },
  });
  const released = row?.status === 'RELEASED' || row?.status === 'SUPERSEDED';
  if (row === null || (input.party === 'customer' && !released)) {
    throw new BookingError('NOT_FOUND', { detail: 'No such report version.' });
  }
  let target: { fileId: string; copy: 'STAMPED' | 'ORIGINAL' };
  if (row.stampedFileId !== null) target = { fileId: row.stampedFileId, copy: 'STAMPED' };
  else if (input.party === 'lab' && row.originalFileId !== null) {
    target = { fileId: row.originalFileId, copy: 'ORIGINAL' };
  } else throw new BookingError('NOT_FOUND', { detail: 'No such report version.' });

  const now = deps.clock.now();
  await tx.reportAccessLog.create({
    data: {
      id: uuidv7(now.getTime()),
      customerOrgId: row.customerOrgId,
      labOrgId: row.labOrgId,
      reportVersionId: row.id,
      accessorUserId: input.accessorUserId,
      accessType: 'DOWNLOAD',
      ipAddress: input.ipAddress ?? null,
      occurredAt: now,
      createdByUserId: input.accessorUserId,
    },
  });
  return target;
}
