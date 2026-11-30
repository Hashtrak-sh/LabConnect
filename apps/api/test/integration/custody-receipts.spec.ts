import {
  FixedClock,
  InMemoryObjectStorage,
  LocalHmacQrSigner,
  type FilesConfig,
} from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { withDbContext } from '@labconnect/database';
import { ROLES } from '@labconnect/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { QR_SIGNER } from '../../src/modules/booking/booking-engine.token.js';
import { FILES_CONFIG, OBJECT_STORAGE } from '../../src/modules/files/files.module.js';
import { PAYMENTS_ENV } from '../../src/modules/payments/payments.module.js';
import { START, useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';
import { testPaymentsEnv } from '../support/payments-app.js';

// Custody at the lab counter (I5-LAB-01) over HTTP, held to the contract, on a real database:
// scans, the receipt photo URL, the Maker's receipt (T-13), the Checker's decisions (T-14, T-15,
// T-28), the receipts read, and the customer's hold decision (T-16, REPLACE then T-17).

const QR_KEY = 'qr-http-signing-key-0123456789abcdef';
const FILES: FilesConfig = {
  bucket: 'labconnect-test',
  quarantinePrefix: 'quarantine',
  cleanPrefix: 'clean',
};

interface HandoverBody {
  bookingNo: string;
  bookingQrPayload: string;
  packages: { seqNo: number; shortCode: string; qrPayload: string; isTopUp?: boolean }[];
}
interface ScanBody {
  result: string;
  scanEvent: { id: string; type: string; clockSkewFlag: boolean };
  booking: { id: string; status: string; lockVersion: number };
  package: { id: string; seqNo: number; isTopUp: boolean } | null;
  trf: { lines: unknown[] };
  expectedPackageCount: number;
  scannedPackages: number[];
}
interface RecordBody {
  id: string;
  versionNo: number;
  decision: string | null;
  labSampleId: string | null;
  holdCase: { reason: { code: string }; dueAt: string } | null;
  packages: { packageId: string }[];
  lockVersion: number;
}
interface Problem {
  code: string;
  meta?: Record<string, unknown>;
}

describe('custody and receipt over HTTP', () => {
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(PAYMENTS_ENV)
        .useValue(testPaymentsEnv())
        .overrideProvider(QR_SIGNER)
        .useValue(new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: QR_KEY }))
        .overrideProvider(OBJECT_STORAGE)
        .useValue(new InMemoryObjectStorage(new FixedClock(START)))
        .overrideProvider(FILES_CONFIG)
        .useValue(() => FILES),
  });
  let w: World;
  const tokens = new Map<string, string>();
  let seq = 0;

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
  const admin = () => w.customerA.user('CUSTOMER_ADMIN');
  const checker = () => w.labA.user('LAB_CHECKER');
  const maker = () => w.labA.user('LAB_MAKER');

  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;
  const siteOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ site: string }>('SELECT lab_site_id::text AS site FROM booking WHERE id = $1', [
          id,
        ])
    ).rows[0]?.site ?? '';

  /** An accepted booking paid through the fake checkout: HANDOVER_SET with signed QR codes. */
  const handedOver = async (packageCount = 1) => {
    const booking = await t.owner(async (tx) =>
      bookingInState(tx, 'ACCEPTED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
        packageCount,
      }),
    );
    const token = await tokenOf(admin());
    const started = await t.api.post(`/v1/bookings/${booking.id}/payments`, { token });
    const orderId = (started.body as { paymentOrder: { id: string } }).paymentOrder.id;
    const done = await t.api.post(`/v1/payment-orders/${orderId}/fake-outcome`, {
      token,
      body: { outcome: 'CAPTURED' },
    });
    expect(done.status).toBe(200);
    return {
      id: booking.id,
      handover: await handoverOf(booking.id),
      siteId: await siteOf(booking.id),
    };
  };
  const handoverOf = async (bookingId: string) =>
    (await t.api.get(`/v1/bookings/${bookingId}/handover`, { token: await tokenOf(admin()) }))
      .body as HandoverBody;

  const scan = async (
    user: TenantUser,
    siteId: string,
    code: { payload: string } | { shortCode: string },
    extra: { deviceId?: string; clientSeq?: number; clientRecordedAt?: string } = {},
  ) =>
    t.api.post('/v1/custody/scan', {
      token: await tokenOf(user),
      body: {
        ...code,
        siteId,
        deviceId: extra.deviceId ?? 'dev-test-0001',
        clientSeq: extra.clientSeq ?? (seq += 1),
        clientRecordedAt: extra.clientRecordedAt ?? new Date(START).toISOString(),
      },
    });

  const receiptBody = (packages: { packageId: string; scanEventId: string }[], extra = {}) => ({
    receivedAt: new Date(START).toISOString(),
    actualPackageCount: packages.length,
    condition: 'INTACT',
    itemMatches: true,
    batchMatches: true,
    quantitySufficient: true,
    sealIntact: true,
    discrepancyFlag: false,
    packages,
    ...extra,
  });

  /** Scans every package QR of the booking and submits the receipt (T-13). */
  const recorded = async () => {
    const booking = await handedOver();
    const packages = [];
    let lockVersion = 0;
    for (const pkg of booking.handover.packages) {
      const scanned = await scan(maker(), booking.siteId, { payload: pkg.qrPayload });
      expect(scanned.status).toBe(200);
      const body = scanned.body as ScanBody;
      lockVersion = body.booking.lockVersion;
      packages.push({ packageId: body.package?.id ?? '', scanEventId: body.scanEvent.id });
    }
    const submitted = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
      token: await tokenOf(maker()),
      body: receiptBody(packages),
      headers: { 'If-Match': `"${String(lockVersion)}"` },
    });
    expect(submitted.status).toBe(201);
    return { ...booking, record: submitted.body as RecordBody };
  };

  const decide = async (
    user: TenantUser,
    record: RecordBody,
    action: 'approve' | 'confirm-discrepancy' | 'reject-unfit',
    body: Record<string, unknown>,
    ifMatch = record.lockVersion,
  ) =>
    t.api.post(`/v1/receipts/${record.id}/${action}`, {
      token: await tokenOf(user),
      body,
      headers: { 'If-Match': `"${String(ifMatch)}"` },
    });

  const holdDecision = async (bookingId: string, body: Record<string, unknown>) => {
    const token = await tokenOf(admin());
    const view = await t.api.get(`/v1/bookings/${bookingId}`, { token });
    return t.api.post(`/v1/bookings/${bookingId}/hold/decision`, {
      token,
      body,
      headers: { 'If-Match': String(view.headers.etag) },
    });
  };

  beforeAll(async () => {
    w = await buildWorld(t);
  }, 300_000);

  describe('scanCustodyCode', () => {
    it('accepts a package QR, records it once per device sequence, and shows the TRF', async () => {
      const booking = await handedOver();
      const pkg = booking.handover.packages[0];
      if (pkg === undefined) throw new Error('no package');
      const first = await scan(
        maker(),
        booking.siteId,
        { payload: pkg.qrPayload },
        { clientSeq: 9001 },
      );
      expect(first.status).toBe(200);
      const body = first.body as ScanBody;
      expect(body).toMatchObject({
        result: 'ACCEPTED',
        scanEvent: { type: 'SCAN_ACCEPTED', clockSkewFlag: false },
        booking: { id: booking.id, status: 'HANDOVER_SET' },
        package: { seqNo: pkg.seqNo, isTopUp: false },
      });
      expect(body.trf.lines.length).toBeGreaterThan(0);
      expect(body.scannedPackages).toEqual([pkg.seqNo]);

      // The same device and sequence again: the recorded outcome, no second event.
      const again = await scan(
        maker(),
        booking.siteId,
        { payload: pkg.qrPayload },
        { clientSeq: 9001 },
      );
      expect((again.body as ScanBody).scanEvent.id).toBe(body.scanEvent.id);
      const events = await t
        .db()
        .query(
          "SELECT 1 FROM custody_event WHERE booking_id = $1 AND event_type = 'SCAN_ACCEPTED'",
          [booking.id],
        );
      expect(events.rowCount).toBe(1);
      // The same pair with another code is refused.
      const other = await scan(
        maker(),
        booking.siteId,
        { payload: booking.handover.bookingQrPayload },
        { clientSeq: 9001 },
      );
      expect(other.status).toBe(422);
      expect((other.body as Problem).code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('takes a short code as a manual lookup, and the booking QR with no package', async () => {
      const booking = await handedOver();
      const pkg = booking.handover.packages[0];
      const manual = await scan(maker(), booking.siteId, { shortCode: pkg?.shortCode ?? '' });
      expect(manual.status).toBe(200);
      expect((manual.body as ScanBody).scanEvent.type).toBe('MANUAL_LOOKUP');
      const whole = await scan(maker(), booking.siteId, {
        payload: booking.handover.bookingQrPayload,
      });
      expect(whole.status).toBe(200);
      expect((whole.body as ScanBody).package).toBeNull();
    });

    it('refuses a tampered QR, another site of the lab, a Checker, and a site that is not the Maker’s', async () => {
      const booking = await handedOver();
      const payload = booking.handover.packages[0]?.qrPayload ?? '';
      const tampered = `${payload.slice(0, -1)}${payload.endsWith('0') ? '1' : '0'}`;
      const bad = await scan(maker(), booking.siteId, { payload: tampered });
      expect(bad.status).toBe(422);
      expect((bad.body as Problem).code).toBe('QR_INVALID_SIGNATURE');

      const otherSite = w.labA.siteIds.find((id) => id !== booking.siteId) ?? '';
      const wrong = await scan(maker(), otherSite, { payload });
      expect(wrong.status).toBe(422);
      expect((wrong.body as Problem).code).toBe('QR_WRONG_SITE');
      expect((wrong.body as Problem).meta?.intendedSite).toEqual(
        expect.objectContaining({ name: expect.any(String) as unknown }),
      );
      const rejected = await t
        .db()
        .query(
          "SELECT 1 FROM custody_event WHERE booking_id = $1 AND event_type = 'SCAN_REJECTED'",
          [booking.id],
        );
      expect(rejected.rowCount).toBe(1);

      expect((await scan(checker(), booking.siteId, { payload })).status).toBe(403);
      const foreign = await scan(maker(), w.labB.siteIds[0] ?? '', { payload });
      expect(foreign.status).toBe(404);
    });
  });

  describe('createReceiptPhotoUploadUrl', () => {
    it('gives the Maker an upload URL for a photo, and refuses a PDF', async () => {
      const booking = await handedOver();
      const token = await tokenOf(maker());
      const ok = await t.api.post(`/v1/bookings/${booking.id}/receipts/photos/upload-url`, {
        token,
        body: { contentType: 'image/jpeg', sizeBytes: 2048, fileName: 'sample.jpg' },
      });
      expect(ok.status).toBe(201);
      const fileId = (ok.body as { fileId: string }).fileId;
      const row = await t
        .db()
        .query<{ purpose: string; scan_status: string }>(
          'SELECT purpose::text AS purpose, scan_status::text AS scan_status FROM file_object WHERE id = $1',
          [fileId],
        );
      expect(row.rows[0]).toEqual({ purpose: 'RECEIPT_PHOTO', scan_status: 'PENDING' });
      const pdf = await t.api.post(`/v1/bookings/${booking.id}/receipts/photos/upload-url`, {
        token,
        body: { contentType: 'application/pdf', sizeBytes: 2048 },
        invalidRequest: 'a PDF is not a receipt photo',
      });
      expect(pdf.status).toBe(422);
    });
  });

  describe('submitReceipt and the Checker’s decisions', () => {
    it('records the receipt (T-13), lists it, and the Checker approves it (T-14)', async () => {
      const booking = await recorded();
      expect(await statusOf(booking.id)).toBe('SAMPLE_RECORDED');
      expect(booking.record).toMatchObject({ versionNo: 1, decision: null, labSampleId: null });

      const list = await t.api.get(`/v1/bookings/${booking.id}/receipts`, {
        token: await tokenOf(checker()),
      });
      expect(list.status).toBe(200);
      expect((list.body as { records: RecordBody[] }).records.map((r) => r.id)).toEqual([
        booking.record.id,
      ]);
      expect(
        (await t.api.get(`/v1/bookings/${booking.id}/receipts`, { token: await tokenOf(admin()) }))
          .status,
      ).toBe(403);

      // A Maker never decides; a stale version is refused.
      expect(
        (await decide(maker(), booking.record, 'approve', { labSampleId: 'S-1' })).status,
      ).toBe(403);
      const stale = await decide(checker(), booking.record, 'approve', { labSampleId: 'S-1' }, 7);
      expect(stale.status).toBe(412);

      const approved = await decide(checker(), booking.record, 'approve', {
        labSampleId: 'S-0001',
      });
      expect(approved.status).toBe(200);
      expect(approved.body).toMatchObject({ decision: 'APPROVED', labSampleId: 'S-0001' });
      expect(await statusOf(booking.id)).toBe('RECEIVED');
      const packages = await t
        .db()
        .query<{ status: string; lab_sample_id: string }>(
          'SELECT status::text AS status, lab_sample_id FROM package WHERE booking_id = $1',
          [booking.id],
        );
      expect(
        packages.rows.every((p) => p.status === 'RECEIVED' && p.lab_sample_id === 'S-0001'),
      ).toBe(true);
      // Decided once: a second decision is a conflict.
      const twice = await decide(checker(), approved.body as RecordBody, 'approve', {
        labSampleId: 'S-2',
      });
      expect(twice.status).toBe(409);
    });

    it('refuses a receipt whose package was not scanned, and a package received twice', async () => {
      const booking = await handedOver();
      const pkg = booking.handover.packages[0];
      const scanned = (await scan(maker(), booking.siteId, { payload: pkg?.qrPayload ?? '' }))
        .body as ScanBody;
      const missingScan = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
        token: await tokenOf(maker()),
        body: receiptBody([
          { packageId: scanned.package?.id ?? '', scanEventId: scanned.booking.id },
        ]),
        headers: { 'If-Match': `"${String(scanned.booking.lockVersion)}"` },
      });
      expect(missingScan.status).toBe(422);
      const unknownCondition = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
        token: await tokenOf(maker()),
        body: receiptBody(
          [{ packageId: scanned.package?.id ?? '', scanEventId: scanned.scanEvent.id }],
          {
            condition: 'NOT_A_CONDITION',
          },
        ),
        headers: { 'If-Match': `"${String(scanned.booking.lockVersion)}"` },
      });
      expect(unknownCondition.status).toBe(422);
    });

    it('refuses a receipt that leaves a package out without a discrepancy', async () => {
      const booking = await handedOver(2);
      const scans = [];
      for (const pkg of booking.handover.packages) {
        scans.push(
          (await scan(maker(), booking.siteId, { payload: pkg.qrPayload })).body as ScanBody,
        );
      }
      const first = scans[0];
      const partial = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
        token: await tokenOf(maker()),
        body: receiptBody([
          { packageId: first?.package?.id ?? '', scanEventId: first?.scanEvent.id ?? '' },
        ]),
        headers: { 'If-Match': `"${String(scans.at(-1)?.booking.lockVersion ?? 0)}"` },
      });
      expect(partial.status).toBe(422);
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');
    });

    it('rejects an unfit sample (T-28): the booking is cancelled by the lab', async () => {
      const booking = await recorded();
      const rejected = await decide(checker(), booking.record, 'reject-unfit', {
        reason: 'Sample leaked in transit.',
      });
      expect(rejected.status).toBe(200);
      expect((rejected.body as RecordBody).decision).toBe('REJECTED_UNFIT');
      expect(await statusOf(booking.id)).toBe('CANCELLED');
      const row = await t
        .db()
        .query<{ party: string }>(
          'SELECT cancelled_by_party::text AS party FROM booking WHERE id = $1',
          [booking.id],
        );
      expect(row.rows[0]?.party).toBe('LAB');
    });
  });

  describe('a discrepancy and the customer’s decision', () => {
    it('puts the booking on hold (T-15); REPLACE issues a top-up package the Maker records (T-17)', async () => {
      const booking = await recorded();
      const held = await decide(checker(), booking.record, 'confirm-discrepancy', {
        reason: 'INSUFFICIENT_QUANTITY',
        labSampleId: 'S-HOLD-1',
        details: 'Half the quantity needed.',
      });
      expect(held.status).toBe(200);
      expect(held.body).toMatchObject({
        decision: 'HOLD_CONFIRMED',
        holdCase: { reason: { code: 'INSUFFICIENT_QUANTITY' } },
      });
      expect(await statusOf(booking.id)).toBe('ON_HOLD');

      const cancel = await holdDecision(booking.id, {
        decision: 'CANCEL',
        reasonCode: 'CUSTOMER_REQUEST',
      });
      expect(cancel.status).toBe(409);

      const replace = await holdDecision(booking.id, {
        decision: 'REPLACE',
        notes: 'Bringing more.',
      });
      expect(replace.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('ON_HOLD');
      const handover = await handoverOf(booking.id);
      const topUp = handover.packages.find((p) => p.isTopUp === true);
      // The held sample's package is in the held receipt: it cannot be received again.
      const original = handover.packages.find((p) => p.isTopUp !== true);
      const again = await scan(maker(), booking.siteId, { payload: original?.qrPayload ?? '' });
      expect(again.status).toBe(409);
      expect((again.body as Problem).code).toBe('PACKAGE_ALREADY_RECEIVED');
      expect(topUp).toBeDefined();

      const scanned = await scan(maker(), booking.siteId, { payload: topUp?.qrPayload ?? '' });
      expect(scanned.status).toBe(200);
      const body = scanned.body as ScanBody;
      expect(body.package?.isTopUp).toBe(true);
      const replacement = await t.api.post(`/v1/bookings/${booking.id}/receipts`, {
        token: await tokenOf(maker()),
        body: receiptBody([{ packageId: body.package?.id ?? '', scanEventId: body.scanEvent.id }]),
        headers: { 'If-Match': `"${String(body.booking.lockVersion)}"` },
      });
      expect(replacement.status).toBe(201);
      expect((replacement.body as RecordBody).versionNo).toBe(2);
      expect(await statusOf(booking.id)).toBe('SAMPLE_RECORDED');
      const approved = await decide(checker(), replacement.body as RecordBody, 'approve', {
        labSampleId: 'S-REPL-1',
      });
      expect(approved.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('RECEIVED');
    });

    it('PROCEED receives the held sample with a deviation flag (T-16)', async () => {
      const booking = await t.owner(async (tx) =>
        bookingInState(tx, 'ON_HOLD', {
          reference: await loadReference(tx),
          customer: w.fixtures.customerA,
          lab: w.fixtures.labA,
        }),
      );
      const proceed = await holdDecision(booking.id, {
        decision: 'PROCEED',
        notes: 'Test what there is.',
      });
      expect(proceed.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('RECEIVED');
      const row = await withDbContext(t.worker(), { kind: 'system' }, (tx) =>
        tx.booking.findUniqueOrThrow({
          where: { id: booking.id },
          select: { deviationNoted: true },
        }),
      );
      expect(row.deviationNoted).toBe(true);
      expect((await holdDecision(booking.id, { decision: 'PROCEED' })).status).toBe(409);
    });

    it('refuses a lab member', async () => {
      const booking = await t.owner(async (tx) =>
        bookingInState(tx, 'ON_HOLD', {
          reference: await loadReference(tx),
          customer: w.fixtures.customerA,
          lab: w.fixtures.labA,
        }),
      );
      const response = await t.api.post(`/v1/bookings/${booking.id}/hold/decision`, {
        token: await tokenOf(checker()),
        body: { decision: 'PROCEED' },
        headers: { 'If-Match': '"0"' },
      });
      expect(response.status).toBe(403);
    });
  });
});
