import { type Prisma, uuidv7 } from '@labconnect/database';
import { bookingAggregate } from '../booking/default-effects.js';
import { BookingError } from '../booking/errors.js';
import { AUDIT_ACTIONS, type AuditActor, type AuditService } from '../platform/audit.js';
import type { Clock } from '../platform/clock.js';
import type { TimerService } from '../platform/timers.js';
import { insertPackage } from './handover.js';
import { activeQrKey, packageQrPayload, type QrMacSigner } from './qr.js';

/**
 * The customer's `REPLACE` decision on a booking on hold (`decideBookingHold`, EC-25, EC-34): no
 * booking transition. The hold case is decided `REPLACE` and stays until the lab records the
 * replacement (T-17 closes it). One top-up package is issued at once, with a signed QR, a short
 * code and a `QR_ISSUED` custody event, so the customer can print its label from the handover
 * page and the Maker can scan it; how many top-up packages a replacement may need is OQ-275 (one
 * for now). The hold window's timer stops: the customer has decided (BR-047 escalates only an
 * undecided hold). The booking's `lock_version` grows, because what the booking shows changed.
 *
 * The caller has checked that the actor may decide on this booking (the owner or a
 * `CUSTOMER_ADMIN`, `hold.decide`) and passes the `If-Match` version.
 */
export async function recordHoldReplacement(
  tx: Prisma.TransactionClient,
  deps: { signer: QrMacSigner; clock: Clock; timers: TimerService; audit: AuditService },
  input: {
    bookingId: string;
    expectedLockVersion: number;
    actor: AuditActor;
    notes?: string;
    requestId?: string;
  },
): Promise<{ holdCaseId: string; packageId: string }> {
  const now = deps.clock.now();
  const bookings = await tx.$queryRaw<
    {
      id: string;
      booking_no: string;
      status: string;
      lock_version: number;
      customer_org_id: string;
      lab_org_id: string;
      lab_site_id: string;
      frozen_at: Date | null;
    }[]
  >`
    SELECT id::text AS id, booking_no, status::text AS status, lock_version,
           customer_org_id::text AS customer_org_id, lab_org_id::text AS lab_org_id,
           lab_site_id::text AS lab_site_id, frozen_at
      FROM booking WHERE id = ${input.bookingId}::uuid FOR UPDATE`;
  const booking = bookings[0];
  if (booking === undefined) throw new BookingError('NOT_FOUND', { detail: 'No such booking.' });
  const holds = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM hold_case
     WHERE booking_id = ${booking.id}::uuid AND status IN ('OPEN', 'ESCALATED')
     FOR UPDATE`;
  const hold = holds[0];
  if (booking.status !== 'ON_HOLD' || hold === undefined) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'This booking has no hold waiting for your decision.',
      meta: { currentState: booking.status },
    });
  }
  // EC-01: a frozen booking takes only cancellations and Ops actions, as in the engine.
  if (booking.frozen_at !== null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The booking is frozen.',
      meta: { currentState: booking.status, frozen: true },
    });
  }
  if (booking.lock_version !== input.expectedLockVersion) {
    throw new BookingError('CONCURRENT_MODIFICATION', {
      detail: 'The booking changed since it was read.',
    });
  }

  await tx.holdCase.update({
    where: { id: hold.id },
    data: {
      customerDecision: 'REPLACE',
      decidedByUserId: input.actor.userId,
      decidedAt: now,
      status: 'DECIDED',
      lockVersion: { increment: 1 },
    },
  });

  const seq = await tx.package.aggregate({
    where: { bookingId: booking.id },
    _max: { seqNo: true },
  });
  const seqNo = (seq._max.seqNo ?? 0) + 1;
  const key = await activeQrKey(tx, 'PACKAGE');
  const qrPayload = await packageQrPayload(deps.signer, key, {
    bookingNo: booking.booking_no,
    seqNo,
    totalPackages: seqNo,
    labelVersion: 1,
  });
  const packageId = await insertPackage(tx, {
    bookingId: booking.id,
    customerOrgId: booking.customer_org_id,
    labOrgId: booking.lab_org_id,
    seqNo,
    totalPackages: seqNo,
    qrPayload,
    keyId: key.keyId,
    now,
    isTopUp: true,
  });
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, package_id, event_type, actor_user_id,
       lab_site_id, details, server_received_at, created_by_user_id)
    VALUES (${uuidv7(now.getTime())}::uuid, ${booking.id}::uuid,
            ${booking.customer_org_id}::uuid, ${booking.lab_org_id}::uuid, ${packageId}::uuid,
            'QR_ISSUED', ${input.actor.userId}::uuid, ${booking.lab_site_id}::uuid,
            ${JSON.stringify({ seqNo, totalPackages: seqNo, labelVersion: 1, isTopUp: true, holdCaseId: hold.id })}::jsonb,
            ${now}, ${input.actor.userId}::uuid)`;

  await deps.timers.cancelForAggregate(tx, bookingAggregate(booking.id), ['HOLD_DECISION_DUE']);
  await tx.$executeRaw`
    UPDATE booking SET lock_version = lock_version + 1 WHERE id = ${booking.id}::uuid`;
  await deps.audit.record(tx, {
    actor: input.actor,
    action: AUDIT_ACTIONS.HOLD_DECIDE,
    entityType: 'hold_case',
    entityId: hold.id,
    after: { decision: 'REPLACE', topUpPackageId: packageId },
    ...(input.notes === undefined ? {} : { reason: input.notes }),
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  });
  return { holdCaseId: hold.id, packageId };
}
