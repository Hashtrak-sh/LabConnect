// Tenant isolation of the report routes and the timeline (I5-LAB-04): another lab's booking or
// report version, and another customer's, is `404 NOT_FOUND`, the same answer as an unknown id,
// and nothing about it changes.
import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@labconnect/database';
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

describe('tenant isolation on the report routes', () => {
  const t = useIdentityApp();
  const clientOf = clientFactory(t);
  let w: World;
  /** Customer B's booking at lab B, under test, with a draft report: no member of A is a party. */
  let testingOfB: string;
  let versionOfB: string;

  beforeAll(async () => {
    w = await buildWorld(t);
    const { customerB, labB } = w.fixtures;
    await t.owner(async (tx) => {
      const booking = await bookingInState(tx, 'UNDER_TEST', {
        reference: await loadReference(tx),
        customer: customerB,
        lab: labB,
      });
      testingOfB = booking.id;
      const keys = {
        bookingId: booking.id,
        customerOrgId: customerB.organisationId,
        labOrgId: labB.organisationId,
      };
      const reportId = uuidv7();
      await tx.report.create({
        data: { id: reportId, ...keys, labSiteId: booking.labSiteId, reportNo: 'R-B-1' },
      });
      versionOfB = uuidv7();
      await tx.reportVersion.create({
        data: {
          id: versionOfB,
          ...keys,
          reportId,
          versionNo: 1,
          preparedByUserId: w.labB.user('LAB_USER').id,
        },
      });
    });
  }, 300_000);

  const versionStatus = async () =>
    (
      await t
        .db()
        .query<{ status: string }>(
          'SELECT status::text AS status FROM report_version WHERE id = $1',
          [versionOfB],
        )
    ).rows[0]?.status;

  it("GET /bookings/{id}/timeline of another lab's and another customer's booking: 404", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/timeline`);
    for (const user of [w.labA.user('LAB_USER'), w.customerA.user('CUSTOMER_ADMIN')]) {
      await expectIsolated({
        route: 'GET /v1/bookings/:id/timeline',
        as: clientOf(user),
        resourceOf: w.labB,
        resourceId: testingOfB,
        request: call(testingOfB),
        unknownRequest: call(randomUUID()),
      });
    }
  });

  it("GET /bookings/{id}/report of another lab's and another customer's booking: 404", async () => {
    const call = (id: string) => (client: Client) => client.get(`/v1/bookings/${id}/report`);
    for (const user of [w.labA.user('LAB_USER'), w.customerA.user('CUSTOMER_ADMIN')]) {
      await expectIsolated({
        route: 'GET /v1/bookings/:id/report',
        as: clientOf(user),
        resourceOf: w.labB,
        resourceId: testingOfB,
        request: call(testingOfB),
        unknownRequest: call(randomUUID()),
      });
    }
  });

  it("POST /bookings/{id}/report-versions/upload-url on another lab's booking: 404", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/report-versions/upload-url`, {
        body: { contentType: 'application/pdf', sizeBytes: 4096 },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/report-versions/upload-url',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: testingOfB,
      request: call(testingOfB),
      unknownRequest: call(randomUUID()),
    });
  });

  it("POST /bookings/{id}/report-versions on another lab's booking: 404, no version", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/bookings/${id}/report-versions`, {
        body: {
          fileId: randomUUID(),
          reportNo: 'R-PROBE',
          issueDate: '2026-11-25',
          sampleId: randomUUID(),
          confirmedBookingNo: 'LC-2611-0000001',
          confirmedBatchNo: 'B-1',
        },
      });
    await expectIsolated({
      route: 'POST /v1/bookings/:id/report-versions',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: testingOfB,
      request: call(testingOfB),
      unknownRequest: call(randomUUID()),
    });
    const count = await t
      .db()
      .query('SELECT 1 FROM report_version WHERE booking_id = $1', [testingOfB]);
    expect(count.rowCount).toBe(1);
  });

  it("POST /report-versions/{id}/submit of another lab's version: 404, unchanged", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/report-versions/${id}/submit`, {
        headers: { 'If-Match': '"0"' },
      });
    await expectIsolated({
      route: 'POST /v1/report-versions/:id/submit',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: versionOfB,
      request: call(versionOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await versionStatus()).toBe('DRAFT');
  });

  it("POST /report-versions/{id}/reopen of another lab's version: 404, unchanged", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/report-versions/${id}/reopen`, {
        headers: { 'If-Match': '"0"' },
        body: { comments: 'Probe.' },
      });
    await expectIsolated({
      route: 'POST /v1/report-versions/:id/reopen',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: versionOfB,
      request: call(versionOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await versionStatus()).toBe('DRAFT');
  });

  it("POST /report-versions/{id}/release of another lab's version: 404, unchanged", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/report-versions/${id}/release`, {
        headers: { 'If-Match': '"0"' },
        body: {
          reviewChecklist: {
            resultsMatchWorksheet: true,
            methodAndRangeInScope: true,
            sampleIdentityConfirmed: true,
            nablSymbolAndUlrPresent: true,
          },
        },
      });
    await expectIsolated({
      route: 'POST /v1/report-versions/:id/release',
      as: clientOf(w.labA.user('LAB_USER')),
      resourceOf: w.labB,
      resourceId: versionOfB,
      request: call(versionOfB),
      unknownRequest: call(randomUUID()),
    });
    expect(await versionStatus()).toBe('DRAFT');
  });

  it("POST /report-versions/{id}/download-url of another lab's version: 404", async () => {
    const call = (id: string) => (client: Client) =>
      client.post(`/v1/report-versions/${id}/download-url`);
    for (const user of [w.labA.user('LAB_USER'), w.customerA.user('CUSTOMER_ADMIN')]) {
      await expectIsolated({
        route: 'POST /v1/report-versions/:id/download-url',
        as: clientOf(user),
        resourceOf: w.labB,
        resourceId: versionOfB,
        request: call(versionOfB),
        unknownRequest: call(randomUUID()),
      });
    }
  });
});
