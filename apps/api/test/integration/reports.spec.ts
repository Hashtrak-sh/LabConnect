import { createHash } from 'node:crypto';
import {
  type BookingEngine,
  createBookingTimerHandlers,
  FixedClock,
  InMemoryObjectStorage,
  OutboxService,
  registerBookingTimerHandlers,
  ReportStampRunner,
  runDueTimers,
  TimerHandlerRegistry,
  type FilesConfig,
} from '@labconnect/core';
import { withDbContext } from '@labconnect/database';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { BOOKING_ENGINE } from '../../src/modules/booking/booking-engine.token.js';
import { FILES_CONFIG, OBJECT_STORAGE } from '../../src/modules/files/files.module.js';
import { PAYMENTS_ENV } from '../../src/modules/payments/payments.module.js';
import { START, useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';
import { testPaymentsEnv } from '../support/payments-app.js';

// Reports (I5-LAB-04) over HTTP, held to the contract, on a real database: the upload URL, the
// draft bound to a received sample, submission (T-19), the stamp job, reopening (T-20) and the
// signed release (T-21), the report view of each party, the
// logged download and the booking timeline.

const FILES: FilesConfig = {
  bucket: 'labconnect-test',
  quarantinePrefix: 'quarantine',
  cleanPrefix: 'clean',
};

/** The signatory's review checklist (H-05), every item confirmed. */
const SIGNED = {
  reviewChecklist: {
    resultsMatchWorksheet: true,
    methodAndRangeInScope: true,
    sampleIdentityConfirmed: true,
    nablSymbolAndUlrPresent: true,
  },
};

interface VersionBody {
  id: string;
  versionNo: number;
  status: string;
  verificationCode: string | null;
  stampedSha256: string | null;
  originalSha256: string | null;
  signedByUserId: string | null;
  reviewComments: string | null;
  boundSample: { seqNo: number; labSampleId: string | null } | null;
  parameterResults: { bookingLineId: string; conformity: string }[];
  lockVersion: number;
}
interface ReportViewBody {
  party: string;
  reportNo: string | null;
  ulrNo: string | null;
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
        .overrideProvider(OBJECT_STORAGE)
        .useValue(storage)
        .overrideProvider(FILES_CONFIG)
        .useValue(() => FILES),
  });
  let w: World;
  const tokens = new Map<string, string>();
  let reportSeq = 0;

  const tokenOf = async (user: TenantUser): Promise<string> => {
    const known = tokens.get(user.id);
    if (known !== undefined) return known;
    const session = await t.signIn(user.email);
    tokens.set(user.id, session.accessToken);
    return session.accessToken;
  };
  const admin = () => w.customerA.user('CUSTOMER_ADMIN');
  const maker = () => w.labA.user('LAB_USER');

  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;
  const etagOf = async (user: TenantUser, id: string) =>
    String((await t.api.get(`/v1/bookings/${id}`, { token: await tokenOf(user) })).headers.etag);

  /** A received booking whose testing started (T-18): UNDER_TEST. */
  const underTest = async () => {
    const booking = await t.owner(async (tx) =>
      bookingInState(tx, 'RECEIVED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
        lineCount: 2,
      }),
    );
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
    const samples = await t.db().query<{ id: string; batch: string; no: string }>(
      `SELECT s.id::text AS id, s.batch_no AS batch, b.booking_no AS no
         FROM sample s JOIN booking b ON b.id = s.booking_id
        WHERE s.booking_id = $1 ORDER BY s.seq_no`,
      [booking.id],
    );
    return {
      id: booking.id,
      bind: {
        sampleId: samples.rows[0]?.id ?? '',
        confirmedBookingNo: samples.rows[0]?.no ?? '',
        confirmedBatchNo: samples.rows[0]?.batch ?? '',
      },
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
    booking: {
      id: string;
      bind: { sampleId: string; confirmedBookingNo: string; confirmedBatchNo: string };
      lineIds: string[];
    },
    extra: Record<string, unknown> = {},
  ) =>
    t.api.post(`/v1/bookings/${booking.id}/report-versions`, {
      token: await tokenOf(maker()),
      body: {
        fileId: await cleanReport(booking.id),
        reportNo: `R-${String((reportSeq += 1))}-${booking.id.slice(-6)}`,
        issueDate: '2026-11-25',
        ulrNo: `TC${String(100_000_000 + reportSeq)}${String(Number.parseInt(booking.id.slice(-6), 16)).padStart(8, '0')}F`,
        ...booking.bind,
        parameterResults: [{ bookingLineId: booking.lineIds[0] ?? '', conformity: 'CONFORMS' }],
        ...extra,
      },
    });

  const act = async (
    user: TenantUser,
    version: VersionBody,
    action: 'submit' | 'reopen' | 'release',
    body: Record<string, unknown> = {},
  ) =>
    t.api.post(`/v1/report-versions/${version.id}/${action}`, {
      token: await tokenOf(user),
      // A submission has no body.
      ...(action !== 'submit' && { body: action === 'release' ? { ...SIGNED, ...body } : body }),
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
      boundSample: { seqNo: 1 },
      parameterResults: [{ bookingLineId: booking.lineIds[0], conformity: 'CONFORMS' }],
    });
    const bound = await t
      .db()
      .query("SELECT 1 FROM custody_event WHERE booking_id = $1 AND event_type = 'REPORT_BOUND'", [
        booking.id,
      ]);
    expect(bound.rowCount).toBe(1);

    // The customer sees nothing of a draft.
    const early = await t.api.get(`/v1/bookings/${booking.id}/report`, {
      token: await tokenOf(admin()),
    });
    expect(early.body).toMatchObject({ party: 'CUSTOMER', reportNo: null, versions: [] });
    const submitted = await act(maker(), v1, 'submit');
    expect(submitted.status).toBe(200);
    const inReview = submitted.body as VersionBody;
    expect(inReview.status).toBe('IN_REVIEW');
    expect(inReview.verificationCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(inReview.stampedSha256).toBeNull();
    expect(await statusOf(booking.id)).toBe('REPORT_IN_REVIEW');

    // The release waits for the stamped copy, and for every item of the review checklist.
    const tooEarly = await act(maker(), inReview, 'release');
    expect(tooEarly.status).toBe(409);
    expect(await stamp()).toEqual({ stamped: 1, failed: 0 });
    const stamped = await versionOf(maker(), booking.id, v1.id);
    expect(stamped.stampedSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(stamped.stampedSha256).not.toBe(stamped.originalSha256);
    const unsigned = await act(maker(), stamped, 'release', {
      reviewChecklist: { ...SIGNED.reviewChecklist, sampleIdentityConfirmed: false },
    });
    expect(unsigned.status).toBe(422);

    const published = await act(maker(), stamped, 'release');
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ status: 'RELEASED', signedByUserId: maker().id });
    expect(await statusOf(booking.id)).toBe('REPORT_RELEASED');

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

  it('reopens a version with comments (T-20), and the lab makes a new draft', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    const inReview = (await act(maker(), v1, 'submit')).body as VersionBody;
    const noComments = await t.api.post(`/v1/report-versions/${v1.id}/reopen`, {
      token: await tokenOf(maker()),
      body: {},
      headers: { 'If-Match': `"${String(inReview.lockVersion)}"` },
      invalidRequest: 'comments are required',
    });
    expect(noComments.status).toBe(422);
    const returned = await act(maker(), inReview, 'reopen', { comments: 'Page 2 is missing.' });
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

  it('refuses a draft in the wrong state, a second open draft, a sample that is not the booking’s or does not match, and an unbooked line', async () => {
    const booking = await underTest();
    const other = await underTest();
    const foreign = await draft(booking, { sampleId: other.bind.sampleId });
    expect(foreign.status).toBe(422);
    for (const wrong of [
      { confirmedBookingNo: other.bind.confirmedBookingNo },
      { confirmedBatchNo: 'WRONG' },
    ]) {
      expect((await draft(booking, wrong)).status).toBe(422);
    }
    const notAUlr = await draft(booking, { ulrNo: '7GQ2X9KD4M1TRV8B' });
    expect(notAUlr.status).toBe(422);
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
        ...booking.bind,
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
    const foreignMaker = w.labB.user('LAB_USER');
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
      expect.arrayContaining(['T-09', 'T-11', 'T-13', 'T-18']),
    );
    expect(entries.some((entry) => entry.custodyEventType === 'INTAKE_ACCEPTED')).toBe(true);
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
    expect((await versionOf(maker(), booking.id, v1.id)).stampedSha256).toBeNull();
  });

  it('verifies a released report publicly, and completes the booking 15 days later (T-23)', async () => {
    const booking = await underTest();
    const v1 = (await draft(booking)).body as VersionBody;
    const inReview = (await act(maker(), v1, 'submit')).body as VersionBody;
    const code = inReview.verificationCode ?? '';
    const verify = (value: string) => t.api.get(`/v1/public/verify/${value}`);

    // In review: the code proves nothing yet.
    expect((await verify(code)).body).toEqual({ result: 'NOT_FOUND', report: null });
    await stamp();
    const ready = await versionOf(maker(), booking.id, v1.id);
    expect((await act(maker(), ready, 'release')).status).toBe(200);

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
    const malformed = await t.api.get('/v1/public/verify/x', {
      invalidRequest: 'not the shape of a ULR or a code',
    });
    expect(malformed.status).toBe(422);
    // The ULR printed on the report verifies it too, also as people type it (H-04).
    const { ulrNo } = (
      await t.api.get(`/v1/bookings/${booking.id}/report`, {
        token: await tokenOf(maker()),
      })
    ).body as ReportViewBody;
    expect((await verify(ulrNo ?? '')).body).toMatchObject({ result: 'GENUINE_CURRENT' });
    expect((await verify((ulrNo ?? '').toLowerCase())).body).toMatchObject({
      result: 'GENUINE_CURRENT',
    });

    // The dispute window (15 days) ends: the worker's timer completes the booking (T-23).
    t.clock.advance((15 * 24 + 1) * 60 * 60 * 1000);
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
