import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  AuditService,
  type BookingEngine,
  BookingError,
  type Clock,
  createReportVersion,
  type CurrentActor,
  FileService,
  getBookingDetail,
  getBookingReport,
  getReportVersion,
  isFilesError,
  type QrMacSigner,
  reportDownloadTarget,
  type ReportVersionCreateInput,
  type ReportVersionView,
  reportVersionBooking,
  type ReportView,
  type RequestMeta,
  TenantScope,
} from '@labconnect/core';
import type { Prisma } from '@labconnect/database';
import { DomainError } from '../../common/domain-error.js';
import { BOOKING_ENGINE, QR_SIGNER } from '../booking/booking-engine.token.js';
import { CLOCK } from '../platform/platform.providers.js';

type Schemas = components['schemas'];
export type ReportVersionBody = Schemas['ReportVersion'];
export type ReportViewBody = Schemas['ReportView'];
export type FileUploadUrlBody = Schemas['FileUploadUrl'];
export type ReportDownloadUrlBody = Schemas['ReportDownloadUrl'];

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function toReportVersionBody(view: ReportVersionView): ReportVersionBody {
  return {
    ...view,
    submittedAt: iso(view.submittedAt),
    decidedAt: iso(view.decidedAt),
    releasedAt: iso(view.releasedAt),
  };
}

/** The customer's view: released and superseded versions, without the lab's internal fields. */
function toCustomerReportBody(view: ReportView): ReportViewBody {
  return {
    party: 'CUSTOMER',
    bookingId: view.bookingId,
    reportNo: view.reportNo,
    ulrNo: view.ulrNo,
    currentReleasedVersionId: view.currentReleasedVersionId,
    versions: view.versions.flatMap((version) => {
      if (
        (version.status !== 'RELEASED' && version.status !== 'SUPERSEDED') ||
        version.issueDate === null ||
        version.releasedAt === null ||
        version.stampedSha256 === null ||
        version.verificationCode === null
      ) {
        return [];
      }
      return [
        {
          id: version.id,
          versionNo: version.versionNo,
          status: version.status,
          isAmendment: version.isAmendment,
          issueDate: version.issueDate,
          releasedAt: version.releasedAt.toISOString(),
          supersededByVersionId: version.supersededByVersionId,
          stampedSha256: version.stampedSha256,
          verificationCode: version.verificationCode,
          parameterResults: version.parameterResults,
          // Share links are not built yet (TASK_TRACKER, "Still to do after the journey").
          shareLinks: [],
        },
      ];
    }),
  };
}

function requestContextOf(meta: RequestMeta) {
  return {
    ...(meta.requestId !== undefined && { requestId: meta.requestId }),
    ...(meta.ipAddress !== undefined && { ip: meta.ipAddress }),
    ...(meta.userAgent !== undefined && { userAgent: meta.userAgent }),
  };
}

/**
 * Reports (I5-LAB-04, API_CONTRACTS.md §8): the report upload, the Maker's draft, submission
 * (T-19), the Checker's return (T-20) and publication (T-21), the report view and downloads.
 * Every query runs as the actor's organisation (`TenantScope.run`); a booking or version outside
 * the actor's organisation or sites is 404. Booking states change only through the booking
 * engine, whose registered report rules write the versions.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly scope: TenantScope,
    private readonly files: FileService,
    private readonly audit: AuditService,
    @Inject(BOOKING_ENGINE) private readonly engine: BookingEngine,
    @Inject(QR_SIGNER) private readonly signer: QrMacSigner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Uploads, drafts and submission are the Maker's (`report.submit`). */
  assertMaker(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_MAKER')) {
      throw new DomainError('FORBIDDEN', { detail: "Only a Maker of the lab's site does this." });
    }
  }

  /** Return and publication are the Checker's (`report.publish`). */
  assertChecker(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_CHECKER')) {
      throw new DomainError('FORBIDDEN', {
        detail: "Only a Checker of the lab's site reviews a report.",
      });
    }
  }

  /** `createReportUploadUrl`: a pending `REPORT_ORIGINAL` owned by the lab, while UNDER_TEST. */
  async uploadUrl(
    actor: CurrentActor,
    bookingId: string,
    input: { contentType: string; sizeBytes: number; fileName?: string },
  ): Promise<FileUploadUrlBody> {
    this.assertMaker(actor);
    let ticket;
    try {
      ticket = await this.scope.run(actor, async (tx) => {
        const detail = await getBookingDetail(tx, actor, bookingId);
        if (detail.common.status !== 'UNDER_TEST') {
          throw new BookingError('INVALID_STATE_TRANSITION', {
            detail: 'A report is uploaded while the sample is under test.',
            meta: { currentState: detail.common.status },
          });
        }
        return this.files.requestUpload(tx, {
          purpose: 'REPORT_ORIGINAL',
          ownerOrgId: detail.refs.labOrgId,
          customerOrgId: detail.refs.customerOrgId,
          labOrgId: detail.refs.labOrgId,
          declaredContentType: input.contentType,
          declaredSizeBytes: input.sizeBytes,
          fileName: input.fileName,
          uploadedByUserId: actor.userId,
        });
      });
    } catch (error) {
      if (isFilesError(error) && error.code === 'VALIDATION_FAILED') {
        const size = error.reason === 'SIZE_LIMIT_EXCEEDED';
        throw new DomainError('VALIDATION_FAILED', {
          detail: error.detail ?? 'The file is not allowed for a report.',
          errors: [
            {
              path: size ? 'sizeBytes' : 'contentType',
              code: size ? 'SIZE_LIMIT_EXCEEDED' : 'CONTENT_TYPE_NOT_ALLOWED',
              message: size ? 'A report is at most 20 MB.' : 'A report is a PDF.',
            },
          ],
        });
      }
      throw error;
    }
    const url = await this.files.presignUpload(ticket);
    return {
      fileId: url.fileId,
      uploadUrl: url.uploadUrl,
      method: url.method,
      headers: url.headers,
      expiresAt: url.expiresAt.toISOString(),
    };
  }

  /** `createReportVersion`: a DRAFT bound to a received package; the caller is its Maker. */
  async create(
    actor: CurrentActor,
    bookingId: string,
    body: ReportVersionCreateInput,
    meta: RequestMeta,
  ): Promise<ReportVersionView> {
    this.assertMaker(actor);
    return this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      const versionId = await createReportVersion(
        tx,
        { clock: this.clock, signer: this.signer, audit: this.audit },
        {
          bookingId,
          actor: {
            userId: actor.userId,
            role: 'LAB_MAKER',
            ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
            ...(actor.orgId !== null && { orgId: actor.orgId }),
          },
          body,
          ...(meta.requestId !== undefined && { requestId: meta.requestId }),
        },
      );
      return this.versionOrFail(tx, versionId);
    });
  }

  /**
   * T-19, T-20 and T-21 on one version. `If-Match` is the version's `lockVersion`. The version's
   * booking must be at one of the lab member's sites (404 otherwise).
   */
  async decide(
    actor: CurrentActor,
    reportVersionId: string,
    ifMatch: number,
    command:
      | { transitionId: 'T-19' }
      | { transitionId: 'T-20'; comments: string }
      | { transitionId: 'T-21' },
    meta: RequestMeta,
  ): Promise<ReportVersionView> {
    if (command.transitionId === 'T-19') this.assertMaker(actor);
    else this.assertChecker(actor);
    return this.scope.run(actor, async (tx) => {
      const bookingId = await this.labVersionBooking(tx, actor, reportVersionId);
      const input: Record<string, unknown> = {
        version: { reportVersionId, expectedVersionLock: ifMatch },
      };
      if (command.transitionId === 'T-20') input.comments = command.comments;
      if (command.transitionId === 'T-21') {
        // The step-up the route checked (≤ 5 minutes), recorded on the version (C-55).
        if (actor.mfaVerifiedAt === null) throw new Error('The step-up guard let no MFA through.');
        input.checkerMfaAt = actor.mfaVerifiedAt;
      }
      await this.engine.transition(tx, {
        bookingId,
        transitionId: command.transitionId,
        actor: {
          kind: 'USER',
          userId: actor.userId,
          role: command.transitionId === 'T-19' ? 'LAB_MAKER' : 'LAB_CHECKER',
          ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
          ...(actor.orgId !== null && { orgId: actor.orgId }),
          labSiteIds: actor.siteIds,
        },
        input,
        requestContext: requestContextOf(meta),
      });
      return this.versionOrFail(tx, reportVersionId);
    });
  }

  /** `getBookingReport`: the lab's Maker and Checker see every version, the customer released ones. */
  async view(actor: CurrentActor, bookingId: string): Promise<ReportViewBody> {
    return this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      if (detail.party === 'customer') {
        return toCustomerReportBody(await getBookingReport(tx, bookingId, { released: true }));
      }
      if (!actor.roles.includes('LAB_MAKER') && !actor.roles.includes('LAB_CHECKER')) {
        throw new DomainError('FORBIDDEN', {
          detail: "The report is read by the lab's Maker and Checker.",
        });
      }
      const view = await getBookingReport(tx, bookingId, { released: false });
      return {
        party: 'LAB',
        bookingId: view.bookingId,
        reportId: view.reportId,
        reportNo: view.reportNo,
        ulrNo: view.ulrNo,
        status: view.status,
        currentReleasedVersionId: view.currentReleasedVersionId,
        versions: view.versions.map(toReportVersionBody),
      };
    });
  }

  /**
   * `createReportDownloadUrl`: a 15-minute GET, logged in `report_access_log`. The customer gets
   * the stamped copy of a released version only; a version they may not see is 404.
   */
  async downloadUrl(
    actor: CurrentActor,
    reportVersionId: string,
    meta: RequestMeta,
  ): Promise<ReportDownloadUrlBody> {
    if (actor.isPlatform || actor.orgType === 'PLATFORM') {
      throw new DomainError('FORBIDDEN', {
        detail: 'Platform roles see report metadata only.',
      });
    }
    const { ticket, copy } = await this.scope.run(actor, async (tx) => {
      const found = await reportVersionBooking(tx, reportVersionId);
      if (found === null) throw new DomainError('NOT_FOUND', { detail: 'No such report version.' });
      const detail = await getBookingDetail(tx, actor, found.bookingId);
      const target = await reportDownloadTarget(
        tx,
        { clock: this.clock },
        {
          reportVersionId,
          party: detail.party,
          accessorUserId: actor.userId,
          ...(meta.ipAddress !== undefined && { ipAddress: meta.ipAddress }),
        },
      );
      const ticket = await this.files.requestDownload(tx, {
        fileId: target.fileId,
        actor: {
          userId: actor.userId,
          ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
          ...(actor.orgId !== null && { orgId: actor.orgId }),
        },
        requestId: meta.requestId,
      });
      return { ticket, copy: target.copy };
    });
    const url = await this.files.presignDownload(ticket);
    return { downloadUrl: url.downloadUrl, expiresAt: url.expiresAt.toISOString(), copy };
  }

  /** The booking of a version at one of the lab member's sites, or 404. */
  private async labVersionBooking(
    tx: Prisma.TransactionClient,
    actor: CurrentActor,
    reportVersionId: string,
  ): Promise<string> {
    const found = await reportVersionBooking(tx, reportVersionId);
    if (found === null) throw new DomainError('NOT_FOUND', { detail: 'No such report version.' });
    try {
      await getBookingDetail(tx, actor, found.bookingId);
    } catch (error) {
      if (error instanceof BookingError && error.code === 'NOT_FOUND') {
        throw new DomainError('NOT_FOUND', { detail: 'No such report version.' });
      }
      throw error;
    }
    return found.bookingId;
  }

  private async versionOrFail(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<ReportVersionView> {
    const version = await getReportVersion(tx, id);
    if (version === null) throw new Error(`report version ${id} was not written`);
    return version;
  }
}
