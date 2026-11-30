// Tenant isolation of the testing routes (I5-LAB-03): another lab's booking, or a line of it, is
// `404 NOT_FOUND`, the same answer as an unknown id, and nothing about it changes.
import { randomUUID } from 'node:crypto';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp } from '../../support/identity-app.js';
import { expectIsolated } from '../../support/isolation/kit.js';
import {
  buildWorld,
  type Client,
  clientFactory,
  type World,
} from '../../support/isolation/world.js';

describe('tenant isolation on the testing routes', () => {
  const t = useIdentityApp();
  const clientOf = clientFactory(t);
  let w: World;
  /** Customer B's bookings at lab B: no member of lab A is a party to them. */
  let receivedOfB: string;
  let testingOfB: string;
  let lineOfB: string;

  beforeAll(async () => {
    w = await buildWorld(t);
    const { customerB, labB } = w.fixtures;
    await t.owner(async (tx) => {
      const reference = await loadReference(tx);
      receivedOfB = (
        await bookingInState(tx, 'RECEIVED', { reference, customer: customerB, lab: labB })
      ).id;
      testingOfB = (
        await bookingInState(tx, 'UNDER_TEST', { reference, customer: customerB, lab: labB })
      ).id;
      const line = await tx.bookingLine.findFirstOrThrow({ where: { bookingId: testingOfB } });
      lineOfB = line.id;
    });
  }, 300_000);

  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;

  it("POST /bookings/{id}/start-testing on another lab's booking: 404, not started", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/start-testing`, {
        headers: { 'If-Match': '"0"' },
        body: { expectedReportDate: '2026-12-05' },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/start-testing',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: receivedOfB,
      request: call(receivedOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await statusOf(receivedOfB)).toBe('RECEIVED');
  });

  it("PATCH /bookings/{id}/expected-report-date on another lab's booking: 404", async () => {
    const call = (id: string) => (client: Client) =>
      client.call('patch', `/v1/bookings/${id}/expected-report-date`, {
        headers: { 'If-Match': '"0"' },
        body: { expectedReportDate: '2026-12-05', reason: 'Probe.' },
      });
    await expectIsolated({
      route: 'PATCH /v1/bookings/:id/expected-report-date',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: testingOfB,
      request: call(testingOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /bookings/{id}/lines/{lineId}/status on another lab's line: 404, unchanged", async () => {
    const lineStatus = async () =>
      (
        await t.db().query<{
          status: string;
        }>('SELECT status::text AS status FROM booking_line WHERE id = $1', [lineOfB])
      ).rows[0]?.status;
    const before = await lineStatus();
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/lines/${lineOfB}/status`, {
        headers: { 'If-Match': '"0"' },
        body: { status: 'IN_PROGRESS' },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/lines/:lineId/status',
      as: clientOf(w.labA.user('LAB_MAKER')),
      resourceOf: w.labB,
      resourceId: [testingOfB, lineOfB],
      request: call(testingOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await lineStatus()).toBe(before);
  });
});
