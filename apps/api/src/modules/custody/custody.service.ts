import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  type BookingEngine,
  BookingError,
  type Clock,
  ConfigParameters,
  type CurrentActor,
  type DispatchInput,
  FileService,
  getBookingDetail,
  getIntake,
  intakeOfClientRequest,
  INTAKE_TRANSITIONS,
  type IntakeInput,
  isFilesError,
  latestDispatch,
  listBookingIntakes,
  type RecordedOutcome,
  recordDispatch,
  type RequestMeta,
  TenantScope,
  TimerService,
} from '@labconnect/core';
import { uuidv7 } from '@labconnect/database';
import type { RoleCode } from '@labconnect/shared';
import { DomainError } from '../../common/domain-error.js';
import { BOOKING_ENGINE } from '../booking/booking-engine.token.js';
import { type BookingViewBody, toIntakeBody } from '../booking/booking-view.js';
import { BookingsService } from '../booking/bookings.service.js';
import { CLOCK } from '../platform/platform.providers.js';
import type { IntakeConsentBody } from './custody.dto.js';

type Schemas = components['schemas'];
export type IntakeBody = Schemas['Intake'];
export type IntakeListBody = Schemas['IntakeList'];
export type FileUploadUrlBody = Schemas['FileUploadUrl'];

/** The customer roles that act on a booking, widest first (the engine narrows it further). */
const CUSTOMER_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];
/** Where the sample is still on its way, so a photo of it can be uploaded. */
const IN_TRANSIT = new Set(['HANDOVER_SET', 'SHIPPED']);

function requestContextOf(meta: RequestMeta) {
  return {
    ...(meta.requestId !== undefined && { requestId: meta.requestId }),
    ...(meta.ipAddress !== undefined && { ip: meta.ipAddress }),
    ...(meta.userAgent !== undefined && { userAgent: meta.userAgent }),
  };
}

/**
 * The customer's dispatch, the lab's intake and the customer's answer to a deviation. Every query
 * runs as the actor's organisation (`TenantScope.run`); a booking outside the actor's organisation
 * or sites is 404. Booking states change only through the booking engine (T-12 to T-17), whose
 * registered custody rules write the records.
 */
@Injectable()
export class CustodyService {
  constructor(
    private readonly scope: TenantScope,
    private readonly files: FileService,
    private readonly bookings: BookingsService,
    private readonly timers: TimerService,
    private readonly config: ConfigParameters,
    @Inject(BOOKING_ENGINE) private readonly engine: BookingEngine,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Intake is the lab's (`intake.record`): any other role is 403 before the body is read. */
  assertLabUser(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_USER')) {
      throw new DomainError('FORBIDDEN', { detail: "Only a user of the lab's site does this." });
    }
  }

  /** Dispatch and the answer to a deviation are the customer's. Returns the role that acts. */
  assertCustomer(actor: CurrentActor): RoleCode {
    const role = CUSTOMER_ROLES.find((code) => actor.roles.includes(code));
    if (actor.orgType !== 'CUSTOMER' || role === undefined) {
      throw new DomainError('FORBIDDEN', {
        detail: 'Only the customer who placed the booking does this.',
      });
    }
    return role;
  }

  async recordDispatch(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    dispatch: DispatchInput,
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    const role = this.assertCustomer(actor);
    await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      await recordDispatch(
        tx,
        { engine: this.engine, clock: this.clock, timers: this.timers, config: this.config },
        {
          bookingId,
          expectedLockVersion: ifMatch,
          actor: this.actorOf(actor, role),
          dispatch,
          requestContext: requestContextOf(meta),
        },
      );
    });
    return this.bookings.get(actor, bookingId);
  }

  /** A pending photo of the sending party. The URL is made after the commit and never stored. */
  async photoUploadUrl(
    actor: CurrentActor,
    bookingId: string,
    purpose: 'DISPATCH_PHOTO' | 'INTAKE_PHOTO',
    input: { contentType: string; sizeBytes: number; fileName?: string },
  ): Promise<FileUploadUrlBody> {
    let ticket;
    try {
      ticket = await this.scope.run(actor, async (tx) => {
        const detail = await getBookingDetail(tx, actor, bookingId);
        if (!IN_TRANSIT.has(detail.common.status)) {
          throw new BookingError('INVALID_STATE_TRANSITION', {
            detail: 'The sample is not on its way to the lab.',
            meta: { currentState: detail.common.status },
          });
        }
        if (purpose === 'INTAKE_PHOTO' && (await latestDispatch(tx, bookingId)) === null) {
          throw new BookingError('INVALID_STATE_TRANSITION', {
            detail: 'The customer has not recorded the dispatch of the sample yet.',
            meta: { currentState: detail.common.status, dispatchRecorded: false },
          });
        }
        return this.files.requestUpload(tx, {
          purpose,
          ownerOrgId: purpose === 'INTAKE_PHOTO' ? detail.refs.labOrgId : detail.refs.customerOrgId,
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
          detail: error.detail ?? 'The file is not allowed for a photo.',
          errors: [
            {
              path: size ? 'sizeBytes' : 'contentType',
              code: size ? 'SIZE_LIMIT_EXCEEDED' : 'CONTENT_TYPE_NOT_ALLOWED',
              message: size ? 'A photo is at most 10 MB.' : 'A photo is a JPEG, PNG or HEIC image.',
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

  async listIntakes(actor: CurrentActor, bookingId: string): Promise<IntakeListBody> {
    const intakes = await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      return listBookingIntakes(tx, bookingId);
    });
    return { intakes: intakes.map(toIntakeBody) };
  }

  /** `If-Match` is the booking's version; the answer is the new intake. */
  async recordIntake(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    body: { outcome: RecordedOutcome; intake: IntakeInput },
    meta: RequestMeta,
  ): Promise<{ body: IntakeBody; lockVersion: number }> {
    this.assertLabUser(actor);
    const intakeId = uuidv7(this.clock.now().getTime());
    return this.scope.run(actor, async (tx) => {
      const before = await getBookingDetail(tx, actor, bookingId);
      const { clientRequestId } = body.intake;
      const sent =
        clientRequestId === null
          ? null
          : await intakeOfClientRequest(tx, bookingId, clientRequestId);
      // E31: the device sent it before and lost the answer.
      if (sent !== null)
        return { body: toIntakeBody(sent), lockVersion: before.common.lockVersion };
      await this.engine.transition(tx, {
        bookingId,
        transitionId: INTAKE_TRANSITIONS[body.outcome],
        actor: { ...this.actorOf(actor, 'LAB_USER'), labSiteIds: actor.siteIds },
        expectedLockVersion: ifMatch,
        input: { intake: body.intake, intakeId },
        ...(body.intake.reason !== null && { reason: body.intake.reason }),
        requestContext: requestContextOf(meta),
      });
      const intake = await getIntake(tx, intakeId);
      if (intake === null) throw new Error(`intake ${intakeId} was not written`);
      const detail = await getBookingDetail(tx, actor, bookingId);
      return { body: toIntakeBody(intake), lockVersion: detail.common.lockVersion };
    });
  }

  /**
   * The customer's answer: PROCEED (T-16) or REPLACE (T-17). CANCEL is T-27 with a refund, which
   * waits for the refunds work, so it answers 409 for now.
   */
  async decideDeviation(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    body: IntakeConsentBody,
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    const role = this.assertCustomer(actor);
    await this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      if (body.decision === 'CANCEL') {
        throw new BookingError('INVALID_STATE_TRANSITION', {
          detail: 'Cancelling a booking on hold is not available yet. Choose proceed or replace.',
          meta: { currentState: detail.common.status },
        });
      }
      await this.engine.transition(tx, {
        bookingId,
        transitionId: body.decision === 'PROCEED' ? 'T-16' : 'T-17',
        actor: this.actorOf(actor, role),
        expectedLockVersion: ifMatch,
        input:
          body.decision === 'PROCEED' && body.notes !== undefined
            ? { deviationNotes: body.notes }
            : {},
        requestContext: requestContextOf(meta),
      });
    });
    return this.bookings.get(actor, bookingId);
  }

  private actorOf(actor: CurrentActor, role: RoleCode) {
    return {
      kind: 'USER' as const,
      userId: actor.userId,
      role,
      ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
      ...(actor.orgId !== null && { orgId: actor.orgId }),
    };
  }
}
