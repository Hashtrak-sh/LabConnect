import { Module } from '@nestjs/common';
import {
  AuditService,
  type BookingEngine,
  type Clock,
  ConfigParameters,
  createBookingEngine,
  LocalHmacQrSigner,
  OutboxService,
  type QrMacSigner,
  TimerService,
} from '@labconnect/core';
import { IdentityModule } from '../identity/identity.module.js';
import { CLOCK } from '../platform/platform.providers.js';
import { PlatformModule } from '../platform/platform.module.js';
import { BookingsController } from './bookings.controller.js';
import { LabInboxController } from './lab-inbox.controller.js';
import { SubmissionController } from './submission.controller.js';
import { SubmissionService } from './submission.service.js';
import { BookingsService } from './bookings.service.js';

import { BOOKING_ENGINE, QR_SIGNER } from './booking-engine.token.js';
import { HandoverController } from './handover.controller.js';
import { HandoverService } from './handover.service.js';

export { BOOKING_ENGINE, QR_SIGNER };

/**
 * Bookings, HTTP side (ADR-020, I3-SHR-01). It owns the process's booking engine, built with the
 * same registry as the worker's (`createBookingEngine`), so a transition runs the same guards and
 * effects whichever process fires it; payments takes it from here. The routes are the
 * reads (`listBookings`, `getBooking`), the lab's decisions (`BookingsController`) and the lab
 * inbox (`LabInboxController`).
 */
@Module({
  // IdentityModule exports TenantScope, the API's only door to the database (P3-04).
  imports: [PlatformModule, IdentityModule],
  controllers: [SubmissionController, BookingsController, LabInboxController, HandoverController],
  providers: [
    // The local signer until the KMS adapter exists (OQ-274); it reads its key on first use.
    { provide: QR_SIGNER, useFactory: (): QrMacSigner => new LocalHmacQrSigner(process.env) },
    {
      provide: BOOKING_ENGINE,
      useFactory: (
        clock: Clock,
        audit: AuditService,
        outbox: OutboxService,
        timers: TimerService,
        config: ConfigParameters,
        qrSigner: QrMacSigner,
      ): BookingEngine =>
        createBookingEngine({ clock, audit, outbox, timers, config }, { qrSigner }),
      inject: [CLOCK, AuditService, OutboxService, TimerService, ConfigParameters, QR_SIGNER],
    },
    BookingsService,
    HandoverService,
    SubmissionService,
  ],
  exports: [BOOKING_ENGINE, QR_SIGNER],
})
export class BookingModule {}
