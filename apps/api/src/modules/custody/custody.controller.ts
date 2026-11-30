import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { formatEtag, parseIfMatch } from '../../common/etag.js';
import { Idempotent } from '../../common/idempotency.interceptor.js';
import { requestMeta } from '../identity/auth.controller.js';
import { Authorised } from '../identity/authorised.decorator.js';
import { CurrentActor } from '../identity/current-actor.js';
import {
  parseCustodyScan,
  parsePhotoUploadRequest,
  parseReceiptApprove,
  parseReceiptDiscrepancy,
  parseReceiptRejectUnfit,
  parseReceiptSubmit,
  requireId,
} from './custody.dto.js';
import {
  type CustodyScanResultBody,
  CustodyService,
  type FileUploadUrlBody,
  type ReceiptRecordBody,
  type ReceiptRecordListBody,
  toReceiptRecordBody,
} from './custody.service.js';

/**
 * Custody and receipt at the lab counter (API_CONTRACTS.md §7, `paths/custody.yaml`, I5-LAB-01).
 * The offline batch sync, label reprints and their approval are not built yet.
 */
@Controller()
export class CustodyController {
  constructor(private readonly custody: CustodyService) {}

  /** `scanCustodyCode`: no transition; a custody event for every outcome. */
  @Post('custody/scan')
  @HttpCode(200)
  @Authorised({ permission: 'receipt.record' })
  @Idempotent()
  async scan(
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CustodyScanResultBody> {
    this.custody.assertMaker(actor);
    const result = await this.custody.scan(actor, parseCustodyScan(body));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  /** `createReceiptPhotoUploadUrl`: a 15-minute PUT into quarantine. */
  @Post('bookings/:id/receipts/photos/upload-url')
  @HttpCode(201)
  @Authorised({ permission: 'receipt.record' })
  @Idempotent()
  async photoUploadUrl(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FileUploadUrlBody> {
    this.custody.assertMaker(actor);
    const bookingId = requireId(id, 'booking');
    const result = await this.custody.photoUploadUrl(
      actor,
      bookingId,
      parsePhotoUploadRequest(body),
    );
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  /** `listBookingReceipts`: the lab's Maker and Checker (session-only, checked in the service). */
  @Get('bookings/:id/receipts')
  @Authorised({ noPermissionRequired: true })
  async list(
    @Param('id') id: string,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReceiptRecordListBody> {
    const result = await this.custody.list(actor, requireId(id, 'booking'));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  /** `submitReceipt` (T-13 / T-17): `If-Match` is the booking's version; the `ETag` the record's. */
  @Post('bookings/:id/receipts')
  @HttpCode(201)
  @Authorised({ permission: 'receipt.record' })
  @Idempotent()
  async submit(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReceiptRecordBody> {
    this.custody.assertMaker(actor);
    const bookingId = requireId(id, 'booking');
    const version = parseIfMatch(ifMatch);
    const input = parseReceiptSubmit(body);
    return this.answer(
      response,
      await this.custody.submit(actor, bookingId, version, input, requestMeta(request)),
    );
  }

  /** `approveReceipt` (T-14). */
  @Post('receipts/:id/approve')
  @HttpCode(200)
  @Authorised({ permission: 'receipt.approve' })
  @Idempotent()
  async approve(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReceiptRecordBody> {
    this.custody.assertChecker(actor);
    const recordId = requireId(id, 'receipt record');
    const version = parseIfMatch(ifMatch);
    const input = parseReceiptApprove(body);
    return this.answer(
      response,
      await this.custody.decide(
        actor,
        recordId,
        version,
        { transitionId: 'T-14', ...input },
        requestMeta(request),
      ),
    );
  }

  /** `confirmReceiptDiscrepancy` (T-15). */
  @Post('receipts/:id/confirm-discrepancy')
  @HttpCode(200)
  @Authorised({ permission: 'receipt.approve' })
  @Idempotent()
  async confirmDiscrepancy(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReceiptRecordBody> {
    this.custody.assertChecker(actor);
    const recordId = requireId(id, 'receipt record');
    const version = parseIfMatch(ifMatch);
    const input = parseReceiptDiscrepancy(body);
    return this.answer(
      response,
      await this.custody.decide(
        actor,
        recordId,
        version,
        { transitionId: 'T-15', ...input },
        requestMeta(request),
      ),
    );
  }

  /** `rejectUnfitSample` (T-28). The refund (BR-076) waits for the refunds work. */
  @Post('receipts/:id/reject-unfit')
  @HttpCode(200)
  @Authorised({ permission: 'receipt.approve' })
  @Idempotent()
  async rejectUnfit(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReceiptRecordBody> {
    this.custody.assertChecker(actor);
    const recordId = requireId(id, 'receipt record');
    const version = parseIfMatch(ifMatch);
    const input = parseReceiptRejectUnfit(body);
    return this.answer(
      response,
      await this.custody.decide(
        actor,
        recordId,
        version,
        { transitionId: 'T-28', ...input },
        requestMeta(request),
      ),
    );
  }

  private answer(
    response: Response,
    record: Parameters<typeof toReceiptRecordBody>[0],
  ): ReceiptRecordBody {
    response.setHeader('ETag', formatEtag(record.lockVersion));
    response.setHeader('Cache-Control', 'no-store');
    return toReceiptRecordBody(record);
  }
}
