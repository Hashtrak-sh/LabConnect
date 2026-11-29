import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '../../common/domain-error.js';
import { Idempotent } from '../../common/idempotency.interceptor.js';
import { Authorised } from '../identity/authorised.decorator.js';
import { CurrentActor } from '../identity/current-actor.js';
import {
  type PaymentCheckoutBody,
  type PaymentOrderBody,
  type PaymentOrderListBody,
  parseFakeOutcome,
  parsePaymentListQuery,
  requireUuid,
} from './payments.dto.js';
import { PaymentsService } from './payments.service.js';

/**
 * The customer payment operations (I4-CUS-01, `paths/payments.yaml`): `createPaymentOrder`,
 * `listPaymentOrders`, `getPaymentReturnStatus` and, with the fake gateway only,
 * `setFakePaymentOutcome`. The gateway callback is `PaymentWebhookController`.
 */
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** `createPaymentOrder`: 201 with the order and the opaque checkout. Needs `Idempotency-Key`. */
  @Post('bookings/:id/payments')
  @HttpCode(201)
  @Authorised({ permission: 'booking.pay' })
  @Idempotent()
  async createPaymentOrder(
    @Param('id') id: string,
    @Req() request: Request,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PaymentCheckoutBody> {
    const bookingId = requireUuid(id, 'id');
    // The idempotency interceptor has already refused a missing or malformed key.
    const key = request.header('idempotency-key') ?? '';
    const body = await this.payments.create(actor, bookingId, key);
    response.setHeader('Cache-Control', 'no-store');
    return body;
  }

  /** `listPaymentOrders`, newest first. */
  @Get('bookings/:id/payments')
  @Authorised({ noPermissionRequired: true })
  async listPaymentOrders(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PaymentOrderListBody> {
    const bookingId = requireUuid(id, 'id');
    const body = await this.payments.list(actor, bookingId, parsePaymentListQuery(query));
    response.setHeader('Cache-Control', 'no-store');
    return body;
  }

  /** `getPaymentReturnStatus`: read-only; never marks anything paid. */
  @Get('payments/return')
  @Authorised({ noPermissionRequired: true })
  async getPaymentReturnStatus(
    @Query() query: Record<string, unknown>,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PaymentOrderBody> {
    const extra = Object.keys(query).filter((field) => field !== 'orderRef');
    if (extra.length > 0) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some parameters are not valid.',
        errors: extra.map((path) => ({
          path,
          code: 'UNKNOWN_FIELD',
          message: 'This parameter is not allowed.',
        })),
      });
    }
    const orderId = requireUuid(query.orderRef, 'orderRef');
    const body = await this.payments.returnStatus(actor, orderId);
    response.setHeader('Cache-Control', 'no-store');
    return body;
  }

  /** `setFakePaymentOutcome`: the fake checkout page's answer. 404 unless the gateway is `FAKE`. */
  @Post('payment-orders/:id/fake-outcome')
  @HttpCode(200)
  @Authorised({ permission: 'booking.pay' })
  @Idempotent()
  async setFakePaymentOutcome(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PaymentOrderBody> {
    const orderId = requireUuid(id, 'id');
    const result = await this.payments.fakeOutcome(actor, orderId, parseFakeOutcome(body));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }
}
