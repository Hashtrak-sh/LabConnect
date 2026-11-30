// Tenant isolation of the custody routes and the hold decision (I5-LAB-01): another lab's booking
// or receipt record, or another customer's booking on hold, is `404 NOT_FOUND`, the same answer as
// an unknown id, and nothing about it is recorded, decided or issued.
import { randomUUID } from 'node:crypto';
import { FixedClock, InMemoryObjectStorage, LocalHmacQrSigner } from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { beforeAll, describe, expect, it } from 'vitest';
import { QR_SIGNER } from '../../../src/modules/booking/booking-engine.token.js';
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
        .overrideProvider(QR_SIGNER)
        .useValue(new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: 'q'.repeat(40) }))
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
  let recordedOfB: string;
  let receiptOfB: string;
  let heldOfB: string;

  beforeAll(async () => {
    w = await buildWorld(t);
    const { customerB, labB } = w.fixtures;
    await t.owner(async (tx) => {
      const reference = await loadReference(tx);
      const of = { reference, customer: customerB, lab: labB };
      handoverOfB = (await bookingInState(tx, 'HANDOVER_SET', of)).id;
      const recorded = await bookingInState(tx, 'SAMPLE_RECORDED', of);
      recordedOfB = recorded.id;
      receiptOfB = recorded.receiptRecordId ?? '';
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

  it("POST /bookings/{id}/receipts/photos/upload-url on another lab's booking: 404, no file", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/receipts/photos/upload-url`, {
        body: { contentType: 'image/jpeg', sizeBytes: 1024 },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/receipts/photos/upload-url',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("GET /bookings/{id}/receipts on another lab's booking: 404, like an unknown id", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/receipts`);
    await expectIsolated({
      route: 'GET /v1/bookings/:id/receipts',
      as: clientOf(w.labA.user('LAB_CHECKER')),
      resourceOf: w.labB,
      resourceId: recordedOfB,
      request: call(recordedOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /bookings/{id}/receipts on another lab's booking: 404, nothing recorded", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/receipts`, {
        headers: { 'If-Match': '"1"' },
        body: {
          receivedAt: new Date(START).toISOString(),
          actualPackageCount: 1,
          condition: 'INTACT',
          itemMatches: true,
          batchMatches: true,
          quantitySufficient: true,
          sealIntact: true,
          discrepancyFlag: false,
          packages: [{ packageId: randomUUID(), scanEventId: randomUUID() }],
        },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/receipts',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: handoverOfB,
      request: call(handoverOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await count('SELECT 1 FROM receipt_record WHERE booking_id = $1', handoverOfB)).toBe(0);
  });

  /** A Checker decision on a receipt record, with a valid body and `If-Match`. */
  const decision =
    (action: string, body: Record<string, unknown>) => (id: string) => (client: Client) =>
      client.post(`/v1/receipts/${id}/${action}`, { headers: { 'If-Match': '"0"' }, body });

  it("POST /receipts/{id}/approve on another lab's record: 404, not decided", async () => {
    const call = decision('approve', { labSampleId: 'S-1' });
    await expectIsolated({
      route: 'POST /v1/receipts/:id/approve',
      as: clientOf(w.labA.user('LAB_CHECKER')),
      resourceOf: w.labB,
      resourceId: receiptOfB,
      request: call(receiptOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(recordedOfB)).toBe('SAMPLE_RECORDED');
  });

  it("POST /receipts/{id}/confirm-discrepancy on another lab's record: 404, not decided", async () => {
    const call = decision('confirm-discrepancy', { reason: 'DAMAGED', labSampleId: 'S-1' });
    await expectIsolated({
      route: 'POST /v1/receipts/:id/confirm-discrepancy',
      as: clientOf(w.labA.user('LAB_CHECKER')),
      resourceOf: w.labB,
      resourceId: receiptOfB,
      request: call(receiptOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(recordedOfB)).toBe('SAMPLE_RECORDED');
  });

  it("POST /receipts/{id}/reject-unfit on another lab's record: 404, not decided", async () => {
    const call = decision('reject-unfit', { reason: 'Leaking.' });
    await expectIsolated({
      route: 'POST /v1/receipts/:id/reject-unfit',
      as: clientOf(w.labA.user('LAB_CHECKER')),
      resourceOf: w.labB,
      resourceId: receiptOfB,
      request: call(receiptOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(recordedOfB)).toBe('SAMPLE_RECORDED');
  });

  it("POST /bookings/{id}/hold/decision on another customer's booking: 404, still on hold", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/hold/decision`, {
        headers: { 'If-Match': '"0"' },
        body: { decision: 'PROCEED' },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/hold/decision',
      as: clientOf(w.customerA.user('CUSTOMER_ADMIN')),
      resourceOf: w.customerB,
      resourceId: heldOfB,
      request: call(heldOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(heldOfB)).toBe('ON_HOLD');
  });
});
