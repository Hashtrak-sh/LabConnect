import type { BookingLineStatus, Prisma } from '@labconnect/database';
import type { BookingStatus } from '@labconnect/shared';
import { AUDIT_ACTIONS, type AuditActor, type AuditService } from '../platform/audit.js';
import type { Clock } from '../platform/clock.js';
import type { OutboxService } from '../platform/outbox.js';
import type { TimerService } from '../platform/timers.js';
import { bookingAggregate } from './default-effects.js';
import { BookingError } from './errors.js';
import type { TransitionRegistry } from './registry.js';

/**
 * Testing (I5-LAB-03, FR-RPT-04): T-18 `StartTesting` with the expected report date, a later
 * change of that date (EC-36, EC-37), and the status of each booking line
 * (BOOKING_STATE_MACHINE.md section 4: `NOT_STARTED → IN_PROGRESS → DONE`, or `CANCELLED` by
 * agreement). The date is a calendar date in IST; its report-due instant is the end of that day.
 */

const IST_OFFSET_MS = 330 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's calendar date in IST, `YYYY-MM-DD`. */
export function istToday(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The end of an IST calendar day (23:59:59.999 IST), when the report is due. */
export function endOfIstDay(date: string): Date {
  return new Date(`${date}T18:29:59.999Z`);
}

/** A real calendar date `YYYY-MM-DD` that is today or later in IST, or a 422 on `path`. */
export function checkReportDate(date: string, now: Date, path = 'expectedReportDate'): string {
  const parsed = DATE.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (
    parsed === null ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new BookingError('VALIDATION_FAILED', {
      detail: 'Some fields are missing or not valid.',
      errors: [{ path, code: 'INVALID_VALUE', message: 'A date, YYYY-MM-DD.' }],
    });
  }
  if (date < istToday(now)) {
    throw new BookingError('VALIDATION_FAILED', {
      detail: 'The expected report date cannot be in the past.',
      errors: [{ path, code: 'INVALID_VALUE', message: 'Today or later.' }],
    });
  }
  return date;
}

/**
 * T-18: the expected report date may not be in the past (the engine writes the column, and
 * refuses a missing one), and `REPORT_DUE` is set at the end of that day. `REPORT_DUE` has no
 * handler yet (the matrix names no overdue event, OQ-96): it stays pending, and leaving
 * UNDER_TEST and REPORT_IN_REVIEW cancels it.
 */
export function registerTestingRules(registry: TransitionRegistry): TransitionRegistry {
  registry.addGuard('T-18', {
    name: 'booking.report-date-not-past',
    run(context) {
      const raw = context.command.input?.expectedReportDate;
      if (typeof raw === 'string') checkReportDate(raw, context.now);
    },
  });
  registry.addEffect('T-18', {
    name: 'booking.report-due-timer',
    async run(context) {
      const date = context.updated.expectedReportDate;
      if (date === null) throw new Error('T-18 did not set expected_report_date.');
      await context.services.timers.schedule(context.tx, {
        type: 'REPORT_DUE',
        aggregate: bookingAggregate(context.updated.id),
        dueAt: endOfIstDay(date.toISOString().slice(0, 10)),
      });
    },
  });
  return registry;
}

interface LockedBooking {
  id: string;
  status: BookingStatus;
  lock_version: number;
  expected_report_date: Date | null;
  frozen_at: Date | null;
}

async function lockBooking(
  tx: Prisma.TransactionClient,
  bookingId: string,
  expectedLockVersion: number,
  allowed: readonly BookingStatus[],
  detail: string,
): Promise<LockedBooking> {
  const rows = await tx.$queryRaw<LockedBooking[]>`
    SELECT id::text AS id, status::text AS status, lock_version, expected_report_date, frozen_at
      FROM booking WHERE id = ${bookingId}::uuid FOR UPDATE`;
  const booking = rows[0];
  if (booking === undefined) throw new BookingError('NOT_FOUND', { detail: 'No such booking.' });
  if (!allowed.includes(booking.status)) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail,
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
  if (booking.lock_version !== expectedLockVersion) {
    throw new BookingError('CONCURRENT_MODIFICATION', {
      detail: 'The booking changed since it was read.',
    });
  }
  return booking;
}

export interface TestingDeps {
  clock: Clock;
  timers: TimerService;
  outbox: OutboxService;
  audit: AuditService;
}

/**
 * `updateBookingExpectedReportDate` (not a transition): while UNDER_TEST or REPORT_IN_REVIEW, a
 * new date with the reason. `REPORT_DUE` moves with it, the customer is told
 * (`report.eta_revised`), and the booking's `lock_version` grows. The caller has checked that
 * the actor is a Maker of the booking's site.
 */
export async function updateExpectedReportDate(
  tx: Prisma.TransactionClient,
  deps: TestingDeps,
  input: {
    bookingId: string;
    expectedLockVersion: number;
    expectedReportDate: string;
    reason: string;
    actor: AuditActor;
    requestId?: string;
  },
): Promise<void> {
  const now = deps.clock.now();
  const date = checkReportDate(input.expectedReportDate, now);
  const booking = await lockBooking(
    tx,
    input.bookingId,
    input.expectedLockVersion,
    ['UNDER_TEST', 'REPORT_IN_REVIEW'],
    'The report date can change only while the sample is being tested.',
  );
  const previous = booking.expected_report_date?.toISOString().slice(0, 10) ?? null;
  await tx.$executeRaw`
    UPDATE booking SET expected_report_date = ${date}::date, lock_version = lock_version + 1
     WHERE id = ${booking.id}::uuid`;
  const aggregate = bookingAggregate(booking.id);
  await deps.timers.cancelForAggregate(tx, aggregate, ['REPORT_DUE']);
  const dueAt = endOfIstDay(date);
  await deps.timers.schedule(tx, { type: 'REPORT_DUE', aggregate, dueAt });
  await deps.outbox.enqueue(tx, {
    type: 'report.eta_revised',
    aggregate: { type: 'booking', id: booking.id },
    actor: input.actor,
    data: {
      bookingId: booking.id,
      reportDueAt: dueAt.toISOString(),
      expectedReportDate: date,
      previousExpectedReportDate: previous,
      reason: input.reason,
    },
  });
  await deps.audit.record(tx, {
    actor: input.actor,
    action: AUDIT_ACTIONS.REPORT_ETA_CHANGE,
    entityType: 'booking',
    entityId: booking.id,
    before: { expectedReportDate: previous },
    after: { expectedReportDate: date },
    reason: input.reason,
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  });
}

/** The moves a line may make (BOOKING_STATE_MACHINE.md section 4). */
const LINE_MOVES: Readonly<Record<BookingLineStatus, readonly BookingLineStatus[]>> = {
  NOT_STARTED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['DONE', 'CANCELLED'],
  DONE: [],
  CANCELLED: [],
};

/** The booking states in which a line may change (contract `setBookingLineStatus`). */
const LINE_STATES: readonly BookingStatus[] = ['ON_HOLD', 'RECEIVED', 'UNDER_TEST'];

/**
 * `setBookingLineStatus` (not a booking transition): one line one step along its sub-state
 * machine; `CANCELLED` needs a reason (by agreement with the customer, EC-19, EC-34, EC-36). The
 * booking total is not restated; the refund of a cancelled line belongs to the payments module
 * (BR-073), which is not built yet. The booking's `lock_version` grows.
 */
export async function setBookingLineStatus(
  tx: Prisma.TransactionClient,
  deps: Pick<TestingDeps, 'audit'>,
  input: {
    bookingId: string;
    lineId: string;
    expectedLockVersion: number;
    status: Exclude<BookingLineStatus, 'NOT_STARTED'>;
    reason?: string;
    actor: AuditActor;
    requestId?: string;
  },
): Promise<void> {
  if (input.status === 'CANCELLED' && (input.reason === undefined || input.reason.trim() === '')) {
    throw new BookingError('VALIDATION_FAILED', {
      detail: 'A cancelled line needs a reason.',
      errors: [{ path: 'reason', code: 'REQUIRED', message: 'Why the line is cancelled.' }],
    });
  }
  const booking = await lockBooking(
    tx,
    input.bookingId,
    input.expectedLockVersion,
    LINE_STATES,
    'Lines change only while the sample is received, on hold or under test.',
  );
  const rows = await tx.$queryRaw<{ id: string; status: BookingLineStatus }[]>`
    SELECT id::text AS id, status::text AS status FROM booking_line
     WHERE id = ${input.lineId}::uuid AND booking_id = ${booking.id}::uuid FOR UPDATE`;
  const line = rows[0];
  if (line === undefined)
    throw new BookingError('NOT_FOUND', { detail: 'No such line in this booking.' });
  if (!LINE_MOVES[line.status].includes(input.status)) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: `A line that is ${line.status} cannot become ${input.status}.`,
      meta: { currentState: booking.status, lineStatus: line.status },
    });
  }
  const reason = input.status === 'CANCELLED' ? (input.reason?.trim() ?? null) : null;
  await tx.$executeRaw`
    UPDATE booking_line
       SET status = ${input.status}::booking_line_status, cancelled_reason = ${reason},
           lock_version = lock_version + 1
     WHERE id = ${line.id}::uuid`;
  await tx.$executeRaw`
    UPDATE booking SET lock_version = lock_version + 1 WHERE id = ${booking.id}::uuid`;
  await deps.audit.record(tx, {
    actor: input.actor,
    action: AUDIT_ACTIONS.BOOKING_LINE_STATUS,
    entityType: 'booking_line',
    entityId: line.id,
    before: { status: line.status },
    after: { status: input.status },
    ...(reason === null ? {} : { reason }),
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  });
}
