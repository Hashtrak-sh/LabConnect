// Tenant isolation of the payment and handover routes (I4-CUS-01): another customer's or another
// lab's booking or payment order is `404 NOT_FOUND`, the same answer as an unknown id, and nothing
// about it is paid, changed or logged.
import { randomUUID } from 'node:crypto';
import { LocalHmacQrSigner } from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { beforeAll, describe, expect, it } from 'vitest';
import { QR_SIGNER } from '../../../src/modules/booking/booking-engine.token.js';
import { PAYMENTS_ENV } from '../../../src/modules/payments/payments.module.js';
import { useIdentityApp } from '../../support/identity-app.js';
import { expectIsolated } from '../../support/isolation/kit.js';
import { testPaymentsEnv } from '../../support/payments-app.js';
import {
  buildWorld,
  type Client,
  clientFactory,
  type World,
} from '../../support/isolation/world.js';

describe('tenant isolation on the payment and handover routes', () => {
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(PAYMENTS_ENV)
        .useValue(testPaymentsEnv())
        .overrideProvider(QR_SIGNER)
        .useValue(new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: 'q'.repeat(40) })),
  });
  const clientOf = clientFactory(t);
  let w: World;
  /** Customer B's bookings at lab B: no member of customer A or lab A is a party to them. */
  let acceptedOfB: string;
  let handoverOfB: string;
  let orderOfB: string;

  beforeAll(async () => {
    w = await buildWorld(t);
    const { customerB, labB } = w.fixtures;
    await t.owner(async (tx) => {
      const reference = await loadReference(tx);
      acceptedOfB = (
        await bookingInState(tx, 'ACCEPTED', { reference, customer: customerB, lab: labB })
      ).id;
      const paid = await bookingInState(tx, 'HANDOVER_SET', {
        reference,
        customer: customerB,
        lab: labB,
      });
      handoverOfB = paid.id;
      orderOfB = paid.paymentOrderId ?? '';
    });
  }, 300_000);

  const count = async (sql: string, id: string) => (await t.db().query(sql, [id])).rowCount ?? 0;

  it("POST /bookings/{id}/payments on another customer's booking: 404, no attempt made", async () => {
    const call = (id: string) => (client: Client) => client.post(`/v1/bookings/${id}/payments`);
    await expectIsolated({
      route: 'POST /v1/bookings/:id/payments',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: acceptedOfB,
      request: call(acceptedOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await count('SELECT 1 FROM payment_order WHERE booking_id = $1', acceptedOfB)).toBe(0);
  });

  it("GET /bookings/{id}/payments on another lab's booking: 404, like an unknown id", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/payments`);
    await expectIsolated({
      route: 'GET /v1/bookings/:id/payments',
      as: clientOf(w.labA.user('LAB_CHECKER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /payment-orders/{id}/fake-outcome on another customer's order: 404", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/payment-orders/${id}/fake-outcome`, { body: { outcome: 'CAPTURED' } });
    await expectIsolated({
      route: 'POST /v1/payment-orders/:id/fake-outcome',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: orderOfB,
      request: call(orderOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("GET /bookings/{id}/handover on another lab's booking: 404, like an unknown id", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/handover`);
    await expectIsolated({
      route: 'GET /v1/bookings/:id/handover',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("GET /bookings/{id}/labels.pdf on another customer's booking: 404, no print logged", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/labels.pdf`);
    await expectIsolated({
      route: 'GET /v1/bookings/:id/labels.pdf',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await count('SELECT 1 FROM label_print WHERE booking_id = $1', handoverOfB)).toBe(0);
  });
});
