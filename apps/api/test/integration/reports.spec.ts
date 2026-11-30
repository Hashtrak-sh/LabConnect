import { createHash } from 'node:crypto';
import {
  type BookingEngine,
  createBookingTimerHandlers,
  FixedClock,
  InMemoryObjectStorage,
  LocalHmacQrSigner,
  OutboxService,
  registerBookingTimerHandlers,
  ReportStampRunner,
  runDueTimers,
  TimerHandlerRegistry,
  type FilesConfig,
} from '@labconnect/core';
import { withDbContext } from '@labconnect/database';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { ROLES } from '@labconnect/shared';
import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { BOOKING_ENGINE, QR_SIGNER } from '../../src/modules/booking/booking-engine.token.js';
import { FILES_CONFIG, OBJECT_STORAGE } from '../../src/modules/files/files.module.js';
import { PAYMENTS_ENV } from '../../src/modules/payments/payments.module.js';
import { START, useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';
import { testPaymentsEnv } from '../support/payments-app.js';

// Reports (I5-LAB-04) over HTTP, held to the contract, on a real database: the upload URL, the
// Maker's draft bound to a received package, submission (T-19), the stamp job, the Checker's
// return (T-20) and publication with a fresh MFA (T-21), the report view of each party, the
// logged download and the booking timeline.

const QR_KEY = 'qr-http-signing-key-0123456789abcdef';
const FILES: FilesConfig = {
  bucket: 'labconnect-test',
  quarantinePrefix: 'quarantine',
  cleanPrefix: 'clean',
};

interface HandoverBody {
  packages: { seqNo: number; qrPayload: string }[];
}
interface ScanBody {
  scanEvent: { id: string };
  booking: { lockVersion: number };
  package: { id: string } | null;
}
interface VersionBody {
  id: string;
  versionNo: number;
  status: string;
  verificationCode: string | null;
  stampedSha256: string | null;
  originalSha256: string | null;
  checkerUserId: string | null;
  reviewComments: string | null;
  boundPackage: { seqNo: number; status: string } | null;
  parameterResults: { bookingLineId: string; conformity: string }[];
  lockVersion: number;
}
interface ReportViewBody {
  party: string;
  reportNo: string | null;
  currentReleasedVersionId: string | null;
  versions: { id: string; status: string }[];
}
interface TimelineBody {
  data: {
    kind: string;
    transitionId: string | null;
    custodyEventType: string | null;
    actorParty: string;
    actorName: string | null;
    clockSkewFlag: boolean | null;
  }[];
  page: { nextCursor: string | null };
}
interface Problem {
  code: string;
}

describe('reports over HTTP', () => {
  const storage = new InMemoryObjectStorage(new FixedClock(START));
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(PAYMENTS_ENV)
        .useValue(testPaymentsEnv())
        .overrideProvider(QR_SIGNER)
        .useValue(new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: QR_KEY }))
        .overrideProvider(OBJECT_STORAGE)
        .useValue(storage)
        .overrideProvider(FILES_CONFIG)
        .useValue(() => FILES),
  });
  let w: World;
  const tokens = new Map<string, string>();
  const secrets = new Map<string, string>();
  let seq = 0;
  let reportSeq = 0;

  const tokenOf = async (user: TenantUser): Promise<string> => {
    const known = tokens.get(user.id);
    if (known !== undefined) return known;
    if (ROLES[user.role].mfa === 'REQUIRED') {
      // An enrolled user signs in again with the same authenticator secret.
      const session = await t.signInWithMfa(user.email, secrets.get(user.id));
      secrets.set(user.id, session.secret);
      tokens.set(user.id, session.accessToken);
      return session.accessToken;
    }
    const session = await t.signIn(user.email);
    tokens.set(user.id, session.accessToken);
    return session.accessToken;
  };
  const admin = () => w.customerA.user('CUSTOMER_ADMIN');
  const checker = () => w.labA.user('LAB_CHECKER');
  const maker = () => w.labA.user('LAB_MAKER');

  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;
  const etagOf = async (user: TenantUser, id: string) =>
    String((await t.api.get(`/v1/bookings/${id}`, { token: await tokenOf(user) })).headers.etag);

  /** Paid, received and approved (T-14), then testing started (T-18): UNDER_TEST. */
  const underTest = async () => {
    const booking = await t.owner(async (tx) =>
      bookingInState(tx, 'ACCEPTED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
        lineCount: 2,
      }),
    );
    const token = await tokenOf(admin());
    const started = await t.api.post(`/v1/bookings/${booking.id}/payments`, { token });
    const orderId = (started.body as { paymentOrder: { id: string } }).paymentOrder.id;
    const paid = await t.api.post(`/v1/payment-orders/${orderId}/fake-outcome`, {
      token,
      body: { outcome: 'CAPTURED' },
    });
    expect(paid.status).toBe(200);
    const handover = (await t.api.get(`/v1/bookings/${booking.id}/handover`, { token }))
      .body as HandoverBody;
    const site = await t
      .db()
      .query<{ site: string }>('SELECT lab_site_id::text AS site FROM booking WHERE id = $1', [
        booking.id,
      ]);
    const packages = [];
    let lockVersion = 0;
    for (const pkg of handover.packages) {
      const scanned = await t.api.post('/v1/custody/scan', {
        token: await tokenOf(maker()),
        body: {
          payload: pkg.qrPayload,
          siteId: site.rows[0]?.site ?? '',
          deviceId: 'dev-test-0001',
          clientSeq: (seq += 1),
          clientRecordedAt: new Date(START).toISOString(),
        },
      });
      expect(scanned.status).toBe(200);
      const body = scanned.body as ScanBody;
      lockVersion = body.booking.lockVersion;
      packages.push({ packageId: body.package?.id ?? '', scanEventId: body.scanEvent.id });
    }
    const submitted = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
      token: await tokenOf(maker()),
      body: {
        receivedAt: new Date(START).toISOString(),
        actualPackageCount: packages.length,
        condition: 'INTACT',
        itemMatches: true,
        batchMatches: true,
        quantitySufficient: true,
        sealIntact: true,
        discrepancyFlag: false,
        packages,
      },
      headers: { 'If-Match': `"${String(lockVersion)}"` },
    });
    expect(submitted.status).toBe(201);
    const record = submitted.body as { id: string; lockVersion: number };
    const approved = await t.api.post(`/v1/receipts/${record.id}/approve`, {
      token: await tokenOf(checker()),
      body: { labSampleId: 'S-0001' },
      headers: { 'If-Match': `"${String(record.lockVersion)}"` },
    });
    expect(approved.status).toBe(200);
    const testing = await t.api.post(`/v1/bookings/${booking.id}/start-testing`, {
      token: await tokenOf(maker()),
      body: { expectedReportDate: '2026-12-05' },
      headers: { 'If-Match': await etagOf(maker(), booking.id) },
    });
    expect(testing.status).toBe(200);
    const lines = await t
      .db()
      .query<{ id: string }>('SELECT id::text AS id FROM booking_line WHERE booking_id = $1', [
        booking.id,
      ]);
    return {
      id: booking.id,
      qrPayload: handover.packages[0]?.qrPayload ?? '',
      lineIds: lines.rows.map((row) => row.id),
    };
  };

  const pdfBytes = async (): Promise<Uint8Array> => {
    const doc = await PDFDocument.create();
    doc.addPage([595.28, 841.89]);
    return doc.save();
  };

  /** An uploaded report original, then marked CLEAN as the scan processor would. */
  const cleanReport = async (bookingId: string): Promise<string> => {
    const url = await t.api.post(`/v1/bookings/${bookingId}/report-versions/upload-url`, {
      token: await tokenOf(maker()),
      body: { contentType: 'application/pdf', sizeBytes: 4096, fileName: 'report.pdf' },
    });
    expect(url.status).toBe(201);
    const fileId = (url.body as { fileId: string }).fileId;
    const bytes = await pdfBytes();
    const key = `clean/REPORT_ORIGINAL/${fileId}`;
    storage.put(FILES.bucket, key, bytes, 'application/pdf');
    // Only the scan job (the system context) may record a scan outcome (a database trigger).
    const digest = createHash('sha256').update(bytes).digest();
    await withDbContext(
      t.worker(),
      { kind: 'system' },
      (tx) =>
        tx.$executeRaw`
        UPDATE file_object SET scan_status = 'CLEAN', sha256 = ${digest},
               detected_content_type = 'application/pdf', object_key = ${key},
               scan_completed_at = now() WHERE id = ${fileId}::uuid`,
    );
    return fileId;
  };

  const draft = async (
    booking: { id: string; qrPayload: string; lineIds: string[] },
    extra: Record<string, unknown> = {},
  ) =>
    t.api.post(`/v1/bookings/${booking.id}/report-versions`, {
      token: await tokenOf(maker()),
      body: {
        fileId: await cleanReport(booking.id),
        reportNo: `R-${String((reportSeq += 1))}-${booking.id.slice(-6)}`,
        issueDate: '2026-11-25',
        bindPackagePayload: booking.qrPayload,
        parameterResults: [{ bookingLineId: booking.lineIds[0] ?? '', conformity: 'CONFORMS' }],
        ...extra,
      },
    });

  const act = async (
    user: TenantUser,
    version: VersionBody,
    action: 'submit' | 'return' | 'publish',
    body: Record<string, unknown> = {},
  ) =>
    t.api.post(`/v1/report-versions/${version.id}/${action}`, {
      token: await tokenOf(user),
      // Only a return has a body in the contract.
      ...(action === 'return' && { body }),
      headers: { 'If-Match': `"${String(version.lockVersion)}"` },
    });

  const stamp = () =>
    new ReportStampRunner({
      prisma: t.worker(),
      storage,
      clock: new FixedClock(START),
      files: () => FILES,
      verifyBaseUrl: 'https://app.labconnect.test',
    }).runOnce();

  const versionOf = async (user: TenantUser, bookingId: string, id: string) => {
    const view = await t.api.get(`/v1/bookings/${bookingId}/report`, {
      token: await tokenOf(user),
    });
    const versions = (view.body as { versions: VersionBody[] }).versions;
    const found = versions.find((version) => version.id === id);
    if (found === undefined) throw new Error('version not in the view');
    return found;
  };

  beforeAll(async () => {
    w = await buildWorld(t);
  }, 300_000);

  it('takes a report from upload to release, and the customer downloads the stamped copy', async () => {
    const booking = await underTest();
    const created = await draft(booking);
    expect(created.status).toBe(201);
    const v1 = created.body as VersionBody;
    expect(v1).toMatchObject({
      versionNo: 1,
      status: 'DRAFT',
      verificationCode: null,
      boundPackage: { seqNo: 1, status: 'RECEIVED' },
      parameterResults: [{ bookingLineId: booking.lineIds[0], conformity: 'CONFORMS' }],
    });
    const bound = await t
      .db()
      .query("SELECT 1 FROM custody_event WHERE booking_id = $1 AND event_type = 'REPORT_BOUND'", [
        booking.id,
      ]);
    expect(bound.rowCount).toBe(1);

    // The customer sees nothing of a draft; the Checker cannot submit the Maker's draft.
    const early = await t.api.get(`/v1/bookings/${booking.id}/report`, {
      token: await tokenOf(admin()),
    });
    expect(early.body).toMatchObject({ party: 'CUSTOMER', reportNo: null, versions: [] });
    expect((await act(checker(), v1, 'submit')).status).toBe(403);

    const submitted = await act(maker(), v1, 'submit');
    expect(submitted.status).toBe(200);
    const inReview = submitted.body as VersionBody;
    expect(inReview.status).toBe('IN_REVIEW');
    expect(inReview.verificationCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(inReview.stampedSha256).toBeNull();
    expect(await statusOf(booking.id)).toBe('REPORT_IN_REVIEW');

    // Publication waits for the stamped copy; the Maker may not publish at all.
    const tooEarly = await act(checker(), inReview, 'publish');
    expect(tooEarly.status).toBe(409);
    expect(await stamp()).toEqual({ stamped: 1, failed: 0 });
    const stamped = await versionOf(checker(), booking.id, v1.id);
    expect(stamped.stampedSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(stamped.stampedSha256).not.toBe(stamped.originalSha256);
    expect((await act(maker(), stamped, 'publish')).status).toBe(403);

    const published = await act(checker(), stamped, 'publish');
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ status: 'RELEASED', checkerUserId: checker().id });
    expect(await statusOf(booking.id)).toBe('REPORT_RELEASED');
    const released = await t
      .db()
      .query<{ checker_mfa_at: Date | null }>(
        'SELECT checker_mfa_at FROM report_version WHERE id = $1',
        [v1.id],
      );
    expect(released.rows[0]?.checker_mfa_at).not.toBeNull();

    const customerView = await t.api.get(`/v1/bookings/${booking.id}/report`, {
      token: await tokenOf(admin()),
    });
    expect(customerView.status).toBe(200);
    const customer = customerView.body as ReportViewBody;
    expect(customer).toMatchObject({ party: 'CUSTOMER', currentReleasedVersionId: v1.id });
    expect(customer.versions.map((version) => version.status)).toEqual(['RELEASED']);

    const download = await t.api.post(`/v1/report-versions/${v1.id}/download-url`, {
      token: await tokenOf(admin()),
    });
    expect(download.status).toBe(200);
    expect(download.body).toMatchObject({ copy: 'STAMPED' });
    const logged = await t
      .db()
      .query(
        "SELECT 1 FROM report_access_log WHERE report_version_id = $1 AND access_type = 'DOWNLOAD'",
        [v1.id],
      );
    expect(logged.rowCount).toBe(1);
  });

  it('returns a version with comments (T-20), and the Maker makes a new draft', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    const inReview = (await act(maker(), v1, 'submit')).body as VersionBody;
    const noComments = await t.api.post(`/v1/report-versions/${v1.id}/return`, {
      token: await tokenOf(checker()),
      body: {},
      headers: { 'If-Match': `"${String(inReview.lockVersion)}"` },
      invalidRequest: 'comments are required',
    });
    expect(noComments.status).toBe(422);
    const returned = await act(checker(), inReview, 'return', { comments: 'Page 2 is missing.' });
    expect(returned.status).toBe(200);
    expect(returned.body).toMatchObject({
      status: 'RETURNED',
      reviewComments: 'Page 2 is missing.',
    });
    expect(await statusOf(booking.id)).toBe('UNDER_TEST');

    // The review stays inside the lab: the customer's timeline has neither the comments nor the
    // binding of the draft.
    const timeline = await t.api.get(`/v1/bookings/${booking.id}/timeline?limit=100`, {
      token: await tokenOf(admin()),
    });
    expect(JSON.stringify(timeline.body)).not.toContain('Page 2 is missing.');
    expect(
      (timeline.body as TimelineBody).data.some(
        (entry) => entry.custodyEventType === 'REPORT_BOUND',
      ),
    ).toBe(false);

    // The draft is lab-only: the customer may not download it, the lab may (the original).
    expect(
      (
        await t.api.post(`/v1/report-versions/${v1.id}/download-url`, {
          token: await tokenOf(admin()),
        })
      ).status,
    ).toBe(404);
    const labCopy = await t.api.post(`/v1/report-versions/${v1.id}/download-url`, {
      token: await tokenOf(maker()),
    });
    expect(labCopy.status).toBe(200);
    expect(labCopy.body).toMatchObject({ copy: 'ORIGINAL' });

    const v2 = await draft(booking);
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ versionNo: 2, status: 'DRAFT' });
  });

  it('refuses a draft in the wrong state, a second open draft, a foreign or forged QR and an unbooked line', async () => {
    const booking = await underTest();
    const other = await underTest();
    const foreign = await draft(booking, { bindPackagePayload: other.qrPayload });
    expect(foreign.status).toBe(422);
    const forged = await draft(booking, {
      bindPackagePayload: `${booking.qrPayload.slice(0, -4)}AAAA`,
    });
    expect(forged.status).toBe(422);
    expect((forged.body as Problem).code).toBe('QR_INVALID_SIGNATURE');
    const unbooked = await draft(booking, {
      parameterResults: [{ bookingLineId: other.lineIds[0] ?? '', conformity: 'CONFORMS' }],
    });
    expect(unbooked.status).toBe(422);
    expect((unbooked.body as Problem).code).toBe('REPORT_PARAMETER_NOT_BOOKED');

    const pending = await t.api.post(`/v1/bookings/${booking.id}/report-versions/upload-url`, {
      token: await tokenOf(maker()),
      body: { contentType: 'application/pdf', sizeBytes: 4096 },
    });
    const notClean = await t.api.post(`/v1/bookings/${booking.id}/report-versions`, {
      token: await tokenOf(maker()),
      body: {
        fileId: (pending.body as { fileId: string }).fileId,
        reportNo: 'R-PENDING',
        issueDate: '2026-11-25',
        bindPackagePayload: booking.qrPayload,
      },
    });
    expect(notClean.status).toBe(422);
    expect((notClean.body as Problem).code).toBe('FILE_NOT_CLEAN');

    expect((await draft(booking)).status).toBe(201);
    const second = await draft(booking);
    expect(second.status).toBe(409);

    const received = await t.owner(async (tx) =>
      bookingInState(tx, 'RECEIVED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
      }),
    );
    const upload = await t.api.post(`/v1/bookings/${received.id}/report-versions/upload-url`, {
      token: await tokenOf(maker()),
      body: { contentType: 'application/pdf', sizeBytes: 4096 },
    });
    expect(upload.status).toBe(409);
  });

  it('keeps reports to the booking’s lab and customer', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    const foreignMaker = w.labB.user('LAB_MAKER');
    expect(
      (
        await t.api.get(`/v1/bookings/${booking.id}/report`, {
          token: await tokenOf(foreignMaker),
        })
      ).status,
    ).toBe(404);
    expect((await act(foreignMaker, v1, 'submit')).status).toBe(404);
    expect(
      (
        await t.api.post(`/v1/report-versions/${v1.id}/download-url`, {
          token: await tokenOf(w.customerB.user('CUSTOMER_ADMIN')),
        })
      ).status,
    ).toBe(404);
  });

  it('shows each party the timeline, with names only for its own side', async () => {
    const booking = await underTest();
    const customer = await t.api.get(`/v1/bookings/${booking.id}/timeline`, {
      token: await tokenOf(admin()),
    });
    expect(customer.status).toBe(200);
    const entries = (customer.body as TimelineBody).data;
    expect(entries.map((entry) => entry.transitionId).filter(Boolean)).toEqual(
      expect.arrayContaining(['T-09', 'T-11', 'T-13', 'T-14', 'T-18']),
    );
    expect(entries.some((entry) => entry.custodyEventType === 'RECEIPT_APPROVED')).toBe(true);
    expect(
      entries.filter((entry) => entry.actorParty === 'LAB').every((e) => e.actorName === null),
    ).toBe(true);
    expect(entries.every((entry) => entry.clockSkewFlag === null)).toBe(true);

    const lab = await t.api.get(`/v1/bookings/${booking.id}/timeline?limit=3`, {
      token: await tokenOf(maker()),
    });
    const page = lab.body as TimelineBody;
    expect(page.data).toHaveLength(3);
    expect(page.page.nextCursor).not.toBeNull();
    const all = await t.api.get(`/v1/bookings/${booking.id}/timeline?limit=100`, {
      token: await tokenOf(maker()),
    });
    const labEntries = (all.body as TimelineBody).data;
    expect(labEntries.some((entry) => entry.actorParty === 'LAB' && entry.actorName !== null)).toBe(
      true,
    );
    const next = await t.api.get(
      `/v1/bookings/${booking.id}/timeline?limit=100&cursor=${page.page.nextCursor ?? ''}`,
      { token: await tokenOf(maker()) },
    );
    expect((next.body as TimelineBody).data).toHaveLength(labEntries.length - 3);
  });

  it('does not stamp an original whose bytes changed, and backs off before trying again', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    expect((await act(maker(), v1, 'submit')).status).toBe(200);
    const key = (
      await t
        .db()
        .query<{ key: string }>(
          'SELECT f.object_key AS key FROM report_version v JOIN file_object f ON f.id = v.original_file_id WHERE v.id = $1',
          [v1.id],
        )
    ).rows[0]?.key;
    // The stored original no longer has the hash recorded when it was validated.
    const changed = Buffer.concat([Buffer.from(await pdfBytes()), Buffer.from('\n% changed\n')]);
    storage.put(FILES.bucket, key ?? '', changed, 'application/pdf');
    const failures: string[] = [];
    const runner = new ReportStampRunner({
      prisma: t.worker(),
      storage,
      clock: new FixedClock(START),
      files: () => FILES,
      verifyBaseUrl: 'https://app.labconnect.test',
      onFailure: (id, kind) => failures.push(`${id}:${kind}`),
    });
    // Other suites' versions may be pending too: only this version's outcome is asserted.
    await runner.runOnce(100);
    expect(failures).toContain(`${v1.id}:HASH_MISMATCH`);
    await runner.runOnce(100);
    expect(failures.filter((f) => f.startsWith(v1.id))).toHaveLength(1);
    expect((await versionOf(checker(), booking.id, v1.id)).stampedSha256).toBeNull();
  });

  it('asks for a fresh MFA to publish (STEP_UP_REQUIRED after 5 minutes)', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    await act(maker(), v1, 'submit');
    await stamp();
    const ready = await versionOf(checker(), booking.id, v1.id);
    t.clock.advance(6 * 60 * 1000);
    const stale = await act(checker(), ready, 'publish');
    expect(stale.status).toBe(401);
    expect((stale.body as Problem).code).toBe('STEP_UP_REQUIRED');
  });

  it('verifies a released report publicly, and completes the booking 72 hours later (T-23)', async () => {
    tokens.delete(checker().id); // a fresh MFA: the step-up test moved the clock on
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    const inReview = (await act(maker(), v1, 'submit')).body as VersionBody;
    const code = inReview.verificationCode ?? '';
    const verify = (value: string) => t.api.get(`/v1/public/verify/${value}`);

    // In review: the code proves nothing yet.
    expect((await verify(code)).body).toEqual({ result: 'NOT_FOUND', report: null });
    await stamp();
    const ready = await versionOf(checker(), booking.id, v1.id);
    expect((await act(checker(), ready, 'publish')).status).toBe(200);

    const genuine = await verify(code);
    expect(genuine.status).toBe(200);
    expect(genuine.body).toMatchObject({
      result: 'GENUINE_CURRENT',
      report: {
        versionNo: 1,
        issueDate: '2026-11-25',
        stampedSha256: ready.stampedSha256,
        approvedBy: { name: expect.any(String) as unknown },
        supersededBy: null,
      },
    });
    expect(JSON.stringify(genuine.body)).not.toContain(w.fixtures.customerA.organisationId);
    expect((await verify('0000000000000000')).body).toEqual({ result: 'NOT_FOUND', report: null });
    const malformed = await t.api.get('/v1/public/verify/not-a-code-xxxxx', {
      invalidRequest: 'the code does not have the verification-code format',
    });
    expect(malformed.status).toBe(422);
    const events = await t
      .db()
      .query<{ result: string; ip_hash: Buffer }>(
        'SELECT result::text AS result, ip_hash FROM verification_event WHERE verification_code = $1 ORDER BY occurred_at',
        [code],
      );
    expect(events.rows.map((row) => row.result)).toEqual(['NOT_FOUND', 'GENUINE_CURRENT']);
    expect(events.rows.every((row) => row.ip_hash.length === 32)).toBe(true);

    // The dispute window (72 h) ends: the worker's timer completes the booking (T-23).
    t.clock.advance(73 * 60 * 60 * 1000);
    const registry = new TimerHandlerRegistry();
    registerBookingTimerHandlers(
      registry,
      createBookingTimerHandlers({
        engine: t.app().get<BookingEngine>(BOOKING_ENGINE),
        outbox: t.app().get(OutboxService),
      }),
    );
    await runDueTimers(t.worker(), t.clock, registry);
    expect(await statusOf(booking.id)).toBe('COMPLETED');
    const completed = await t
      .db()
      .query<{ completed_at: Date | null }>('SELECT completed_at FROM booking WHERE id = $1', [
        booking.id,
      ]);
    expect(completed.rows[0]?.completed_at).not.toBeNull();
  });
});
