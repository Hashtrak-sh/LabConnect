import { Controller, Get, Param, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { DomainError } from '../../common/domain-error.js';
import { Authorised } from '../identity/authorised.decorator.js';
import { CurrentActor } from '../identity/current-actor.js';
import { requireBookingId } from './bookings.dto.js';
import { type BookingHandoverBody, HandoverService } from './handover.service.js';
import type { SlipFormat } from './slips-pdf.js';

const FORMATS = new Set<string>(['A4', 'THERMAL_50x25']);

/**
 * The delivery of a paid booking (F-01, F-04, `paths/bookings.yaml`): `getBookingHandover` and
 * `getBookingSlips`. Who: `handover.view`, and for the slips the parties that handle the sample
 * (`dispatch.record`, `intake.record`, ROLES_AND_PERMISSIONS §2); a
 * requester only on their own booking, a lab member only at the booking's site.
 */
@Controller('bookings')
export class HandoverController {
  constructor(private readonly handover: HandoverService) {}

  @Get(':id/handover')
  @Authorised({ permission: 'handover.view' })
  async getBookingHandover(
    @Param('id') id: string,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BookingHandoverBody> {
    const body = await this.handover.handover(actor, requireBookingId(id));
    response.setHeader('Cache-Control', 'no-store');
    return body;
  }

  @Get(':id/slips.pdf')
  @Authorised({ anyPermission: ['dispatch.record', 'intake.record'] })
  async getBookingSlips(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @CurrentActor() actor: CurrentActor,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const bookingId = requireBookingId(id);
    const format = parseFormat(query);
    const { bookingNo, pdf } = await this.handover.slips(actor, bookingId, format);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="slips-${bookingNo}.pdf"`);
    response.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(pdf));
  }
}

function parseFormat(query: Record<string, unknown>): SlipFormat {
  const issues = Object.keys(query)
    .filter((field) => field !== 'format')
    .map((path) => ({ path, code: 'UNKNOWN_FIELD', message: 'This parameter is not allowed.' }));
  const format = query.format ?? 'A4';
  if (typeof format !== 'string' || !FORMATS.has(format)) {
    issues.push({ path: 'format', code: 'INVALID_VALUE', message: 'A4 or THERMAL_50x25.' });
  }
  if (issues.length > 0) {
    throw new DomainError('VALIDATION_FAILED', {
      detail: 'Some parameters are not valid.',
      errors: issues,
    });
  }
  return format as SlipFormat;
}
