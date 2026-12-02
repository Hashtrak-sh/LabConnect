import { Controller, Get, Param, Res } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import { TenantScope, type VerificationView, verifyReportCode } from '@labconnect/core';
import { normaliseUlr } from '@labconnect/shared';
import type { Response } from 'express';
import { DomainError } from '../../common/domain-error.js';

type ReportVerificationBody = components['schemas']['ReportVerification'];

const CODE = /^[0-9A-Za-z/-]{4,40}$/;

/** Why the system context is opened: a verification reads any lab's released report. */
export const VERIFY_REASON = 'reports: public verification of a report (any lab)';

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
 * `verifyReport` (`/v1/public/verify/{code}`, H-04): no authentication. The code is the ULR
 * printed on the report or the one in its QR. An unknown one, or one of a version not released,
 * is a 200 with "NOT_FOUND". The 30-a-minute limit per IP waits for the shared limiter
 * (OQ-88), as the public search does.
 */
@Controller('public/verify')
export class PublicReportsController {
  constructor(private readonly scope: TenantScope) {}

  @Get(':code')
  async verify(
    @Param('code') code: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportVerificationBody> {
    if (!CODE.test(code)) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'This is not a ULR or a verification code.',
        errors: [{ path: 'code', code: 'INVALID_VALUE', message: 'A ULR or a code.' }],
      });
    }
    const view = await this.scope.runAsSystem(VERIFY_REASON, (tx) =>
      verifyReportCode(tx, { code: normaliseUlr(code) ?? code }),
    );
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Robots-Tag', 'noindex');
    return toVerificationBody(view);
  }
}
