import { describe, expect, it } from 'vitest';
import { dropDeadlineFor } from '../../src/index.js';
import { NOW } from './booking-support.js';
import { HOUR, usePaymentsHarness } from './payments-support.js';

// T-11 IssueHandover (F-01): run by the payments intake right after T-09, as the system.

describe('T-11: the handover set after a captured payment', () => {
  const h = usePaymentsHarness();

  it('sets the drop deadline to the end of the drop date in IST (BR-040), as the system', async () => {
    const bookingId = await h.placeBooking('ACCEPTED', {
      payment_due_at: new Date(new Date(NOW).getTime() + 24 * HOUR),
    });
    const { orderId } = await h.startPayment(bookingId);
    const ref = h.gateway.orderRefFor(orderId) ?? '';
    await h.deliver(h.gateway.completePayment(ref, { eventId: `cap-${bookingId}` }));
    await h.processAll();
    expect(await h.bookingStatus(bookingId)).toBe('HANDOVER_SET');
    const [row] = await h.rows<{ drop_deadline_at: Date; drop_date: string }>(
      `SELECT b.drop_deadline_at,
              to_char(COALESCE(s.slot_date, b.preferred_drop_date), 'YYYY-MM-DD') AS drop_date
         FROM booking b LEFT JOIN slot s ON s.id = b.slot_id WHERE b.id = $1`,
      [bookingId],
    );
    const day = row?.drop_date ?? '';
    expect(row?.drop_deadline_at.toISOString()).toBe(`${day}T18:29:59.999Z`);
    const [history] = await h.rows<{ actor_party: string }>(
      `SELECT actor_party::text AS actor_party FROM booking_status_history
        WHERE booking_id = $1 AND transition_id = 'T-11'`,
      [bookingId],
    );
    expect(history).toEqual({ actor_party: 'SYSTEM' });
  });

  it('computes the deadline at 23:59:59.999 IST', () => {
    expect(dropDeadlineFor(new Date('2026-12-01T00:00:00Z')).toISOString()).toBe(
      '2026-12-01T18:29:59.999Z',
    );
  });
});
