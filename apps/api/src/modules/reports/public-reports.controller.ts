import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  type Clock,
  TenantScope,
  userAgentFamily,
  type VerificationView,
  verifyReportCode,
} from '@labconnect/core';
import type { Request, Response } from 'express';
import { DomainError } from '../../common/domain-error.js';
import { IdentityRuntime } from '../identity/identity.runtime.js';
import { CLOCK } from '../platform/platform.providers.js';

type ReportVerificationBody = components['schemas']['ReportVerification'];

const CODE = /^[0-9A-HJKMNP-TV-Z]{16}$/;

/** Why the system context is opened: a verification reads any lab's released report. */
export const VERIFY_REASON =
  'reports: public verification of a report code (any lab), and its verification_event';

export function toVerificationBody(view: VerificationView): ReportVerificationBody {
  return {
    result: view.result,
    report:
      view.report === null
        ? null
        : {
            ...view.report,
            supersededBy:
              view.report.supersededBy === null
                ? null
                : {
                    versionNo: view.report.supersededBy.versionNo,
                    releasedAt: view.report.supersededBy.releasedAt.toISOString(),
                  },
          },
  };
}

/**
 * `verifyReport` (`/v1/public/verify/{verificationCode}`, I5-SHR-02): no authentication. An
 * unknown code, or one of a version not released, is a 200 with "NOT_FOUND". The visitor's IP is
 * kept only as a daily-salted hash. The 30-a-minute limit per IP waits for the shared limiter
 * (OQ-88), as the public search does.
 */
@Controller('public/verify')
export class PublicReportsController {
  constructor(
    private readonly scope: TenantScope,
    private readonly identity: IdentityRuntime,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get(':verificationCode')
  async verify(
    @Param('verificationCode') code: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVerificationBody> {
    if (!CODE.test(code)) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'This is not a verification code.',
        errors: [{ path: 'verificationCode', code: 'INVALID_VALUE', message: '16 characters.' }],
      });
    }
    const day = this.clock.now().toISOString().slice(0, 10);
    const ipHash = this.identity.hasher.verifierIp(request.ip ?? '', day);
    const view = await this.scope.runAsSystem(VERIFY_REASON, (tx) =>
      verifyReportCode(
        tx,
        { clock: this.clock },
        {
          verificationCode: code,
          ipHash,
          userAgentFamily: userAgentFamily(request.headers['user-agent']),
        },
      ),
    );
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Robots-Tag', 'noindex');
    return toVerificationBody(view);
  }
}
