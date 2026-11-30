import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  listBookingStatusEntries,
  listCustodyTimelineEntries,
  pageTimeline,
  AuditService,
  type BookingEngine,
  type BookingListInput,
  BookingError,
  type Clock,
  type QrMacSigner,
  recordHoldReplacement,
  setBookingLineStatus,
  updateExpectedReportDate,
  OutboxService,
  TimerService,
  cancellationReasonNodeId,
  type CounterOfferInput,
  rejectionReasonNodeId,
  type RequestMeta,
  bookingRating,
  type BookingSummaryView,
  bookingVisibility,
  type CurrentActor,
  getBookingDetail,
  getLabInbox,
  type LabInboxInput,
  type LabInboxItemView,
  labSitePublicContact,
  latestBookingHoldCase,
  listBookings,
  TenantScope,
} from '@labconnect/core';
import { type BookingViewBody, toBookingViewBody, toPublicSlotBody } from './booking-view.js';
import type { Prisma } from '@labconnect/database';
import { CURRENCY, paiseToJson, type RoleCode } from '@labconnect/shared';
import { DomainError } from '../../common/domain-error.js';
import { CLOCK } from '../platform/platform.providers.js';
import { BOOKING_ENGINE, QR_SIGNER } from './booking-engine.token.js';

type Schemas = components['schemas'];
export type BookingListBody = Schemas['BookingList'];
export type BookingTimelineBody = Schemas['BookingTimeline'];
type BookingSummaryBody = Schemas['BookingSummary'];
export type LabInboxListBody = Schemas['LabInboxList'];
type LabInboxItemBody = Schemas['LabInboxItem'];

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);
const isoOrNull = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function toBookingSummaryBody(booking: BookingSummaryView): BookingSummaryBody {
  return {
    id: booking.id,
    bookingNo: booking.bookingNo,
    status: booking.status,
    statusChangedAt: booking.statusChangedAt.toISOString(),
    itemName: booking.itemName,
    batchNo: booking.batchNo,
    customerDisplayName: booking.customerDisplayName,
    labSite: booking.labSite,
    slot: booking.slot === null ? null : toPublicSlotBody(booking.slot),
    preferredDropDate: isoDate(booking.preferredDropDate),
    total: { amountPaise: paiseToJson(booking.totalPaise), currency: CURRENCY },
    labDecisionDueAt: isoOrNull(booking.labDecisionDueAt),
    paymentDueAt: isoOrNull(booking.paymentDueAt),
    dropDeadlineAt: isoOrNull(booking.dropDeadlineAt),
    expectedReportDate:
      booking.expectedReportDate === null ? null : isoDate(booking.expectedReportDate),
    createdAt: booking.createdAt.toISOString(),
  };
}

/** The customer roles that may answer, widest first (the engine narrows it further). */
const CUSTOMER_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];

function requestContextOf(meta: RequestMeta) {
  return {
    ...(meta.requestId !== undefined && { requestId: meta.requestId }),
    ...(meta.ipAddress !== undefined && { ip: meta.ipAddress }),
    ...(meta.userAgent !== undefined && { userAgent: meta.userAgent }),
  };
}

export function toLabInboxItemBody(item: LabInboxItemView): LabInboxItemBody {
  const { booking } = item;
  return {
    booking: {
      id: booking.id,
      bookingNo: booking.bookingNo,
      status: booking.status,
      statusChangedAt: booking.statusChangedAt.toISOString(),
      labSite: booking.labSite,
      customerDisplayName: booking.customerDisplayName,
      itemName: booking.itemName,
      batchNo: booking.batchNo,
      lineCount: booking.lineCount,
      declaredPackageCount: booking.declaredPackageCount,
      total: { amountPaise: paiseToJson(booking.totalPaise), currency: CURRENCY },
      slot:
        booking.slot === null
          ? null
          : {
              startsAt: booking.slot.startsAt.toISOString(),
              endsAt: booking.slot.endsAt.toISOString(),
            },
      preferredDropDate: isoDate(booking.preferredDropDate),
      labDecisionDueAt: isoOrNull(booking.labDecisionDueAt),
      paymentDueAt: isoOrNull(booking.paymentDueAt),
      dropDeadlineAt: isoOrNull(booking.dropDeadlineAt),
      expectedReportDate:
        booking.expectedReportDate === null ? null : isoDate(booking.expectedReportDate),
    },
    pendingApproval: item.pendingApproval,
    viewerWasMaker: item.viewerWasMaker,
  };
}

/**
 * The booking reads (I3-SHR-01). Every query runs as the actor's organisation
 * (`TenantScope.run`); what the actor sees within it (own bookings for a requester, assigned
 * sites for a lab member) is decided by `bookingVisibility` in the booking module.
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly scope: TenantScope,
    @Inject(BOOKING_ENGINE) private readonly engine: BookingEngine,
    @Inject(QR_SIGNER) private readonly signer: QrMacSigner,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly timers: TimerService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** The booking module's view plus the hold case and the own side's rating, in one transaction. */
  async readView(tx: Prisma.TransactionClient, actor: CurrentActor, bookingId: string) {
    const detail = await getBookingDetail(tx, actor, bookingId);
    const holdCase = await latestBookingHoldCase(tx, bookingId);
    const ownRating = await bookingRating(
      tx,
      bookingId,
      detail.party === 'customer' ? 'CUSTOMER_TO_LAB' : 'LAB_TO_CUSTOMER',
    );
    return { detail, holdCase, ownRating };
  }

  /**
   * `getBookingTimeline`: the status changes (booking module) and the custody events (custody
   * module) the caller's party may see, merged oldest first, after `getBookingDetail` has shown
   * that the caller may read the booking.
   */
  async timeline(
    actor: CurrentActor,
    bookingId: string,
    input: { cursor?: string; limit: number },
  ): Promise<BookingTimelineBody> {
    const entries = await this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      const viewer = detail.party === 'customer' ? 'CUSTOMER' : 'LAB';
      return [
        ...(await listBookingStatusEntries(tx, bookingId, viewer)),
        ...(await listCustodyTimelineEntries(tx, bookingId, viewer)),
      ];
    });
    const page = pageTimeline(entries, input);
    return {
      data: page.data.map((entry) => ({
        ...entry,
        occurredAt: entry.occurredAt.toISOString(),
      })) as BookingTimelineBody['data'],
      page: page.page,
    };
  }

  async list(actor: CurrentActor, input: BookingListInput): Promise<BookingListBody> {
    // A platform membership is 403 first; then a scope of the other side is 422 with the field
    // named in `errors[]` (ERROR_HANDLING §2). The booking module checks it again.
    const party = bookingVisibility(actor).party;
    if (input.scope !== undefined && input.scope !== party) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some parameters are not valid.',
        errors: [
          {
            path: 'scope',
            code: 'INVALID_VALUE',
            message: `The active membership acts as ${party}.`,
          },
        ],
      });
    }
    const result = await this.scope.run(actor, (tx) => listBookings(tx, actor, input));
    return { data: result.data.map(toBookingSummaryBody), page: result.page };
  }

  /** `getLabInbox`: the caller's assigned sites only, in the tenant transaction. */
  async labInbox(actor: CurrentActor, input: LabInboxInput): Promise<LabInboxListBody> {
    const result = await this.scope.run(actor, (tx) => getLabInbox(tx, actor, input));
    return { data: result.data.map(toLabInboxItemBody), page: result.page };
  }

  /**
   * `getBooking`: the booking module's part, then what custody (hold case) and disputes (the
   * caller's own side's rating) own, in the same tenant transaction. The lab contact is read under
   * a system scope (RLS keeps `lab_site_private` to the lab), and only for the customer of a paid
   * booking, after the tenant read has shown that the caller may see the booking.
   */
  async get(
    actor: CurrentActor,
    bookingId: string,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    const read = await this.scope.run(actor, (tx) => this.readView(tx, actor, bookingId));
    const { detail } = read;
    const labContact =
      detail.party === 'customer' && detail.paid
        ? await this.scope.runAsSystem(
            'booking: lab contact for the customer of a paid booking',
            (tx) => labSitePublicContact(tx, detail.refs.labSiteId),
          )
        : null;
    return {
      body: toBookingViewBody(detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact,
      }),
      lockVersion: detail.common.lockVersion,
    };
  }

  /**
   * The customer's answer to a counter-offer (I3-LAB-01): T-07 accept (the owner or a
   * `CUSTOMER_ADMIN`), T-08 decline (the owner only), through the booking engine, which checks
   * the actor against the transition table (403), the state (409) and `If-Match` (412). The
   * booking is read in the caller's scope first: out of scope is 404, a requester's colleague's
   * booking 403. The answer is the customer's view after the transition.
   */
  async respondToCounter(
    actor: CurrentActor,
    transitionId: 'T-07' | 'T-08',
    bookingId: string,
    ifMatch: number,
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    // A customer membership may hold several roles: the widest one answers (CUSTOMER_ADMIN may
    // accept for a colleague; the owner check of the engine does not depend on the role).
    const role = CUSTOMER_ROLES.find((code) => actor.roles.includes(code));
    if (actor.orgType !== 'CUSTOMER' || role === undefined) {
      throw new DomainError('FORBIDDEN', {
        detail: 'The customer who placed the booking answers a counter-offer.',
      });
    }
    const read = await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      await this.engine.transition(tx, {
        bookingId,
        transitionId,
        actor: {
          kind: 'USER',
          userId: actor.userId,
          role,
          ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
          ...(actor.orgId !== null && { orgId: actor.orgId }),
        },
        expectedLockVersion: ifMatch,
        input: {},
        requestContext: requestContextOf(meta),
      });
      return this.readView(tx, actor, bookingId);
    });
    return {
      body: toBookingViewBody(read.detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact: null,
      }),
      lockVersion: read.detail.common.lockVersion,
    };
  }

  /**
   * `cancelBooking` before handover (T-25, free, BR-070): the owner or a `CUSTOMER_ADMIN`.
   * T-26 and T-27 (after handover, with refunds) need the payments module and are not built yet:
   * those states answer 409 from the engine. A lab Checker cancels only after handover, and Ops
   * through `/admin/bookings/{id}/cancel`, so both are 403 before the booking is read.
   */
  /**
   * Who cancels on this route: a customer member (the engine narrows it to the owner or a
   * `CUSTOMER_ADMIN`). Checked before the body is read, so a refused role is 403 whatever it
   * sends. Returns the role that acts (the widest one).
   */
  assertCanceller(actor: CurrentActor): RoleCode {
    const role = CUSTOMER_ROLES.find((code) => actor.roles.includes(code));
    if (actor.orgType !== 'CUSTOMER' || role === undefined) {
      throw new DomainError('FORBIDDEN', {
        detail:
          'Before handover only the customer cancels here; lab and Ops cancellations are not available on this route yet.',
      });
    }
    return role;
  }

  async cancel(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    input: { reasonCode: string; notes?: string },
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    const role = this.assertCanceller(actor);
    const read = await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      const nodeId = await cancellationReasonNodeId(tx, input.reasonCode);
      if (nodeId === null) {
        throw new DomainError('VALIDATION_FAILED', {
          detail: 'Some fields are missing or not valid.',
          errors: [
            {
              path: 'reasonCode',
              code: 'INVALID_VALUE',
              message: 'An active cancellation reason code.',
            },
          ],
        });
      }
      await this.engine.transition(tx, {
        bookingId,
        transitionId: 'T-25',
        actor: {
          kind: 'USER',
          userId: actor.userId,
          role,
          ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
          ...(actor.orgId !== null && { orgId: actor.orgId }),
        },
        expectedLockVersion: ifMatch,
        input: {
          cancellationCodeNodeId: nodeId,
          ...(input.notes !== undefined && { cancellationNotes: input.notes }),
        },
        requestContext: requestContextOf(meta),
      });
      return this.readView(tx, actor, bookingId);
    });
    return {
      body: toBookingViewBody(read.detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact: null,
      }),
      lockVersion: read.detail.common.lockVersion,
    };
  }

  /** Testing is the Maker's (`testing.start`): any other role is 403 before the body is read. */
  assertTester(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_MAKER')) {
      throw new DomainError('FORBIDDEN', {
        detail: "Only a Maker of the booking's site does this.",
      });
    }
  }

  private auditActor(actor: CurrentActor, role: RoleCode) {
    return {
      userId: actor.userId,
      role,
      ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
      ...(actor.orgId !== null && { orgId: actor.orgId }),
    };
  }

  /**
   * The lab's testing operations (I5-LAB-03), all by a `LAB_MAKER` of the booking's site:
   * `startBookingTesting` (T-18 through the engine, with the expected report date),
   * `updateBookingExpectedReportDate` and `setBookingLineStatus` (no transition). The booking is
   * looked up in the Maker's organisation and sites first (404 otherwise); the answer is the
   * lab's view after the change, from the same transaction.
   */
  async testing(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    command:
      | { kind: 'start'; expectedReportDate: string }
      | { kind: 'eta'; expectedReportDate: string; reason: string }
      | {
          kind: 'line';
          lineId: string;
          status: 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
          reason?: string;
        },
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    this.assertTester(actor);
    const read = await this.scope.run(actor, async (tx) => {
      await getBookingDetail(tx, actor, bookingId);
      const who = this.auditActor(actor, 'LAB_MAKER');
      const requestId = meta.requestId === undefined ? {} : { requestId: meta.requestId };
      if (command.kind === 'start') {
        await this.engine.transition(tx, {
          bookingId,
          transitionId: 'T-18',
          actor: { kind: 'USER', ...who, labSiteIds: actor.siteIds },
          expectedLockVersion: ifMatch,
          input: { expectedReportDate: command.expectedReportDate },
          requestContext: requestContextOf(meta),
        });
      } else if (command.kind === 'eta') {
        await updateExpectedReportDate(
          tx,
          { clock: this.clock, timers: this.timers, outbox: this.outbox, audit: this.audit },
          {
            bookingId,
            expectedLockVersion: ifMatch,
            expectedReportDate: command.expectedReportDate,
            reason: command.reason,
            actor: who,
            ...requestId,
          },
        );
      } else {
        await setBookingLineStatus(
          tx,
          { audit: this.audit },
          {
            bookingId,
            lineId: command.lineId,
            expectedLockVersion: ifMatch,
            status: command.status,
            ...(command.reason === undefined ? {} : { reason: command.reason }),
            actor: who,
            ...requestId,
          },
        );
      }
      return this.readView(tx, actor, bookingId);
    });
    return {
      body: toBookingViewBody(read.detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact: null,
      }),
      lockVersion: read.detail.common.lockVersion,
    };
  }

  /**
   * Who decides on a hold (`hold.decide`): a customer member; the engine and the booking read
   * narrow it to the owner or a `CUSTOMER_ADMIN`. Checked before the body is read.
   */
  assertHoldDecider(actor: CurrentActor): RoleCode {
    const role = CUSTOMER_ROLES.find((code) => actor.roles.includes(code));
    if (actor.orgType !== 'CUSTOMER' || role === undefined) {
      throw new DomainError('FORBIDDEN', {
        detail: 'The customer who placed the booking decides on a hold.',
      });
    }
    return role;
  }

  /**
   * `decideBookingHold` (I5-LAB-01): the owner or a `CUSTOMER_ADMIN` answers a confirmed
   * discrepancy. `PROCEED` is T-16 (RECEIVED with a deviation flag); `REPLACE` records the
   * decision and issues one top-up package for the replacement sample (no transition; the lab
   * then records it, T-17); `CANCEL` is T-27 with per-line refunds, which wait for the refunds
   * work, so it answers 409 for now. The booking is read in the caller's scope first: out of scope
   * is 404, a requester's colleague's booking 403.
   */
  async decideHold(
    actor: CurrentActor,
    bookingId: string,
    ifMatch: number,
    body: { decision: 'PROCEED' | 'REPLACE' | 'CANCEL'; notes?: string },
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    const role = this.assertHoldDecider(actor);
    const read = await this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      if (body.decision === 'CANCEL') {
        throw new BookingError('INVALID_STATE_TRANSITION', {
          detail: 'Cancelling a booking on hold is not available yet. Choose proceed or replace.',
          meta: { currentState: detail.common.status },
        });
      }
      if (body.decision === 'PROCEED') {
        await this.engine.transition(tx, {
          bookingId,
          transitionId: 'T-16',
          actor: {
            kind: 'USER',
            userId: actor.userId,
            role,
            ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
            ...(actor.orgId !== null && { orgId: actor.orgId }),
          },
          expectedLockVersion: ifMatch,
          input: body.notes === undefined ? {} : { deviationNotes: body.notes },
          requestContext: requestContextOf(meta),
        });
      } else {
        await recordHoldReplacement(
          tx,
          { signer: this.signer, clock: this.clock, timers: this.timers, audit: this.audit },
          {
            bookingId,
            expectedLockVersion: ifMatch,
            actor: {
              userId: actor.userId,
              role,
              ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
              ...(actor.orgId !== null && { orgId: actor.orgId }),
            },
            ...(body.notes !== undefined && { notes: body.notes }),
            ...(meta.requestId !== undefined && { requestId: meta.requestId }),
          },
        );
      }
      return this.readView(tx, actor, bookingId);
    });
    return {
      body: toBookingViewBody(read.detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact: null,
      }),
      lockVersion: read.detail.common.lockVersion,
    };
  }

  /**
   * Who decides on a request: a `LAB_CHECKER` of a lab. Checked before the request is read, so a
   * role that holds `booking.decide` only conditionally (`PLATFORM_OPS`) is 403 whatever it sends.
   */
  assertDecider(actor: CurrentActor): void {
    if (actor.orgType !== 'LAB' || !actor.roles.includes('LAB_CHECKER')) {
      throw new DomainError('FORBIDDEN', {
        detail: "Only a Checker of the booking's site decides on a request.",
      });
    }
  }

  /**
   * The lab's decision on a request (I3-LAB-01): T-03 accept, T-04 counter, T-05 reject, through
   * the booking engine. Who: a `LAB_CHECKER` assigned to the booking's site. The route needs
   * `booking.decide`, which `PLATFORM_OPS` holds only to override an undecided request; Ops
   * cannot decide for a lab (OQ-24), so any role but `LAB_CHECKER` is 403 here. The booking is
   * looked up within the actor's organisation and sites first (404 otherwise, like an unknown id);
   * the engine then checks the state (409), `If-Match` (412) and the site of the Checker. The
   * answer is the lab's view of the booking after the decision, from the same transaction.
   */
  async decide(
    actor: CurrentActor,
    command:
      | { transitionId: 'T-03' }
      | { transitionId: 'T-05'; reasonCode: string; notes: string }
      | ({ transitionId: 'T-04' } & CounterOfferInput),
    bookingId: string,
    ifMatch: number,
    meta: RequestMeta,
  ): Promise<{ body: BookingViewBody; lockVersion: number }> {
    this.assertDecider(actor);
    const read = await this.scope.run(actor, async (tx) => {
      // 404 before anything else when the booking is out of the Checker's organisation or sites.
      await getBookingDetail(tx, actor, bookingId);
      let input: Record<string, unknown> = {};
      if (command.transitionId === 'T-05') {
        const nodeId = await rejectionReasonNodeId(tx, command.reasonCode);
        if (nodeId === null) {
          throw new BookingError('VALIDATION_FAILED', {
            detail: 'Some fields are missing or not valid.',
            errors: [
              {
                path: 'reasonCode',
                code: 'INVALID_VALUE',
                message: 'An active rejection reason code.',
              },
            ],
          });
        }
        input = { rejectionReasonNodeId: nodeId, rejectionNotes: command.notes };
      } else if (command.transitionId === 'T-04') {
        input = {
          ...(command.proposedSlotId !== undefined && { proposedSlotId: command.proposedSlotId }),
          ...(command.perLineQuantity !== undefined && {
            perLineQuantity: command.perLineQuantity,
          }),
          message: command.message,
        };
      }
      await this.engine.transition(tx, {
        bookingId,
        transitionId: command.transitionId,
        actor: {
          kind: 'USER',
          userId: actor.userId,
          role: 'LAB_CHECKER',
          ...(actor.membershipId !== null && { membershipId: actor.membershipId }),
          ...(actor.orgId !== null && { orgId: actor.orgId }),
          labSiteIds: actor.siteIds,
        },
        expectedLockVersion: ifMatch,
        input,
        requestContext: requestContextOf(meta),
      });
      return this.readView(tx, actor, bookingId);
    });
    return {
      body: toBookingViewBody(read.detail, {
        holdCase: read.holdCase,
        ownRating: read.ownRating,
        labContact: null,
      }),
      lockVersion: read.detail.common.lockVersion,
    };
  }
}
