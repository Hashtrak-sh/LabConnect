import { FakePaymentGateway, LocalHmacQrSigner, PaymentsRuntime } from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { ROLES } from '@labconnect/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { QR_SIGNER } from '../../src/modules/booking/booking-engine.token.js';
import { PAYMENTS_ENV } from '../../src/modules/payments/payments.module.js';
import { useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';
import { testPaymentsEnv } from '../support/payments-app.js';

// Pay and hand over (I4-CUS-01) over HTTP, held to the contract, on a real database: start a
// payment, the fake checkout's outcome (T-09 then T-11 at once), the attempts and the return
// status, the handover with its QR codes, and the label sheet with every print logged.

const QR_KEY = 'qr-http-signing-key-0123456789abcdef';

interface CheckoutBody {
  paymentOrder: { id: string; status: string; attemptNo: number; amount: { amountPaise: string } };
  gatewayCheckout: Record<string, unknown>;
}
interface OrderBody {
  id: string;
  status: string;
}
interface HandoverBody {
  status: string;
  bookingNo: string;
  bookingQrPayload: string;
  dropDeadlineAt: string;
  packages: { seqNo: number; totalPackages: number; shortCode: string; qrPayload: string }[];
}

describe('payments and handover over HTTP', () => {
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(PAYMENTS_ENV)
        .useValue(testPaymentsEnv())
        .overrideProvider(QR_SIGNER)
        .useValue(new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: QR_KEY })),
  });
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
  const owner = () => w.customerA.user('CUSTOMER_REQUESTER');
  const admin = () => w.customerA.user('CUSTOMER_ADMIN');
  const finance = () => w.customerA.user('CUSTOMER_FINANCE');
  const checker = () => w.labA.user('LAB_CHECKER');
  const maker = () => w.labA.user('LAB_MAKER');

  const accepted = () =>
    t.owner(async (tx) =>
      bookingInState(tx, 'ACCEPTED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
      }),
    );
  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;

  const pay = async (user: TenantUser, bookingId: string, key?: string) =>
    t.api.post(`/v1/bookings/${bookingId}/payments`, {
      token: await tokenOf(user),
      ...(key !== undefined && { headers: { 'Idempotency-Key': key } }),
    });
  const finish = async (user: TenantUser, orderId: string, outcome: 'CAPTURED' | 'FAILED') =>
    t.api.post(`/v1/payment-orders/${orderId}/fake-outcome`, {
      token: await tokenOf(user),
      body: { outcome },
    });
  const handover = async (user: TenantUser, bookingId: string) =>
    t.api.get(`/v1/bookings/${bookingId}/handover`, { token: await tokenOf(user) });

  /** An accepted booking paid through the fake checkout by the customer admin. */
  const paidBooking = async () => {
    const booking = await accepted();
    const started = await pay(admin(), booking.id);
    expect(started.status).toBe(201);
    const orderId = (started.body as CheckoutBody).paymentOrder.id;
    const finished = await finish(admin(), orderId, 'CAPTURED');
    expect(finished.status).toBe(200);
    return { booking, orderId };
  };

  beforeAll(async () => {
    w = await buildWorld(t);
  }, 300_000);

  describe('createPaymentOrder', () => {
    it('starts a pending payment of the booking total with an opaque checkout', async () => {
      const booking = await accepted();
      const response = await pay(admin(), booking.id);
      expect(response.status).toBe(201);
      const body = response.body as CheckoutBody;
      expect(body.paymentOrder).toMatchObject({ status: 'PENDING', attemptNo: 1 });
      expect(body.gatewayCheckout).toHaveProperty('fakeOrderRef');
      expect(await statusOf(booking.id)).toBe('ACCEPTED');
    });

    it('answers a repeat with the same key with the same order', async () => {
      const booking = await accepted();
      const key = `pay-${booking.id}`;
      const first = await pay(finance(), booking.id, key);
      const again = await pay(finance(), booking.id, key);
      expect(first.status).toBe(201);
      expect((again.body as CheckoutBody).paymentOrder.id).toBe(
        (first.body as CheckoutBody).paymentOrder.id,
      );
    });

    it('answers 503 when the gateway is down, and a retry with the same key says so again', async () => {
      const booking = await accepted();
      const gateway = t.app().get(PaymentsRuntime).gateway;
      if (!(gateway instanceof FakePaymentGateway)) throw new Error('the fake gateway is needed');
      gateway.failNextCreateOrder();
      const key = `down-${booking.id}`;
      const first = await pay(admin(), booking.id, key);
      expect(first.status).toBe(503);
      const again = await pay(admin(), booking.id, key);
      expect(again.status).toBe(503);
      expect((again.body as { code: string }).code).toBe('GATEWAY_UNAVAILABLE');
      // A new key starts a new attempt.
      const fresh = await pay(admin(), booking.id);
      expect(fresh.status).toBe(201);
      expect((fresh.body as CheckoutBody).paymentOrder.attemptNo).toBe(2);
    });

    it('refuses a requester while requester_can_pay is off, and any lab role', async () => {
      const booking = await accepted();
      expect((await pay(owner(), booking.id)).status).toBe(403);
      expect((await pay(checker(), booking.id)).status).toBe(403);
    });

    it('refuses a booking that is not ACCEPTED', async () => {
      const { booking } = await paidBooking();
      const response = await pay(admin(), booking.id);
      expect(response.status).toBe(409);
    });
  });

  describe('the fake checkout and the reads', () => {
    it('a captured outcome pays the booking and issues the handover at once (T-09, T-11)', async () => {
      const { booking, orderId } = await paidBooking();
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');

      const status = await t.api.get(`/v1/payments/return?orderRef=${orderId}`, {
        token: await tokenOf(admin()),
      });
      expect(status.status).toBe(200);
      expect((status.body as OrderBody).status).toBe('CAPTURED');

      const list = await t.api.get(`/v1/bookings/${booking.id}/payments`, {
        token: await tokenOf(checker()),
      });
      expect(list.status).toBe(200);
      expect((list.body as { data: OrderBody[] }).data.map((o) => o.status)).toEqual(['CAPTURED']);
      const byMaker = await t.api.get(`/v1/bookings/${booking.id}/payments`, {
        token: await tokenOf(maker()),
      });
      expect(byMaker.status).toBe(403);
    });

    it('a failed outcome fails the attempt, leaves the booking ACCEPTED, and a new attempt can start', async () => {
      const booking = await accepted();
      const started = await pay(admin(), booking.id);
      const orderId = (started.body as CheckoutBody).paymentOrder.id;
      const failed = await finish(admin(), orderId, 'FAILED');
      expect(failed.status).toBe(200);
      expect((failed.body as OrderBody).status).toBe('FAILED');
      expect(await statusOf(booking.id)).toBe('ACCEPTED');
      expect((await finish(admin(), orderId, 'CAPTURED')).status).toBe(409);
      const second = await pay(admin(), booking.id);
      expect((second.body as CheckoutBody).paymentOrder.attemptNo).toBe(2);
    });

    it('only the user who started the payment finishes its fake checkout', async () => {
      const booking = await accepted();
      const started = await pay(admin(), booking.id);
      const orderId = (started.body as CheckoutBody).paymentOrder.id;
      expect((await finish(finance(), orderId, 'CAPTURED')).status).toBe(404);
    });
  });

  describe('getBookingHandover', () => {
    it('shows the drop deadline, the booking QR and one signed QR per package, to both parties', async () => {
      const { booking } = await paidBooking();
      const response = await handover(owner(), booking.id);
      expect(response.status).toBe(200);
      const body = response.body as HandoverBody;
      expect(body.status).toBe('HANDOVER_SET');
      expect(body.bookingQrPayload).toMatch(
        new RegExp(`^LC1\\.B\\.${body.bookingNo}\\.[A-Za-z0-9]+\\.[0-9A-HJKMNP-TV-Z]{26}$`),
      );
      expect(body.packages.length).toBeGreaterThanOrEqual(1);
      expect(body.packages[0]?.qrPayload).toMatch(/^LC1\.P\./);
      expect(body.dropDeadlineAt).toMatch(/T18:29:59\.999Z$/);
      expect((await handover(maker(), booking.id)).status).toBe(200);
      // PLATFORM_OPS holds handover.view for every booking (read-only).
      const byOps = await handover(w.platform.user('PLATFORM_OPS'), booking.id);
      expect(byOps.status).toBe(200);
      expect((byOps.body as HandoverBody).bookingQrPayload).toBe(body.bookingQrPayload);
    });

    it('is refused to a finance user and is a conflict before the QR codes exist', async () => {
      const { booking } = await paidBooking();
      expect((await handover(finance(), booking.id)).status).toBe(403);
      const unpaid = await accepted();
      expect((await handover(admin(), unpaid.id)).status).toBe(409);
    });
  });

  describe('getBookingLabels', () => {
    it('returns the label sheet as a PDF and logs the print', async () => {
      const { booking } = await paidBooking();
      for (const format of ['A4', 'THERMAL_50x25']) {
        const response = await t.api.get(`/v1/bookings/${booking.id}/labels.pdf?format=${format}`, {
          token: await tokenOf(owner()),
        });
        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toMatch(/^application\/pdf/);
        expect(response.headers['content-disposition']).toMatch(
          /^attachment; filename="labels-LC-/,
        );
      }
      const prints = await t
        .db()
        .query<{ party: string }>(
          'SELECT printed_by_party::text AS party FROM label_print WHERE booking_id = $1',
          [booking.id],
        );
      expect(prints.rows.length).toBeGreaterThanOrEqual(2);
      expect(new Set(prints.rows.map((row) => row.party))).toEqual(new Set(['CUSTOMER']));
      const events = await t
        .db()
        .query(
          "SELECT 1 FROM custody_event WHERE booking_id = $1 AND event_type = 'LABELS_PRINTED'",
          [booking.id],
        );
      expect(events.rowCount).toBe(2);
    });

    it('refuses an unknown format and a booking with no labels yet', async () => {
      const { booking } = await paidBooking();
      const bad = await t.api.get(`/v1/bookings/${booking.id}/labels.pdf?format=A5`, {
        token: await tokenOf(admin()),
        invalidRequest: 'an unknown label format',
      });
      expect(bad.status).toBe(422);
      const unpaid = await accepted();
      const early = await t.api.get(`/v1/bookings/${unpaid.id}/labels.pdf`, {
        token: await tokenOf(admin()),
      });
      expect(early.status).toBe(409);
    });
  });
});
