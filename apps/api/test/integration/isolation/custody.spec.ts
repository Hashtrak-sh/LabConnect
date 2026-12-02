// Tenant isolation of dispatch and intake: another lab's or another customer's booking is
// `404 NOT_FOUND`, the same answer as an unknown id, and nothing about it is recorded or decided.
import { randomUUID } from 'node:crypto';
import { FixedClock, InMemoryObjectStorage } from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { beforeAll, describe, expect, it } from 'vitest';
import { FILES_CONFIG, OBJECT_STORAGE } from '../../../src/modules/files/files.module.js';
import { START, useIdentityApp } from '../../support/identity-app.js';
import { expectIsolated } from '../../support/isolation/kit.js';
import {
  buildWorld,
  type Client,
  clientFactory,
  type World,
} from '../../support/isolation/world.js';

describe('tenant isolation on the custody routes', () => {
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(OBJECT_STORAGE)
        .useValue(new InMemoryObjectStorage(new FixedClock(START)))
        .overrideProvider(FILES_CONFIG)
        .useValue(() => ({
          bucket: 'labconnect-test',
          quarantinePrefix: 'quarantine',
          cleanPrefix: 'clean',
        })),
  });
  const clientOf = clientFactory(t);
  let w: World;
  /** Customer B's bookings at lab B: no member of customer A or lab A is a party to them. */
  let handoverOfB: string;
  let heldOfB: string;

  beforeAll(async () => {
    w = await buildWorld(t);
    const { customerB, labB } = w.fixtures;
    await t.owner(async (tx) => {
      const reference = await loadReference(tx);
      const of = { reference, customer: customerB, lab: labB };
      handoverOfB = (await bookingInState(tx, 'HANDOVER_SET', of)).id;
      heldOfB = (await bookingInState(tx, 'ON_HOLD', of)).id;
    });
  }, 300_000);

  const count = async (sql: string, id: string) => (await t.db().query(sql, [id])).rowCount ?? 0;
  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;

  it("POST /bookings/{id}/dispatch/photo/upload-url on another party's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/dispatch/photo/upload-url`, {
        body: { contentType: 'image/jpeg', sizeBytes: 1024 },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/dispatch/photo/upload-url',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /bookings/{id}/dispatch on another party's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/dispatch`, {
        headers: { 'If-Match': '"0"' },
        body: {
          mode: 'IN_PERSON',
          dispatchedAt: START,
          expectedArrival: '2026-12-01',
          confirmedSampleCount: 1,
          confirmedBatchNo: 'B-1',
        },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/dispatch',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await count('SELECT 1 FROM dispatch WHERE booking_id = $1', handoverOfB)).toBe(0);
  });

  it("POST /bookings/{id}/intake/photos/upload-url on another party's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/intake/photos/upload-url`, {
        body: { contentType: 'image/jpeg', sizeBytes: 1024 },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/intake/photos/upload-url',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("GET /bookings/{id}/intakes on another party's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/intakes`);
    await expectIsolated({
      route: 'GET /v1/bookings/:id/intakes',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: heldOfB,
      request: call(heldOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /bookings/{id}/intake on another party's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/intake`, {
        headers: { 'If-Match': '"0"' },
        body: {
          outcome: 'ACCEPTED',
          receivedAt: START,
          actualSampleCount: 1,
          sealIntact: true,
          quantitySufficient: true,
          containerCorrect: true,
          labelLegible: true,
          conditionOk: true,
          photoFileIds: [randomUUID()],
        },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/intake',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(handoverOfB)).toBe('HANDOVER_SET');
  });

  it("POST /bookings/{id}/intake/consent on another customer's booking: 404, still on hold", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/intake/consent`, {
        headers: { 'If-Match': '"0"' },
        body: { decision: 'PROCEED' },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/intake/consent',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: heldOfB,
      request: call(heldOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(heldOfB)).toBe('ON_HOLD');
  });
});
