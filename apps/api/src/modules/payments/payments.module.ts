import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import {
  AuditService,
  type BookingEngine,
  ConfigParameters,
  OutboxService,
  PaymentsRuntime,
  TimerService,
  type Clock,
} from '@labconnect/core';
import { BOOKING_ENGINE, BookingModule } from '../booking/booking.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { CLOCK } from '../platform/platform.providers.js';
import { PlatformModule } from '../platform/platform.module.js';
import { PaymentWebhookController } from './payment-webhook.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PAYMENTS_ENV, type PaymentsEnv } from './payments.tokens.js';

export { PAYMENTS_ENV, type PaymentsEnv };

/**
 * Payments, HTTP side (ADR-020): the gateway webhook intake and the customer operations
 * (`createPaymentOrder`, `listPaymentOrders`, `getPaymentReturnStatus`, the non-production
 * `setFakePaymentOutcome`; I4-CUS-01). The logic is in `@labconnect/core` (`payments/`); this
 * module wires it.
 *
 * It fails to start for a misconfigured gateway (anything but `fake`, or the fake in
 * production), and reads its secrets only when first used.
 */
@Module({
  // IdentityModule exports TenantScope, the API's only door to the database (P3-04).
  // BookingModule gives the process's one booking engine (the full transition registry).
  imports: [PlatformModule, IdentityModule, BookingModule],
  controllers: [PaymentWebhookController, PaymentsController],
  providers: [
    { provide: PAYMENTS_ENV, useFactory: (): PaymentsEnv => process.env },
    PaymentsService,
    {
      provide: PaymentsRuntime,
      useFactory: (
        env: PaymentsEnv,
        clock: Clock,
        audit: AuditService,
        outbox: OutboxService,
        timers: TimerService,
        config: ConfigParameters,
        engine: BookingEngine,
      ) => new PaymentsRuntime(env, { clock, audit, outbox, timers, config }, engine),
      inject: [
        PAYMENTS_ENV,
        CLOCK,
        AuditService,
        OutboxService,
        TimerService,
        ConfigParameters,
        BOOKING_ENGINE,
      ],
    },
  ],
  exports: [PaymentsRuntime],
})
export class PaymentsModule implements OnModuleInit {
  constructor(@Inject(PaymentsRuntime) private readonly runtime: PaymentsRuntime) {}

  onModuleInit(): void {
    this.runtime.validate();
  }
}
