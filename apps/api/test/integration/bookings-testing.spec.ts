import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { ROLES } from '@labconnect/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';

// Testing (I5-LAB-03) over HTTP, held to the contract, on a real database: start testing with the
// expected report date (T-18), a new date with its reason, and the status of each line. The app's
// clock is fixed at 2026-11-25 10:00 UTC (15:30 IST).

interface View {
  status: string;
  expectedReportDate: string | null;
  lines: { id: string; status: string; cancelledReason: string | null }[];
}
interface Problem {
  code: string;
}

describe('testing over HTTP', () => {
  const t = useIdentityApp();
  let w: World;
  const tokens = new Map<string, string>();

  const tokenOf = async (user: TenantUser): Promise<string> => {
    const known = tokens.get(user.id);
    if (known !== undefined) return known;
    const session =
      ROLES[user.role].mfa === 'REQUIRED'
        ? await t.signInWithMfa(user.email)
        : await t.signIn(user.email);
    tokens.set(user.id, session.accessToken);
    return session.accessToken;
  };
  const maker = () => w.labA.user('LAB_MAKER');
  const checker = () => w.labA.user('LAB_CHECKER');

  const inState = (state: 'RECEIVED' | 'UNDER_TEST') =>
    t.owner(async (tx) =>
      bookingInState(tx, state, {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
        lineCount: 2,
      }),
    );
  const etagOf = async (user: TenantUser, id: string) =>
    String((await t.api.get(`/v1/bookings/${id}`, { token: await tokenOf(user) })).headers.etag);
  const start = async (user: TenantUser, id: string, date: string) =>
    t.api.post(`/v1/bookings/${id}/start-testing`, {
      token: await tokenOf(user),
      body: { expectedReportDate: date },
      headers: { 'If-Match': await etagOf(maker(), id) },
    });

  beforeAll(async () => {
    w = await buildWorld(t);
  }, 300_000);

  describe('startBookingTesting', () => {
    it('starts testing with the expected report date and sets the report-due timer (T-18)', async () => {
      const booking = await inState('RECEIVED');
      const response = await start(maker(), booking.id, '2026-12-05');
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        status: 'UNDER_TEST',
        expectedReportDate: '2026-12-05',
      });
      const timers = await t
        .db()
        .query<{ due_at: Date }>(
          "SELECT due_at FROM timer WHERE aggregate_id = $1 AND timer_type = 'REPORT_DUE' AND status = 'PENDING'",
          [booking.id],
        );
      expect(timers.rows.map((row) => row.due_at.toISOString())).toEqual([
        '2026-12-05T18:29:59.999Z',
      ]);
    });

    it('refuses a date in the past, a Checker, and a booking not yet received', async () => {
      const booking = await inState('RECEIVED');
      const past = await start(maker(), booking.id, '2026-11-24');
      expect(past.status).toBe(422);
      expect((await start(checker(), booking.id, '2026-12-05')).status).toBe(403);
      const testing = await inState('UNDER_TEST');
      expect((await start(maker(), testing.id, '2026-12-05')).status).toBe(409);
    });
  });

  describe('updateBookingExpectedReportDate', () => {
    it('moves the date with a reason, tells the customer and moves the timer', async () => {
      const booking = await inState('RECEIVED');
      expect((await start(maker(), booking.id, '2026-12-05')).status).toBe(200);
      const response = await t.api.patch(`/v1/bookings/${booking.id}/expected-report-date`, {
        token: await tokenOf(maker()),
        body: { expectedReportDate: '2026-12-09', reason: 'A retest of the density.' },
        headers: { 'If-Match': await etagOf(maker(), booking.id) },
      });
      expect(response.status).toBe(200);
      expect((response.body as View).expectedReportDate).toBe('2026-12-09');
      const events = await t
        .db()
        .query<{ payload: { data: { reason: string; expectedReportDate: string } } }>(
          "SELECT payload FROM outbox_event WHERE aggregate_id = $1 AND event_type = 'report.eta_revised'",
          [booking.id],
        );
      expect(events.rows.map((row) => row.payload.data.expectedReportDate)).toEqual(['2026-12-09']);
      const timers = await t
        .db()
        .query<{ due_at: Date }>(
          "SELECT due_at FROM timer WHERE aggregate_id = $1 AND timer_type = 'REPORT_DUE' AND status = 'PENDING'",
          [booking.id],
        );
      expect(timers.rows.map((row) => row.due_at.toISOString())).toEqual([
        '2026-12-09T18:29:59.999Z',
      ]);
    });

    it('refuses a booking not under test, and a stale version', async () => {
      const booking = await inState('RECEIVED');
      const early = await t.api.patch(`/v1/bookings/${booking.id}/expected-report-date`, {
        token: await tokenOf(maker()),
        body: { expectedReportDate: '2026-12-09', reason: 'Too early.' },
        headers: { 'If-Match': await etagOf(maker(), booking.id) },
      });
      expect(early.status).toBe(409);
      const testing = await inState('UNDER_TEST');
      const stale = await t.api.patch(`/v1/bookings/${testing.id}/expected-report-date`, {
        token: await tokenOf(maker()),
        body: { expectedReportDate: '2026-12-09', reason: 'Stale.' },
        headers: { 'If-Match': '"999"' },
      });
      expect(stale.status).toBe(412);
    });
  });

  describe('setBookingLineStatus', () => {
    it('refuses a frozen booking (EC-01), like the engine does', async () => {
      const booking = await inState('UNDER_TEST');
      const etag = await etagOf(maker(), booking.id);
      await t
        .db()
        .query(
          "UPDATE booking SET frozen_at = now(), frozen_reason = 'test freeze' WHERE id = $1",
          [booking.id],
        );
      const view = (
        await t.api.get(`/v1/bookings/${booking.id}`, { token: await tokenOf(maker()) })
      ).body as View;
      const line = view.lines[0];
      if (line === undefined) throw new Error('a line expected');
      const refused = await t.api.post(`/v1/bookings/${booking.id}/lines/${line.id}/status`, {
        token: await tokenOf(maker()),
        body: { status: 'DONE' },
        headers: { 'If-Match': etag },
      });
      expect(refused.status).toBe(409);
      const eta = await t.api.patch(`/v1/bookings/${booking.id}/expected-report-date`, {
        token: await tokenOf(maker()),
        body: { expectedReportDate: '2026-12-09', reason: 'Frozen.' },
        headers: { 'If-Match': etag },
      });
      expect(eta.status).toBe(409);
    });

    it('moves a line along NOT_STARTED, IN_PROGRESS, DONE and refuses going back', async () => {
      // RECEIVED: no line has started yet (the factory starts them at T-18).
      const booking = await inState('RECEIVED');
      const set = async (lineId: string, body: Record<string, unknown>) =>
        t.api.post(`/v1/bookings/${booking.id}/lines/${lineId}/status`, {
          token: await tokenOf(maker()),
          body,
          headers: { 'If-Match': await etagOf(maker(), booking.id) },
        });
      const view = (
        await t.api.get(`/v1/bookings/${booking.id}`, { token: await tokenOf(maker()) })
      ).body as View;
      const [first, second] = view.lines;
      if (first === undefined || second === undefined) throw new Error('two lines expected');

      expect((await set(first.id, { status: 'DONE' })).status).toBe(409);
      expect((await set(first.id, { status: 'IN_PROGRESS' })).status).toBe(200);
      const done = await set(first.id, { status: 'DONE' });
      expect(done.status).toBe(200);
      expect((done.body as View).lines.find((line) => line.id === first.id)?.status).toBe('DONE');
      expect((await set(first.id, { status: 'IN_PROGRESS' })).status).toBe(409);

      const noReason = await set(second.id, { status: 'CANCELLED' });
      expect(noReason.status).toBe(422);
      expect((noReason.body as Problem).code).toBe('VALIDATION_FAILED');
      const cancelled = await set(second.id, {
        status: 'CANCELLED',
        reason: 'Agreed with the customer.',
      });
      expect(cancelled.status).toBe(200);
      expect((cancelled.body as View).lines.find((line) => line.id === second.id)).toMatchObject({
        status: 'CANCELLED',
      });
    });
  });
});
