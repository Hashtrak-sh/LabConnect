import { type DispatchMode, type Prisma, uuidv7 } from '@labconnect/database';
import type { RoleCode } from '@labconnect/shared';
import { bookingAggregate } from '../booking/default-effects.js';
import type { BookingEngine } from '../booking/engine.js';
import { BookingError } from '../booking/errors.js';
import { addMinutes } from '../booking/status-columns.js';
import type { BookingActor, BookingRequestContext } from '../booking/types.js';
import type { Clock } from '../platform/clock.js';
import { type ConfigParameters, configParsers } from '../platform/config-parameters.js';
import type { TimerService } from '../platform/timers.js';
import { ARRIVAL_GRACE_KEY } from './handover.js';

/**
 * How the customer sends the sample (specification F-02 to F-06, E23, E26, E30). The customer
 * confirms the sample count and the batch, then records the mode:
 *
 * - `COURIER` from HANDOVER_SET applies T-12 (SHIPPED); from SHIPPED it is a correction, which
 *   writes a new version and keeps the old one.
 * - `IN_PERSON` changes no state: the booking stays HANDOVER_SET until the lab checks the sample in.
 *
 * Either way the arrival watch moves to the expected arrival plus the grace.
 */

export interface DispatchInput {
  mode: DispatchMode;
  courierName: string | null;
  awbNo: string | null;
  dispatchedAt: Date;
  /** `YYYY-MM-DD`. */
  expectedArrival: string;
  confirmedSampleCount: number;
  confirmedBatchNo: string;
  photoFileId: string | null;
}

export interface DispatchView {
  id: string;
  versionNo: number;
  mode: DispatchMode;
  courierName: string | null;
  awbNo: string | null;
  dispatchedAt: Date;
  expectedArrival: string;
  confirmedSampleCount: number;
  confirmedBatchNo: string;
  photoFileId: string | null;
  createdAt: Date;
}

const invalid = (path: string, message: string) =>
  new BookingError('VALIDATION_FAILED', {
    detail: 'Some fields are missing or not valid.',
    errors: [{ path, code: 'INVALID_VALUE', message }],
  });

interface LockedBooking {
  id: string;
  requester_user_id: string;
  status: string;
  lock_version: number;
  frozen_at: Date | null;
  customer_org_id: string;
  lab_org_id: string;
  lab_site_id: string;
}

/**
 * `recordDispatch`. The caller has checked that the actor owns the booking or is a Customer Admin
 * (`dispatch.record`) and passes the `If-Match` version. Returns the new dispatch's id.
 */
export async function recordDispatch(
  tx: Prisma.TransactionClient,
  deps: {
    engine: BookingEngine;
    clock: Clock;
    timers: TimerService;
    config: ConfigParameters;
  },
  input: {
    bookingId: string;
    expectedLockVersion: number;
    actor: Extract<BookingActor, { kind: 'USER' }>;
    dispatch: DispatchInput;
    requestContext?: BookingRequestContext;
  },
): Promise<string> {
  const now = deps.clock.now();
  const { dispatch } = input;
  const rows = await tx.$queryRaw<LockedBooking[]>`
    SELECT id::text AS id, status::text AS status, lock_version, frozen_at,
           customer_org_id::text AS customer_org_id, lab_org_id::text AS lab_org_id,
           lab_site_id::text AS lab_site_id, requester_user_id::text AS requester_user_id
      FROM booking WHERE id = ${input.bookingId}::uuid FOR UPDATE`;
  const booking = rows[0];
  if (booking === undefined) throw new BookingError('NOT_FOUND', { detail: 'No such booking.' });
  // T-12 checks it too; an in-person dispatch and a correction are no transition.
  if (input.actor.role !== 'CUSTOMER_ADMIN' && booking.requester_user_id !== input.actor.userId) {
    throw new BookingError('FORBIDDEN', {
      detail: 'Only the person who placed the booking or a Customer Admin sends its samples.',
    });
  }
  const correction = booking.status === 'SHIPPED';
  if (
    (booking.status !== 'HANDOVER_SET' && !correction) ||
    (correction && dispatch.mode !== 'COURIER')
  ) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'Dispatch is recorded after payment and before the sample reaches the lab.',
      meta: { currentState: booking.status },
    });
  }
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

  // F-02: the count and the batch the customer confirms are the booking's.
  const samples = await tx.sample.findMany({
    where: { bookingId: booking.id },
    select: { batchNo: true },
  });
  if (dispatch.confirmedSampleCount !== samples.length) {
    throw invalid('confirmedSampleCount', `The booking has ${String(samples.length)} samples.`);
  }
  const batch = dispatch.confirmedBatchNo.trim().toLowerCase();
  if (!samples.some((sample) => sample.batchNo.trim().toLowerCase() === batch)) {
    throw invalid('confirmedBatchNo', 'The batch number on the booking.');
  }
  if (dispatch.expectedArrival < dispatch.dispatchedAt.toISOString().slice(0, 10)) {
    throw invalid('expectedArrival', 'Not before the dispatch date.');
  }
  if (dispatch.photoFileId !== null) await checkPhoto(tx, booking, dispatch.photoFileId);

  const last = await tx.dispatch.aggregate({
    where: { bookingId: booking.id },
    _max: { versionNo: true },
  });
  const id = uuidv7(now.getTime());
  const keys = {
    bookingId: booking.id,
    customerOrgId: booking.customer_org_id,
    labOrgId: booking.lab_org_id,
  };
  await tx.dispatch.create({
    data: {
      id,
      ...keys,
      versionNo: (last._max.versionNo ?? 0) + 1,
      mode: dispatch.mode,
      courierName: dispatch.courierName,
      awbNo: dispatch.awbNo,
      dispatchedAt: dispatch.dispatchedAt,
      expectedArrival: new Date(`${dispatch.expectedArrival}T00:00:00Z`),
      confirmedSampleCount: dispatch.confirmedSampleCount,
      confirmedBatchNo: dispatch.confirmedBatchNo,
      photoFileId: dispatch.photoFileId,
      recordedByUserId: input.actor.userId,
      // The same clock as the customer's answer, which `latestDispatch` compares it with.
      createdAt: now,
      createdByUserId: input.actor.userId,
    },
  });
  await custodyEvent(tx, booking, input.actor, now, {
    dispatchId: id,
    mode: dispatch.mode,
    correction,
  });

  if (dispatch.mode === 'COURIER' && !correction) {
    await deps.engine.transition(tx, {
      bookingId: booking.id,
      transitionId: 'T-12',
      actor: input.actor,
      ...(input.requestContext === undefined ? {} : { requestContext: input.requestContext }),
    });
  } else {
    await tx.$executeRaw`
      UPDATE booking SET lock_version = lock_version + 1 WHERE id = ${booking.id}::uuid`;
  }

  // F-06: the watch fires the grace after the end of the expected arrival date, in IST.
  const aggregate = bookingAggregate(booking.id);
  const grace = await deps.config.get(tx, ARRIVAL_GRACE_KEY, configParsers.positiveInteger);
  await deps.timers.cancelForAggregate(tx, aggregate, ['ARRIVAL_WATCH']);
  await deps.timers.schedule(tx, {
    type: 'ARRIVAL_WATCH',
    aggregate,
    dueAt: addMinutes(new Date(`${dispatch.expectedArrival}T18:29:59.999Z`), grace),
  });
  return id;
}

async function checkPhoto(
  tx: Prisma.TransactionClient,
  booking: LockedBooking,
  fileId: string,
): Promise<void> {
  const file = await tx.fileObject.findUnique({
    where: { id: fileId },
    select: { purpose: true, scanStatus: true, ownerOrgId: true, labOrgId: true },
  });
  if (
    file === null ||
    file.purpose !== 'DISPATCH_PHOTO' ||
    file.ownerOrgId !== booking.customer_org_id ||
    file.labOrgId !== booking.lab_org_id
  ) {
    throw invalid('photoFileId', 'A dispatch photo uploaded for this booking.');
  }
  if (file.scanStatus !== 'CLEAN') {
    throw new BookingError('FILE_NOT_CLEAN', {
      detail: 'The photo has not passed its checks yet. Try again in a moment.',
      meta: { fileId },
    });
  }
}

async function custodyEvent(
  tx: Prisma.TransactionClient,
  booking: LockedBooking,
  actor: { userId: string; role: RoleCode },
  now: Date,
  details: Record<string, unknown>,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, event_type, actor_user_id, actor_role,
       lab_site_id, server_received_at, details, created_by_user_id)
    VALUES (${uuidv7(now.getTime())}::uuid, ${booking.id}::uuid, ${booking.customer_org_id}::uuid,
            ${booking.lab_org_id}::uuid, 'DISPATCHED', ${actor.userId}::uuid,
            ${actor.role}::role_code, ${booking.lab_site_id}::uuid, ${now},
            ${JSON.stringify(details)}::jsonb, ${actor.userId}::uuid)`;
}

/** The booking's latest dispatch, or `null`. Call it after the booking read. */
export async function latestDispatch(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<DispatchView | null> {
  // After a replacement (T-17) the earlier dispatch is history: the new sample has none yet.
  const replaced = await tx.intake.findFirst({
    where: { bookingId, outcome: 'REPLACEMENT_REQUESTED' },
    orderBy: { versionNo: 'desc' },
    select: { consentAt: true },
  });
  const row = await tx.dispatch.findFirst({
    where: {
      bookingId,
      ...(replaced?.consentAt != null && { createdAt: { gt: replaced.consentAt } }),
    },
    orderBy: { versionNo: 'desc' },
  });
  if (row === null) return null;
  return {
    id: row.id,
    versionNo: row.versionNo,
    mode: row.mode,
    courierName: row.courierName,
    awbNo: row.awbNo,
    dispatchedAt: row.dispatchedAt,
    expectedArrival: row.expectedArrival.toISOString().slice(0, 10),
    confirmedSampleCount: row.confirmedSampleCount,
    confirmedBatchNo: row.confirmedBatchNo,
    photoFileId: row.photoFileId,
    createdAt: row.createdAt,
  };
}
