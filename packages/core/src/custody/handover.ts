import type { Prisma } from '@labconnect/database';
import { bookingAggregate } from '../booking/default-effects.js';
import type { TransitionRegistry } from '../booking/registry.js';
import { addMinutes } from '../booking/status-columns.js';
import { configParsers } from '../platform/config-parameters.js';

/** The grace after the drop deadline, or the expected arrival, before the arrival watch fires (F-06). */
export const ARRIVAL_GRACE_KEY = 'handover.arrival_grace_minutes';

/**
 * BR-040: the drop deadline is the end of the chosen slot's date, in IST, plus the
 * lab-configured allowance. The allowance has no column yet (OQ-47), so it is 0 until the lab
 * settings land (I2-LAB-02). A booking without a slot uses its preferred drop date.
 */
export function dropDeadlineFor(dropDate: Date): Date {
  const day = dropDate.toISOString().slice(0, 10);
  // 23:59:59.999 IST (UTC+05:30) is 18:29:59.999 UTC on the same date.
  return new Date(`${day}T18:29:59.999Z`);
}

async function dropDateOf(
  tx: Prisma.TransactionClient,
  booking: { slotId: string | null; preferredDropDate: Date },
): Promise<Date> {
  if (booking.slotId === null) return booking.preferredDropDate;
  const rows = await tx.$queryRaw<{ slot_date: Date }[]>`
    SELECT slot_date FROM slot WHERE id = ${booking.slotId}::uuid`;
  return rows[0]?.slot_date ?? booking.preferredDropDate;
}

/**
 * T-11 `IssueHandover` (PAID to HANDOVER_SET, system), the custody module's part
 * (BOOKING_STATE_MACHINE.md section 3): `drop_deadline_at` in the same UPDATE as the status, and
 * `ARRIVAL_WATCH` at the deadline plus the grace. The sample slips need no issuing: they are
 * printed from the booking's samples. T-11 runs as the system, in the transaction that confirmed
 * the payment (T-09).
 */
export function registerHandoverRules(registry: TransitionRegistry): TransitionRegistry {
  registry.addColumns('T-11', {
    name: 'custody.drop-deadline',
    async build(context) {
      return { dropDeadlineAt: dropDeadlineFor(await dropDateOf(context.tx, context.booking)) };
    },
  });

  // A replacement (T-17) gets a new deadline when the first one is too near or past.
  registry.addColumns('T-17', {
    name: 'custody.replacement-deadline',
    async build(context) {
      const grace = await context.services.config.get(
        context.tx,
        ARRIVAL_GRACE_KEY,
        configParsers.positiveInteger,
      );
      const from = addMinutes(context.now, grace);
      const { dropDeadlineAt } = context.booking;
      return dropDeadlineAt !== null && dropDeadlineAt.getTime() > from.getTime()
        ? {}
        : { dropDeadlineAt: from };
    },
  });

  registry.addEffect(['T-11', 'T-17'], {
    name: 'custody.arrival-watch',
    async run(context) {
      const { tx, updated: booking } = context;
      const deadline = booking.dropDeadlineAt;
      if (deadline === null) throw new Error('drop_deadline_at was not set by T-11.');
      const grace = await context.services.config.get(
        tx,
        ARRIVAL_GRACE_KEY,
        configParsers.positiveInteger,
      );
      await context.services.timers.schedule(tx, {
        type: 'ARRIVAL_WATCH',
        aggregate: bookingAggregate(booking.id),
        dueAt: addMinutes(deadline, grace),
      });
    },
  });
  return registry;
}
