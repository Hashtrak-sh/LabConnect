import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { formatEtag, parseIfMatch } from '../../common/etag.js';
import { Idempotent } from '../../common/idempotency.interceptor.js';
import type { BookingViewBody } from '../booking/booking-view.js';
import { requestMeta } from '../identity/auth.controller.js';
import { Authorised } from '../identity/authorised.decorator.js';
import { CurrentActor } from '../identity/current-actor.js';
import {
  parseDispatch,
  parseIntake,
  parseIntakeConsent,
  parsePhotoUploadRequest,
  requireId,
} from './custody.dto.js';
import {
  CustodyService,
  type FileUploadUrlBody,
  type IntakeBody,
  type IntakeListBody,
} from './custody.service.js';

/**
 * How the sample travels and what the lab finds (`paths/custody.yaml`): the customer's dispatch,
 * the lab's intake and the customer's answer to a deviation. Each write needs its permission; the
 * booking read then narrows it to the caller's own bookings or sites.
 */
@Controller('bookings/:id')
export class CustodyController {
  constructor(private readonly custody: CustodyService) {}

  /** `recordBookingDispatch` (T-12 for a courier). */
  @Post('dispatch')
  @HttpCode(200)
  @Authorised({ permission: 'dispatch.record' })
  @Idempotent()
  async recordDispatch(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BookingViewBody> {
    this.custody.assertCustomer(actor);
    const bookingId = requireId(id, 'booking');
    const version = parseIfMatch(ifMatch);
    const input = parseDispatch(body);
    const meta = requestMeta(request);
    const result = await this.custody.recordDispatch(actor, bookingId, version, input, meta);
    response.setHeader('ETag', formatEtag(result.lockVersion));
    response.setHeader('Cache-Control', 'no-store');
    return result.body;
  }

  /** `createDispatchPhotoUploadUrl`: a 15-minute PUT into quarantine. */
  @Post('dispatch/photo/upload-url')
  @HttpCode(201)
  @Authorised({ permission: 'dispatch.record' })
  @Idempotent()
  async dispatchPhotoUploadUrl(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FileUploadUrlBody> {
    this.custody.assertCustomer(actor);
    const bookingId = requireId(id, 'booking');
    const input = parsePhotoUploadRequest(body);
    response.setHeader('Cache-Control', 'no-store');
    return this.custody.photoUploadUrl(actor, bookingId, 'DISPATCH_PHOTO', input);
  }

  /** `createIntakePhotoUploadUrl`: a 15-minute PUT into quarantine. */
  @Post('intake/photos/upload-url')
  @HttpCode(201)
  @Authorised({ permission: 'intake.record' })
  @Idempotent()
  async intakePhotoUploadUrl(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FileUploadUrlBody> {
    this.custody.assertLabUser(actor);
    const bookingId = requireId(id, 'booking');
    const input = parsePhotoUploadRequest(body);
    response.setHeader('Cache-Control', 'no-store');
    return this.custody.photoUploadUrl(actor, bookingId, 'INTAKE_PHOTO', input);
  }

  /** `listBookingIntakes`: newest first, for both parties. */
  @Get('intakes')
  @Authorised({ anyPermission: ['dispatch.record', 'intake.record'] })
  async listIntakes(
    @Param('id') id: string,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IntakeListBody> {
    const body = await this.custody.listIntakes(actor, requireId(id, 'booking'));
    response.setHeader('Cache-Control', 'no-store');
    return body;
  }

  /** `recordIntake`: ACCEPTED (T-13), AWAITING_CONSENT (T-14) or REJECTED (T-15). */
  @Post('intake')
  @HttpCode(201)
  @Authorised({ permission: 'intake.record' })
  @Idempotent()
  async recordIntake(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IntakeBody> {
    this.custody.assertLabUser(actor);
    const bookingId = requireId(id, 'booking');
    const version = parseIfMatch(ifMatch);
    const input = parseIntake(body);
    const meta = requestMeta(request);
    const result = await this.custody.recordIntake(actor, bookingId, version, input, meta);
    response.setHeader('ETag', formatEtag(result.lockVersion));
    response.setHeader('Cache-Control', 'no-store');
    return result.body;
  }

  /** `decideIntakeDeviation`: PROCEED (T-16), REPLACE (T-17), CANCEL (not built yet). */
  @Post('intake/consent')
  @HttpCode(200)
  @Authorised({ permission: 'intake.consent' })
  @Idempotent()
  async decideDeviation(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BookingViewBody> {
    this.custody.assertCustomer(actor);
    const bookingId = requireId(id, 'booking');
    const version = parseIfMatch(ifMatch);
    const input = parseIntakeConsent(body);
    const meta = requestMeta(request);
    const result = await this.custody.decideDeviation(actor, bookingId, version, input, meta);
    response.setHeader('ETag', formatEtag(result.lockVersion));
    response.setHeader('Cache-Control', 'no-store');
    return result.body;
  }
}
