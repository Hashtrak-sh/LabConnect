import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { formatEtag, parseIfMatch } from '../../common/etag.js';
import { Idempotent } from '../../common/idempotency.interceptor.js';
import { requestMeta } from '../identity/auth.controller.js';
import { Authorised } from '../identity/authorised.decorator.js';
import { CurrentActor } from '../identity/current-actor.js';
import {
  parseEmptyBody,
  parseReportReturn,
  parseReportUploadRequest,
  parseReportVersionCreate,
  requireId,
} from './reports.dto.js';
import {
  type FileUploadUrlBody,
  type ReportDownloadUrlBody,
  type ReportVersionBody,
  type ReportViewBody,
  ReportsService,
  toReportVersionBody,
} from './reports.service.js';

/**
 * Reports (API_CONTRACTS.md §8, `paths/reports.yaml`, I5-LAB-04). Not built yet: amendments,
 * share links (`createReportShareLink`, `revokeReportShareLink`) and public verification.
 */
@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** `createReportUploadUrl`: a 15-minute PUT into quarantine. */
  @Post('bookings/:id/report-versions/upload-url')
  @HttpCode(201)
  @Authorised({ permission: 'report.submit' })
  @Idempotent()
  async uploadUrl(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FileUploadUrlBody> {
    this.reports.assertMaker(actor);
    const bookingId = requireId(id, 'booking');
    const result = await this.reports.uploadUrl(actor, bookingId, parseReportUploadRequest(body));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  /** `createReportVersion`: a DRAFT; the `ETag` is the version's. */
  @Post('bookings/:id/report-versions')
  @HttpCode(201)
  @Authorised({ permission: 'report.submit' })
  @Idempotent()
  async create(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVersionBody> {
    this.reports.assertMaker(actor);
    const bookingId = requireId(id, 'booking');
    const input = parseReportVersionCreate(body);
    return this.answer(
      response,
      await this.reports.create(actor, bookingId, input, requestMeta(request)),
    );
  }

  /** `getBookingReport`: the view of the caller's party. */
  @Get('bookings/:id/report')
  @Authorised({ noPermissionRequired: true })
  async view(
    @Param('id') id: string,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportViewBody> {
    const result = await this.reports.view(actor, requireId(id, 'booking'));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  /** `submitReportVersion` (T-19): the version's Maker. */
  @Post('report-versions/:id/submit')
  @HttpCode(200)
  @Authorised({ permission: 'report.submit' })
  @Idempotent()
  async submit(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVersionBody> {
    this.reports.assertMaker(actor);
    const versionId = requireId(id, 'report version');
    const version = parseIfMatch(ifMatch);
    parseEmptyBody(body);
    return this.answer(
      response,
      await this.reports.decide(
        actor,
        versionId,
        version,
        { transitionId: 'T-19' },
        requestMeta(request),
      ),
    );
  }

  /** `returnReportVersion` (T-20): a Checker who is not the Maker, with comments. */
  @Post('report-versions/:id/return')
  @HttpCode(200)
  @Authorised({ permission: 'report.publish' })
  @Idempotent()
  async returnVersion(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVersionBody> {
    this.reports.assertChecker(actor);
    const versionId = requireId(id, 'report version');
    const version = parseIfMatch(ifMatch);
    const { comments } = parseReportReturn(body);
    return this.answer(
      response,
      await this.reports.decide(
        actor,
        versionId,
        version,
        { transitionId: 'T-20', comments },
        requestMeta(request),
      ),
    );
  }

  /** `publishReportVersion` (T-21): a Checker who is not the Maker, with MFA in the last 5 minutes. */
  @Post('report-versions/:id/publish')
  @HttpCode(200)
  @Authorised({ permission: 'report.publish', stepUp: true })
  @Idempotent()
  async publish(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVersionBody> {
    this.reports.assertChecker(actor);
    const versionId = requireId(id, 'report version');
    const version = parseIfMatch(ifMatch);
    parseEmptyBody(body);
    return this.answer(
      response,
      await this.reports.decide(
        actor,
        versionId,
        version,
        { transitionId: 'T-21' },
        requestMeta(request),
      ),
    );
  }

  /** `createReportDownloadUrl`: logged; the stamped copy for the customer. */
  @Post('report-versions/:id/download-url')
  @HttpCode(200)
  @Authorised({ permission: 'report.download' })
  @Idempotent()
  async downloadUrl(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: CurrentActor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportDownloadUrlBody> {
    const versionId = requireId(id, 'report version');
    parseEmptyBody(body);
    const result = await this.reports.downloadUrl(actor, versionId, requestMeta(request));
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  private answer(
    response: Response,
    version: Parameters<typeof toReportVersionBody>[0],
  ): ReportVersionBody {
    response.setHeader('ETag', formatEtag(version.lockVersion));
    response.setHeader('Cache-Control', 'no-store');
    return toReportVersionBody(version);
  }
}
