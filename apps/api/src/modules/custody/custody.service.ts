import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  activeNodeId,
  type BookingEngine,
  BookingError,
  type Clock,
  type CurrentActor,
  type CustodyScanInput,
  type CustodyScanView,
  FileService,
  getBookingDetail,
  getReceiptRecord,
  intendedSiteOfBooking,
  isFilesError,
  listBookingReceipts,
  type QrMacSigner,
  type ReceiptRecordView,
  receiptBookingFor,
  type RequestMeta,
  scanCustodyCode,
  takesReceipt,
  TenantScope,
  wrongSiteError,
} from '@labconnect/core';
import { uuidv7 } from '@labconnect/database';
import { DomainError } from '../../common/domain-error.js';
import { BOOKING_ENGINE, QR_SIGNER } from '../booking/booking-engine.token.js';
import { CLOCK } from '../platform/platform.providers.js';
import type { ReceiptSubmitBody } from './custody.dto.js';

type Schemas = components['schemas'];
export type CustodyScanResultBody = Schemas['CustodyScanResult'];
export type ReceiptRecordBody = Schemas['ReceiptRecord'];
export type ReceiptRecordListBody = Schemas['ReceiptRecordList'];
export type FileUploadUrlBody = Schemas['FileUploadUrl'];

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

function requestContextOf(meta: RequestMeta) {
  return {
    ...(meta.requestId !== undefined && { requestId: meta.requestId }),
    ...(meta.ipAddress !== undefined && { ip: meta.ipAddress }),
    ...(meta.userAgent !== undefined && { userAgent: meta.userAgent }),
  };
}

export function toScanResultBody(view: CustodyScanView): CustodyScanResultBody {
  return {
    result: 'ACCEPTED',
    scanEvent: {
      id: view.scanEvent.id,
      type: view.scanEvent.type,
      serverReceivedAt: view.scanEvent.serverReceivedAt.toISOString(),
      clockSkewFlag: view.scanEvent.clockSkewFlag,
    },
    booking: {
      ...view.booking,
      dropDeadlineAt: iso(view.booking.dropDeadlineAt),
    },
    package: view.package,
    trf: view.trf as CustodyScanResultBody['trf'],
    expectedPackageCount: view.expectedPackageCount,
    scannedPackages: view.scannedPackages,
  };
}

export function toReceiptRecordBody(view: ReceiptRecordView): ReceiptRecordBody {
  return {
    ...view,
    receivedAt: view.receivedAt.toISOString(),
    submittedAt: view.submittedAt.toISOString(),
    decidedAt: iso(view.decidedAt),
    packages: view.packages.map((item) => ({ ...item, scannedAt: item.scannedAt.toISOString() })),
    holdCase:
      view.holdCase === null
        ? null
        : { ...view.holdCase, dueAt: view.holdCase.dueAt.toISOString() },
  };
}

type Decision =
  | { transitionId: 'T-14'; labSampleId: string; notes?: string }
  | { transitionId: 'T-15'; reason: string; labSampleId: string; details?: string }
  | { transitionId: 'T-28'; reason: string };

/**
 * Custody at the lab counter (I5-LAB-01): scans, receipt photos, the Maker's receipt and the
 * Checker's decision. Every query runs as the actor's organisation (`TenantScope.run`); a
 * booking or record outside the actor's organisation or sites is 404. Booking states change only
 * through the booking engine (T-13 to T-15, T-17, T-28), whose registered custody rules write
 * the records.
 */
@Injectable()
export class CustodyService {
  constructor(
    private readonly scope: TenantScope,
    private readonly files: FileService,
    @Inject(BOOKING_ENGINE) private readonly engine: BookingEngine,
    @Inject(QR_SIGNER) private readonly signer: QrMacSigner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The counter work is the Maker's (`receipt.record`): any other role is 403 before the body is read. */
  assertMaker(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_MAKER')) {
      throw new DomainError('FORBIDDEN', { detail: "Only a Maker of the lab's site does this." });
    }
  }

  /** The decisions are the Checker's (`receipt.approve`). */
  assertChecker(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_CHECKER')) {
      throw new DomainError('FORBIDDEN', {
        detail: "Only a Checker of the lab's site decides on a receipt.",
      });
    }
  }

  /**
   * `scanCustodyCode`. A refused scan's custody event is committed before the refusal is raised.
   * A correctly signed QR of another lab's booking is looked up as the system for its site's
   * public name and address (`QR_WRONG_SITE`, BR-043).
   */
  async scan(actor: CurrentActor, input: CustodyScanInput): Promise<CustodyScanResultBody> {
    this.assertMaker(actor);
    const outcome = await this.scope.run(actor, (tx) =>
      scanCustodyCode(tx, { signer: this.signer, clock: this.clock }, actor, input),
    );
    if (outcome.ok) return toScanResultBody(outcome.view);
    if (outcome.error !== null) throw outcome.error;
    const site = await this.scope.runAsSystem(
      'custody: the site of a correctly signed QR of another lab, for QR_WRONG_SITE',
      (tx) => intendedSiteOfBooking(tx, outcome.otherLabBookingNo),
    );
    if (site === null) {
      throw new DomainError('NOT_FOUND', { detail: 'No booking has this QR code.' });
    }
    throw wrongSiteError(site);
  }

  /**
   * `createReceiptPhotoUploadUrl`: a pending `RECEIPT_PHOTO` owned by the lab, while a receipt
   * can be recorded. The URL is made after the commit and is never logged or stored.
   */
  async photoUploadUrl(
    actor: CurrentActor,
    bookingId: string,
    input: { contentType: string; sizeBytes: number; fileName?: string },
  ): Promise<FileUploadUrlBody> {
    this.assertMaker(actor);
    let ticket;
    try {
      ticket = await this.scope.run(actor, async (tx) => {
        const detail = await getBookingDetail(tx, actor, bookingId);
        if (!(await takesReceipt(tx, { id: bookingId, status: detail.common.status }))) {
          throw new BookingError('INVALID_STATE_TRANSITION', {
            detail: 'No receipt can be recorded for this booking now.',
            meta: { currentState: detail.common.status },
          });
        }
        return this.files.requestUpload(tx, {
          purpose: 'RECEIPT_PHOTO',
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
          detail: error.detail ?? 'The file is not allowed for a receipt photo.',
          errors: [
            {
              path: size ? 'sizeBytes' : 'contentType',
              code: size ? 'SIZE_LIMIT_EXCEEDED' : 'CONTENT_TYPE_NOT_ALLOWED',
              message: size
                ? 'A receipt photo is at most 10 MB.'
                : 'A receipt photo is a JPEG, PNG or HEIC image.',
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

  /** `listBookingReceipts`: for the lab's Maker and Checker of the booking's site. */
  async list(actor: CurrentActor, bookingId: string): Promise<ReceiptRecordListBody> {
    if (
      actor.orgType !== 'LAB' ||
      !(actor.roles.includes('LAB_MAKER') || actor.roles.includes('LAB_CHECKER'))
    ) {
      throw new DomainError('FORBIDDEN', {
        detail: "The receipt records are read by the lab's Maker and Checker.",
      });
    }
    const records = await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      return listBookingReceipts(tx, bookingId);
    });
    return { records: records.map(toReceiptRecordBody) };
  }

  /**
   * `submitReceipt`: T-13 from HANDOVER_SET, or T-17 from ON_HOLD after the customer chose to
   * replace the sample. `If-Match` is the booking's version; the answer is the new record.
   */
  async submit(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    body: ReceiptSubmitBody,
    meta: RequestMeta,
  ): Promise<ReceiptRecordView> {
    this.assertMaker(actor);
    const receiptRecordId = uuidv7(this.clock.now().getTime());
    return this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      await this.engine.transition(tx, {
        bookingId,
        transitionId: detail.common.status === 'ON_HOLD' ? 'T-17' : 'T-13',
        actor: this.labActor(actor, 'LAB_MAKER'),
        expectedLockVersion: ifMatch,
        input: { receipt: { ...body, receiptRecordId } },
        requestContext: requestContextOf(meta),
      });
      return this.recordOrFail(tx, receiptRecordId);
    });
  }

  /**
   * The Checker's decision on a record (T-14 approve, T-15 hold, T-28 unfit). `If-Match` is the
   * record's version. The Checker may never decide a record they made (403
   * `SELF_APPROVAL_FORBIDDEN`, and a database CHECK).
   */
  async decide(
    actor: CurrentActor,
    receiptRecordId: string,
    ifMatch: number,
    decision: Decision,
    meta: RequestMeta,
  ): Promise<ReceiptRecordView> {
    this.assertChecker(actor);
    return this.scope.run(actor, async (tx) => {
      const found = await receiptBookingFor(tx, actor, receiptRecordId);
      if (found === null) throw new DomainError('NOT_FOUND', { detail: 'No such receipt record.' });
      const input: Record<string, unknown> = {
        decision: { receiptRecordId, expectedRecordVersion: ifMatch },
      };
      let reason: string | undefined;
      if (decision.transitionId === 'T-14') {
        input.labSampleId = decision.labSampleId;
        if (decision.notes !== undefined) input.decisionNotes = decision.notes;
      } else if (decision.transitionId === 'T-15') {
        const nodeId = await activeNodeId(tx, 'HOLD_REASON', decision.reason);
        if (nodeId === null) {
          throw new DomainError('VALIDATION_FAILED', {
            detail: 'Some fields are missing or not valid.',
            errors: [
              { path: 'reason', code: 'INVALID_VALUE', message: 'An active hold reason code.' },
            ],
          });
        }
        input.labSampleId = decision.labSampleId;
        input.holdReasonNodeId = nodeId;
        if (decision.details !== undefined) {
          input.holdDetails = decision.details;
          input.decisionNotes = decision.details;
        }
        reason = decision.reason;
      } else {
        const nodeId = await activeNodeId(tx, 'CANCELLATION_REASON', 'SAMPLE_UNFIT');
        if (nodeId === null) throw new Error('The SAMPLE_UNFIT cancellation reason is not seeded.');
        input.cancellationCodeNodeId = nodeId;
        input.cancellationNotes = decision.reason;
        reason = decision.reason;
      }
      await this.engine.transition(tx, {
        bookingId: found.bookingId,
        transitionId: decision.transitionId,
        actor: this.labActor(actor, 'LAB_CHECKER'),
        input,
        ...(reason !== undefined && { reason }),
        requestContext: requestContextOf(meta),
      });
      return this.recordOrFail(tx, receiptRecordId);
    });
  }

  private labActor(actor: CurrentActor, role: 'LAB_MAKER' | 'LAB_CHECKER') {
    return {
      kind: 'USER' as const,
      userId: actor.userId,
      role,
      ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
      ...(actor.orgId !== null && { orgId: actor.orgId }),
      labSiteIds: actor.siteIds,
    };
  }

  private async recordOrFail(
    tx: Parameters<typeof getReceiptRecord>[0],
    id: string,
  ): Promise<ReceiptRecordView> {
    const record = await getReceiptRecord(tx, id);
    if (record === null) throw new Error(`receipt record ${id} was not written`);
    return record;
  }
}
