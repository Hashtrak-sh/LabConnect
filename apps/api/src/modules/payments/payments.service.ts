import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type CurrentActor,
  FakePaymentGateway,
  findCustomerPaymentAttempt,
  gatewayEventRowId,
  getBookingDetail,
  listBookingPaymentAttempts,
  PaymentsRuntime,
  requesterCanPay,
  TenantScope,
} from '@labconnect/core';
import type { Prisma } from '@labconnect/database';
import type { RoleCode } from '@labconnect/shared';
import { DomainError } from '../../common/domain-error.js';
import {
  encodeCursor,
  type PaymentCheckoutBody,
  type PaymentOrderBody,
  type PaymentOrderListBody,
  toPaymentOrderBody,
} from './payments.dto.js';
import { PAYMENTS_ENV, type PaymentsEnv } from './payments.tokens.js';

/** Where the browser returns after a checkout when `PAYMENT_RETURN_URL` is not set (local only). */
const LOCAL_RETURN_URL = 'http://localhost:3000/payments/return';

/** The customer roles that see a booking's payments; `CUSTOMER_REQUESTER` only for their own bookings. */
const CUSTOMER_VIEW_ROLES: readonly RoleCode[] = [
  'CUSTOMER_ADMIN',
  'CUSTOMER_FINANCE',
  'CUSTOMER_REQUESTER',
];

/**
 * The customer payment operations (I4-CUS-01, `paths/payments.yaml`) over the payments core
 * (`@labconnect/core` `payments/`): start a payment, list the attempts, the return-page status and
 * the non-production fake checkout. Nothing here marks a booking paid: only a verified capture
 * does, through the intake and T-09 (then T-11).
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('Payments');

  constructor(
    private readonly scope: TenantScope,
    @Inject(PaymentsRuntime) private readonly payments: PaymentsRuntime,
    @Inject(PAYMENTS_ENV) private readonly env: PaymentsEnv,
  ) {}

  /**
   * Who may pay (the `Pay` row, ROLES_AND_PERMISSIONS §2): `CUSTOMER_ADMIN`, `CUSTOMER_FINANCE`,
   * and a `CUSTOMER_REQUESTER` on their own booking when `requester_can_pay` is on. Ops never
   * (note 1). Checked in the caller's transaction after the booking read.
   */
  private async assertMayPay(
    tx: Prisma.TransactionClient,
    actor: CurrentActor,
    booking: { customerOrgId: string; requesterUserId: string },
  ): Promise<void> {
    if (actor.orgType !== 'CUSTOMER') {
      throw new DomainError('FORBIDDEN', { detail: 'Only the customer pays for a booking.' });
    }
    if (actor.roles.includes('CUSTOMER_ADMIN') || actor.roles.includes('CUSTOMER_FINANCE')) return;
    if (
      actor.roles.includes('CUSTOMER_REQUESTER') &&
      booking.requesterUserId === actor.userId &&
      (await requesterCanPay(tx, booking.customerOrgId))
    ) {
      return;
    }
    throw new DomainError('FORBIDDEN', {
      detail: 'Your role may not pay for this booking.',
    });
  }

  /** `createPaymentOrder`: the attempt (phase 1), then the gateway's checkout (phase 2). */
  async create(
    actor: CurrentActor,
    bookingId: string,
    idempotencyKey: string,
  ): Promise<PaymentCheckoutBody> {
    if (actor.orgType !== 'CUSTOMER') {
      throw new DomainError('FORBIDDEN', { detail: 'Only the customer pays for a booking.' });
    }
    const service = this.payments.service;
    const created = await this.scope.run(actor, async (tx) => {
      const detail = await getBookingDetail(tx, actor, bookingId);
      await this.assertMayPay(tx, actor, {
        customerOrgId: detail.refs.customerOrgId,
        requesterUserId: detail.customer?.requester.userId ?? '',
      });
      const user = await tx.appUser.findFirst({
        where: { id: actor.userId },
        select: { fullName: true, email: true, phoneE164: true },
      });
      const result = await service.createAttempt(tx, {
        bookingId,
        idempotencyKey,
        initiatedByUserId: actor.userId,
      });
      return { result, user };
    });
    const { result, user } = created;
    // A repeat whose first answer was not stored (a 5xx releases the key): the checkout is not
    // stored either, so it cannot be handed out again. Say what happened, never "in progress".
    if (result.reused && result.attempt.status === 'FAILED') {
      throw new DomainError('GATEWAY_UNAVAILABLE', {
        detail:
          'The payment gateway did not start this payment. Try again with a new Idempotency-Key.',
      });
    }
    if (result.reused && result.attempt.status !== 'CREATED') {
      throw new DomainError('INVALID_STATE_TRANSITION', {
        detail: 'This payment was already started. Start a new one with a new Idempotency-Key.',
        meta: { currentState: result.attempt.status },
      });
    }
    const opened = await this.scope.run(actor, (tx) =>
      service.openCheckout(tx, {
        paymentOrderId: result.attempt.id,
        userId: actor.userId,
        customer: {
          name: user?.fullName ?? '',
          email: user?.email ?? '',
          ...(user?.phoneE164 ? { phone: user.phoneE164 } : {}),
        },
        returnUrl: this.returnUrl(),
      }),
    );
    if (opened.kind === 'UNAVAILABLE') {
      throw new DomainError('GATEWAY_UNAVAILABLE', {
        detail: 'The payment gateway did not start the payment. Try again.',
      });
    }
    return {
      paymentOrder: toPaymentOrderBody(opened.attempt),
      gatewayCheckout: (opened.checkout ?? {}) as PaymentCheckoutBody['gatewayCheckout'],
    };
  }

  /**
   * `listPaymentOrders`: the customer organisation (a requester for their own bookings), a
   * `LAB_CHECKER` of the site, `PLATFORM_OPS` and `PLATFORM_FINANCE`.
   */
  async list(
    actor: CurrentActor,
    bookingId: string,
    page: { limit: number; beforeAttemptNo?: number },
  ): Promise<PaymentOrderListBody> {
    const read = async (tx: Prisma.TransactionClient) =>
      listBookingPaymentAttempts(tx, bookingId, page);
    let result;
    if (actor.isPlatform) {
      if (!actor.roles.includes('PLATFORM_OPS') && !actor.roles.includes('PLATFORM_FINANCE')) {
        throw new DomainError('FORBIDDEN', { detail: 'Your role may not see payments.' });
      }
      result = await this.scope.runAsSystem('payments: platform list of a booking', async (tx) => {
        const found = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM booking WHERE id = ${bookingId}::uuid`;
        if (found.length === 0) throw new DomainError('NOT_FOUND');
        return read(tx);
      });
    } else {
      const allowed =
        (actor.orgType === 'CUSTOMER' &&
          CUSTOMER_VIEW_ROLES.some((r) => actor.roles.includes(r))) ||
        (actor.orgType === 'LAB' && actor.roles.includes('LAB_CHECKER'));
      if (!allowed) {
        throw new DomainError('FORBIDDEN', { detail: 'Your role may not see payments.' });
      }
      result = await this.scope.run(actor, async (tx) => {
        await getBookingDetail(tx, actor, bookingId);
        return read(tx);
      });
    }
    return {
      data: result.attempts.map(toPaymentOrderBody),
      page: {
        nextCursor:
          result.nextBeforeAttemptNo === null ? null : encodeCursor(result.nextBeforeAttemptNo),
        limit: page.limit,
      },
    };
  }

  /** `getPaymentReturnStatus`: read-only, the order as it stands. */
  async returnStatus(actor: CurrentActor, orderId: string): Promise<PaymentOrderBody> {
    if (actor.orgType !== 'CUSTOMER' || !CUSTOMER_VIEW_ROLES.some((r) => actor.roles.includes(r))) {
      throw new DomainError('FORBIDDEN', {
        detail: 'Only the customer of the booking reads its payment status.',
      });
    }
    const found = await this.scope.run(actor, (tx) => findCustomerPaymentAttempt(tx, orderId));
    if (!found || found.customerOrgId !== actor.orgId) throw new DomainError('NOT_FOUND');
    const onlyRequester =
      !actor.roles.includes('CUSTOMER_ADMIN') && !actor.roles.includes('CUSTOMER_FINANCE');
    if (onlyRequester && found.requesterUserId !== actor.userId) {
      throw new DomainError('NOT_FOUND');
    }
    return toPaymentOrderBody(found.attempt);
  }

  /**
   * `setFakePaymentOutcome` (non-production): finishes the fake checkout, stores the signed
   * notification through the webhook intake, then processes it at once (the worker would pick it
   * up too; processing is idempotent). 404 unless the gateway is the fake one.
   */
  async fakeOutcome(
    actor: CurrentActor,
    orderId: string,
    outcome: 'CAPTURED' | 'FAILED',
  ): Promise<PaymentOrderBody> {
    if (this.payments.gatewayCode !== 'FAKE') throw new DomainError('NOT_FOUND');
    const gateway = this.payments.gateway;
    if (!(gateway instanceof FakePaymentGateway)) throw new DomainError('NOT_FOUND');
    if (actor.orgType !== 'CUSTOMER') throw new DomainError('NOT_FOUND');

    const found = await this.scope.run(actor, async (tx) => {
      const attempt = await findCustomerPaymentAttempt(tx, orderId);
      if (!attempt || attempt.initiatedByUserId !== actor.userId) return null;
      await this.assertMayPay(tx, actor, attempt);
      return attempt;
    });
    if (!found) throw new DomainError('NOT_FOUND');
    if (found.attempt.status !== 'PENDING' || found.gatewayOrderRef === null) {
      throw new DomainError('INVALID_STATE_TRANSITION', {
        detail: 'This payment is not waiting for its checkout.',
        meta: { currentState: found.attempt.status },
      });
    }
    // One event id per outcome: a retry after an unprocessed CAPTURED must not be read back as it.
    const eventId = `fake_out_${orderId}_${outcome}`;
    let note;
    try {
      note =
        outcome === 'CAPTURED'
          ? gateway.completePayment(found.gatewayOrderRef, { eventId })
          : gateway.failPayment(found.gatewayOrderRef, { eventId });
    } catch {
      // The fake keeps its checkouts in memory: an API restart loses them.
      throw new DomainError('INVALID_STATE_TRANSITION', {
        detail:
          'The fake checkout of this payment was lost (the API restarted). Start a new payment.',
        meta: { currentState: found.attempt.status },
      });
    }
    const service = this.payments.service;
    await this.scope.runAsSystem('payments: fake checkout notification intake', (tx) =>
      service.recordGatewayEvent(tx, { gateway: 'FAKE', headers: note.headers, body: note.body }),
    );
    try {
      await this.scope.runAsSystem(
        'payments: fake checkout notification processing',
        async (tx) => {
          const rowId = await gatewayEventRowId(tx, 'FAKE', eventId);
          if (rowId !== null) await service.processGatewayEvent(tx, rowId);
        },
      );
    } catch (error) {
      // Stored and RECEIVED: the worker retries it. Only the error's name is logged.
      this.logger.warn(
        `A fake checkout notification was stored but not processed (${error instanceof Error ? error.name : 'error'}).`,
      );
    }
    const after = await this.scope.run(actor, (tx) => findCustomerPaymentAttempt(tx, orderId));
    return toPaymentOrderBody((after ?? found).attempt);
  }

  private returnUrl(): string {
    const configured = this.env.PAYMENT_RETURN_URL?.trim();
    return configured !== undefined && configured !== '' ? configured : LOCAL_RETURN_URL;
  }
}
