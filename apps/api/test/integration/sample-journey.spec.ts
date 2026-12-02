import { createHash } from 'node:crypto';
import { FixedClock, InMemoryObjectStorage, type FilesConfig } from '@labconnect/core';
import { bookingInState, loadReference } from '@labconnect/database/test-utils';
import { withDbContext } from '@labconnect/database';
import { beforeAll, describe, expect, it } from 'vitest';
import { FILES_CONFIG, OBJECT_STORAGE } from '../../src/modules/files/files.module.js';
import { PAYMENTS_ENV } from '../../src/modules/payments/payments.module.js';
import { START, useIdentityApp } from '../support/identity-app.js';
import { buildWorld, type TenantUser, type World } from '../support/isolation/world.js';
import { testPaymentsEnv } from '../support/payments-app.js';

// The sample's way to the lab over HTTP, held to the contract, on a real database: the customer's
// dispatch (T-12), the lab's intake (T-13 to T-15), and the customer's answer to a deviation
// (T-16, T-17).

const FILES: FilesConfig = {
  bucket: 'labconnect-test',
  quarantinePrefix: 'quarantine',
  cleanPrefix: 'clean',
};

interface SampleBody {
  id: string;
  sampleRef: string;
  batchNo: string;
  status: string;
  labSampleId: string | null;
}
interface ViewBody {
  status: string;
  samples: SampleBody[];
  deviationNoted: boolean;
  intake: IntakeBody | null;
}
interface IntakeBody {
  id: string;
  versionNo: number;
  outcome: string;
  consentDueAt: string | null;
  consentDecision: string | null;
  photoFileIds: string[];
}
interface Problem {
  code: string;
  errors?: { path: string }[];
}

describe('dispatch and intake over HTTP', () => {
  const t = useIdentityApp({
    configure: (builder) =>
      builder
        .overrideProvider(PAYMENTS_ENV)
        .useValue(testPaymentsEnv())
        .overrideProvider(OBJECT_STORAGE)
        .useValue(new InMemoryObjectStorage(new FixedClock(START)))
        .overrideProvider(FILES_CONFIG)
        .useValue(() => FILES),
  });
  let w: World;
  const tokens = new Map<string, string>();

  const tokenOf = async (user: TenantUser): Promise<string> => {
    const known = tokens.get(user.id);
    if (known !== undefined) return known;
    const session = await t.signIn(user.email);
    tokens.set(user.id, session.accessToken);
    return session.accessToken;
  };
  const admin = () => w.customerA.user('CUSTOMER_ADMIN');
  const lab = () => w.labA.user('LAB_USER');

  const statusOf = async (id: string) =>
    (
      await t
        .db()
        .query<{ status: string }>('SELECT status::text AS status FROM booking WHERE id = $1', [id])
    ).rows[0]?.status;
  const view = async (user: TenantUser, id: string) => {
    const response = await t.api.get(`/v1/bookings/${id}`, { token: await tokenOf(user) });
    return { body: response.body as ViewBody, etag: String(response.headers.etag) };
  };

  /** A booking accepted by the lab and paid through the fake checkout: HANDOVER_SET. */
  const paid = async (sampleCount = 1) => {
    const booking = await t.owner(async (tx) =>
      bookingInState(tx, 'ACCEPTED', {
        reference: await loadReference(tx),
        customer: w.fixtures.customerA,
        lab: w.fixtures.labA,
        sampleCount,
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
    const { samples } = (await view(admin(), booking.id)).body;
    return { id: booking.id, samples, batchNo: samples[0]?.batchNo ?? '' };
  };
  type Paid = Awaited<ReturnType<typeof paid>>;

  const dispatch = async (booking: Paid, extra: Record<string, unknown> = {}, user = admin()) =>
    t.api.post(`/v1/bookings/${booking.id}/dispatch`, {
      token: await tokenOf(user),
      headers: { 'If-Match': (await view(admin(), booking.id)).etag },
      body: {
        mode: 'COURIER',
        courierName: 'DEMO Courier',
        awbNo: 'AWB-1',
        dispatchedAt: START,
        expectedArrival: '2026-11-27',
        confirmedSampleCount: booking.samples.length,
        confirmedBatchNo: booking.batchNo,
        ...extra,
      },
    });

  /** A paid booking whose customer recorded the dispatch: the lab can receive it. */
  const sent = async (sampleCount = 1) => {
    const booking = await paid(sampleCount);
    expect((await dispatch(booking)).status).toBe(200);
    return booking;
  };

  /** Marks a file CLEAN as the scan processor would. */
  const scanned = async (fileId: string, purpose: string) => {
    const digest = createHash('sha256').update(fileId).digest();
    await withDbContext(
      t.worker(),
      { kind: 'system' },
      (tx) =>
        tx.$executeRaw`
        UPDATE file_object SET scan_status = 'CLEAN', sha256 = ${digest},
               detected_content_type = 'image/jpeg', object_key = ${`clean/${purpose}/${fileId}`},
               scan_completed_at = now() WHERE id = ${fileId}::uuid`,
    );
  };

  /** A checked intake photo. */
  const photo = async (bookingId: string): Promise<string> => {
    const url = await t.api.post(`/v1/bookings/${bookingId}/intake/photos/upload-url`, {
      token: await tokenOf(lab()),
      body: { contentType: 'image/jpeg', sizeBytes: 2048 },
    });
    expect(url.status).toBe(201);
    const { fileId } = url.body as { fileId: string };
    await scanned(fileId, 'INTAKE_PHOTO');
    return fileId;
  };

  const intake = async (booking: Paid, extra: Record<string, unknown> = {}, user = lab()) =>
    t.api.post(`/v1/bookings/${booking.id}/intake`, {
      token: await tokenOf(user),
      headers: { 'If-Match': (await view(lab(), booking.id)).etag },
      body: {
        outcome: 'ACCEPTED',
        receivedAt: START,
        slipRefSeen: booking.samples[0]?.sampleRef,
        observedBatchNo: booking.batchNo,
        actualSampleCount: booking.samples.length,
        sealIntact: true,
        quantitySufficient: true,
        containerCorrect: true,
        labelLegible: true,
        conditionOk: true,
        photoFileIds: extra.photoFileIds ?? [await photo(booking.id)],
        ...extra,
      },
    });
  const deviation = {
    outcome: 'AWAITING_CONSENT',
    sealIntact: false,
    reason: 'SEAL_BROKEN',
    deviationNotes: 'The seal was broken.',
  };
  const consent = async (booking: Paid, body: Record<string, unknown>, user = admin()) =>
    t.api.post(`/v1/bookings/${booking.id}/intake/consent`, {
      token: await tokenOf(user),
      headers: { 'If-Match': (await view(admin(), booking.id)).etag },
      body,
    });

  beforeAll(async () => {
    w = await buildWorld(t);
    const reasons = await t.db().query<{ code: string }>(
      `SELECT n.code FROM md_node n JOIN md_taxonomy x ON x.id = n.taxonomy_id
          WHERE x.code = 'HOLD_REASON' AND n.status = 'ACTIVE' ORDER BY n.code`,
    );
    deviation.reason = reasons.rows[0]?.code ?? '';
  }, 300_000);

  describe('recordBookingDispatch', () => {
    it('a courier dispatch ships the booking (T-12), and a correction is a new version', async () => {
      const booking = await paid(2);
      const response = await dispatch(booking);
      expect(response.status).toBe(200);
      expect((response.body as ViewBody).status).toBe('SHIPPED');
      expect((await dispatch(booking, { awbNo: 'AWB-2' })).status).toBe(200);
      expect(await statusOf(booking.id)).toBe('SHIPPED');
      const handover = await t.api.get(`/v1/bookings/${booking.id}/handover`, {
        token: await tokenOf(lab()),
      });
      expect(handover.body).toMatchObject({ dispatch: { versionNo: 2, awbNo: 'AWB-2' } });
      const watch = await t
        .db()
        .query<{ due_at: Date }>(
          "SELECT due_at FROM timer WHERE aggregate_id = $1 AND timer_type = 'ARRIVAL_WATCH' AND status = 'PENDING'",
          [booking.id],
        );
      // The end of the expected arrival date in IST, plus two days.
      expect(watch.rows.map((row) => row.due_at.toISOString())).toEqual([
        '2026-11-29T18:29:59.999Z',
      ]);
    });

    it('takes a photo of the sealed package, once it passed its checks', async () => {
      const booking = await paid();
      const url = await t.api.post(`/v1/bookings/${booking.id}/dispatch/photo/upload-url`, {
        token: await tokenOf(admin()),
        body: { contentType: 'image/jpeg', sizeBytes: 2048 },
      });
      expect(url.status).toBe(201);
      const { fileId } = url.body as { fileId: string };
      const unscanned = await dispatch(booking, { photoFileId: fileId });
      expect((unscanned.body as Problem).code).toBe('FILE_NOT_CLEAN');
      await scanned(fileId, 'DISPATCH_PHOTO');
      const response = await dispatch(booking, { photoFileId: fileId });
      expect(response.status).toBe(200);
    });

    it('an in-person dispatch changes no state', async () => {
      const booking = await paid();
      const response = await dispatch(booking, {
        mode: 'IN_PERSON',
        courierName: null,
        awbNo: null,
      });
      expect(response.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');
    });

    it('refuses a wrong count or batch, a courier without an AWB, a lab user and an unpaid booking', async () => {
      const booking = await paid();
      const count = await dispatch(booking, { confirmedSampleCount: 2 });
      expect(count.status).toBe(422);
      expect((count.body as Problem).errors?.[0]?.path).toBe('confirmedSampleCount');
      expect((await dispatch(booking, { confirmedBatchNo: 'WRONG' })).status).toBe(422);
      expect((await dispatch(booking, { awbNo: null })).status).toBe(422);
      expect((await dispatch(booking, {}, lab())).status).toBe(403);
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');
      const unpaid = await t.owner(async (tx) =>
        bookingInState(tx, 'ACCEPTED', {
          reference: await loadReference(tx),
          customer: w.fixtures.customerA,
          lab: w.fixtures.labA,
        }),
      );
      const early = await dispatch({ ...booking, id: unpaid.id });
      expect(early.status).toBe(409);
    });
  });

  describe('recordIntake', () => {
    it('accepts a matching sample (T-13) under the lab’s sample ids', async () => {
      const booking = await sent(2);
      const response = await intake(booking, {
        labSampleIds: [{ sampleId: booking.samples[0]?.id, labSampleId: 'LAB-0001' }],
      });
      expect(response.status).toBe(201);
      const recorded = response.body as IntakeBody;
      expect(recorded).toMatchObject({ versionNo: 1, outcome: 'ACCEPTED' });
      expect(recorded.photoFileIds).toHaveLength(1);
      const { body, etag } = await view(admin(), booking.id);
      expect(response.headers.etag).toBe(etag);
      expect(body.status).toBe('RECEIVED');
      expect(body.samples.map((sample) => sample.status)).toEqual(['RECEIVED', 'RECEIVED']);
      expect(body.samples[0]?.labSampleId).toBe('LAB-0001');
      // The sample the lab did not number got an id of its own.
      expect(body.samples[1]?.labSampleId).toBeTruthy();
      const list = await t.api.get(`/v1/bookings/${booking.id}/intakes`, {
        token: await tokenOf(admin()),
      });
      expect((list.body as { intakes: IntakeBody[] }).intakes.map((i) => i.id)).toEqual([
        recorded.id,
      ]);
      // Recorded once.
      const again = await t.api.post(`/v1/bookings/${booking.id}/intake/photos/upload-url`, {
        token: await tokenOf(lab()),
        body: { contentType: 'image/jpeg', sizeBytes: 2048 },
      });
      expect(again.status).toBe(409);
    });

    it('blocks acceptance of any mismatch, and names each (G-01)', async () => {
      const booking = await sent();
      const response = await intake(booking, {
        actualSampleCount: 2,
        observedBatchNo: 'WRONG',
        labelLegible: false,
      });
      expect(response.status).toBe(422);
      const problem = response.body as Problem;
      expect(problem.code).toBe('INTAKE_MISMATCH');
      expect(problem.errors?.map((error) => error.path).sort()).toEqual([
        'actualSampleCount',
        'labelLegible',
        'observedBatchNo',
      ]);
      expect(await statusOf(booking.id)).toBe('SHIPPED');
    });

    it('waits for the dispatch, by courier or in person (F-02)', async () => {
      const booking = await paid();
      const refused = await t.api.post(`/v1/bookings/${booking.id}/intake/photos/upload-url`, {
        token: await tokenOf(lab()),
        body: { contentType: 'image/jpeg', sizeBytes: 2048 },
      });
      expect(refused.status).toBe(409);
      for (const body of [{}, deviation, { ...deviation, outcome: 'REJECTED' }]) {
        const response = await intake(booking, { ...body, photoFileIds: [booking.id] });
        expect(response.status).toBe(409);
        expect(response.body).toMatchObject({
          code: 'INVALID_STATE_TRANSITION',
          meta: { dispatchRecorded: false },
        });
      }
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');
      await dispatch(booking, { mode: 'IN_PERSON', courierName: null, awbNo: null });
      expect((await intake(booking)).status).toBe(201);
      expect(await statusOf(booking.id)).toBe('RECEIVED');
    });

    it('refuses another booking’s slip, an unscanned photo, a stale version and the customer', async () => {
      const booking = await sent();
      expect((await intake(booking, { slipRefSeen: 'LC-0000-0000000-S1' })).status).toBe(422);
      const pending = await t.api.post(`/v1/bookings/${booking.id}/intake/photos/upload-url`, {
        token: await tokenOf(lab()),
        body: { contentType: 'image/jpeg', sizeBytes: 2048 },
      });
      const unscanned = await intake(booking, {
        photoFileIds: [(pending.body as { fileId: string }).fileId],
      });
      expect((unscanned.body as Problem).code).toBe('FILE_NOT_CLEAN');
      const { etag } = await view(lab(), booking.id);
      const stale = await t.api.post(`/v1/bookings/${booking.id}/intake`, {
        token: await tokenOf(lab()),
        headers: { 'If-Match': `"${String(Number(etag.replaceAll('"', '')) + 5)}"` },
        body: {
          outcome: 'REJECTED',
          receivedAt: START,
          actualSampleCount: 1,
          sealIntact: true,
          quantitySufficient: true,
          containerCorrect: true,
          labelLegible: true,
          conditionOk: true,
          reason: deviation.reason,
          deviationNotes: 'Leaked.',
          photoFileIds: [await photo(booking.id)],
        },
      });
      expect(stale.status).toBe(412);
      expect((await intake(booking, {}, admin())).status).toBe(403);
      const pdf = await t.api.post(`/v1/bookings/${booking.id}/intake/photos/upload-url`, {
        token: await tokenOf(lab()),
        body: { contentType: 'application/pdf', sizeBytes: 2048 },
        invalidRequest: 'a PDF is not a photo',
      });
      expect(pdf.status).toBe(422);
    });

    it('answers an intake the device sends twice with the one it recorded (E31)', async () => {
      const booking = await sent();
      const clientRequestId = `dev-${booking.id}`;
      const first = await intake(booking, { clientRequestId });
      expect(first.status).toBe(201);
      const again = await t.api.post(`/v1/bookings/${booking.id}/intake`, {
        token: await tokenOf(lab()),
        headers: { 'If-Match': (await view(lab(), booking.id)).etag },
        body: {
          outcome: 'ACCEPTED',
          receivedAt: START,
          observedBatchNo: booking.batchNo,
          actualSampleCount: 1,
          sealIntact: true,
          quantitySufficient: true,
          containerCorrect: true,
          labelLegible: true,
          conditionOk: true,
          photoFileIds: (first.body as IntakeBody).photoFileIds,
          clientRequestId,
        },
      });
      expect(again.status).toBe(201);
      expect((again.body as IntakeBody).id).toBe((first.body as IntakeBody).id);
    });

    it('refuses one lab sample id for two samples', async () => {
      const booking = await sent(2);
      const response = await intake(booking, {
        labSampleIds: booking.samples.map(({ id }) => ({ sampleId: id, labSampleId: 'SAME' })),
      });
      expect(response.status).toBe(422);
    });

    it('rejects a sample (T-15): the booking ends and its slot is free', async () => {
      const booking = await sent();
      const response = await intake(booking, { ...deviation, outcome: 'REJECTED' });
      expect(response.status).toBe(201);
      expect(await statusOf(booking.id)).toBe('INTAKE_REJECTED');
      const holds = await t
        .db()
        .query('SELECT 1 FROM slot_hold WHERE booking_id = $1 AND released_at IS NULL', [
          booking.id,
        ]);
      expect(holds.rowCount).toBe(0);
    });
  });

  describe('decideIntakeDeviation', () => {
    const held = async (extra: (booking: Paid) => Record<string, unknown> = () => ({})) => {
      const booking = await sent();
      const response = await intake(booking, { ...deviation, ...extra(booking) });
      expect(response.status).toBe(201);
      expect((response.body as IntakeBody).consentDueAt).not.toBeNull();
      expect(await statusOf(booking.id)).toBe('ON_HOLD');
      return booking;
    };

    it('PROCEED receives the sample with a deviation flag (T-16), once', async () => {
      const booking = await held(({ samples }) => ({
        labSampleIds: [{ sampleId: samples[0]?.id, labSampleId: 'LAB-HELD-1' }],
      }));
      expect((await consent(booking, { decision: 'PROCEED' }, lab())).status).toBe(403);
      const response = await consent(booking, { decision: 'PROCEED', notes: 'Go ahead.' });
      expect(response.status).toBe(200);
      const body = response.body as ViewBody;
      expect(body).toMatchObject({
        status: 'RECEIVED',
        deviationNoted: true,
        intake: { outcome: 'ACCEPTED_WITH_DEVIATION', consentDecision: 'PROCEED' },
      });
      // The id the lab gave it while the booking was on hold.
      expect(body.samples[0]?.labSampleId).toBe('LAB-HELD-1');
      expect((await consent(booking, { decision: 'PROCEED' })).status).toBe(409);
    });

    it('REPLACE waits for another sample (T-17), whose intake is a new version', async () => {
      const booking = await held();
      const response = await consent(booking, { decision: 'REPLACE' });
      expect(response.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('HANDOVER_SET');
      // A new deadline, and no dispatch of the new sample yet.
      const handover = await t.api.get(`/v1/bookings/${booking.id}/handover`, {
        token: await tokenOf(admin()),
      });
      const { dispatch: resent, dropDeadlineAt } = handover.body as {
        dispatch: unknown;
        dropDeadlineAt: string;
      };
      expect(resent).toBeNull();
      expect(Date.parse(dropDeadlineAt)).toBeGreaterThan(Date.parse(START));
      expect((await intake(booking, { photoFileIds: [booking.id] })).status).toBe(409);
      t.clock.advance(1000);
      expect((await dispatch(booking)).status).toBe(200);
      const second = await intake(booking);
      expect(second.status).toBe(201);
      expect(second.body).toMatchObject({ versionNo: 2, outcome: 'ACCEPTED' });
      expect(await statusOf(booking.id)).toBe('RECEIVED');
    });

    it('CANCEL needs a reason and waits for the refunds work', async () => {
      const booking = await held();
      const bare = await t.api.post(`/v1/bookings/${booking.id}/intake/consent`, {
        token: await tokenOf(admin()),
        headers: { 'If-Match': '"0"' },
        body: { decision: 'CANCEL' },
      });
      expect(bare.status).toBe(422);
      const cancel = await consent(booking, {
        decision: 'CANCEL',
        reasonCode: 'CUSTOMER_REQUEST',
      });
      expect(cancel.status).toBe(409);
      expect(await statusOf(booking.id)).toBe('ON_HOLD');
    });
  });
});
