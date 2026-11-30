import { registerDefaultBookingEffects } from './booking/default-effects.js';
import { BookingEngine } from './booking/engine.js';
import { registerCounterResponseRules } from './booking/counter-response.js';
import { registerLabDecisionRules } from './booking/lab-decisions.js';
import { registerTestingRules } from './booking/testing.js';
import { TransitionRegistry } from './booking/registry.js';
import type { BookingEngineServices } from './booking/types.js';
import { registerHandoverRules } from './custody/handover.js';
import type { QrMacSigner } from './custody/qr.js';
import { registerReceiptRules } from './custody/receipts.js';
import { registerPaymentBookingGuards } from './payments/booking-guards.js';
import { registerReportRules } from './reports/versions.js';

// The one place that decides what runs on each booking transition, for every process (the API
// and the worker). A transition behaves the same whichever process fires it: the API accepting a
// booking, the worker expiring it on a timer, the payments intake confirming it.
//
// It sits at the root of `packages/core`, outside the module folders, because it is wiring and
// not a module: the `booking` module must not import `payments` (MODULE_BOUNDARIES rule 3), so the
// guards and effects other modules give the engine are put together here. A module that adds a
// guard or an effect registers it in `createBookingTransitionRegistry`, and both apps get it.

/** What the rules of other modules need from the app. */
export interface BookingTransitionPorts {
  /** Signs the package QR codes of T-11 (custody). Without it T-11 fails, and with it the payment. */
  qrSigner?: QrMacSigner;
}

export function createBookingTransitionRegistry(
  ports: BookingTransitionPorts = {},
): TransitionRegistry {
  return registerReportRules(
    registerReceiptRules(
      registerHandoverRules(
        registerPaymentBookingGuards(
          registerCounterResponseRules(
            registerTestingRules(
              registerLabDecisionRules(registerDefaultBookingEffects(new TransitionRegistry())),
            ),
          ),
        ),
        { signer: ports.qrSigner },
      ),
    ),
  );
}

export function createBookingEngine(
  services: BookingEngineServices,
  ports: BookingTransitionPorts = {},
): BookingEngine {
  return new BookingEngine(services, createBookingTransitionRegistry(ports));
}
