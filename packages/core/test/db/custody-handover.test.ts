import { describe, expect, it } from 'vitest';
import {
  bookingQrPayload,
  dropDeadlineFor,
  LocalHmacQrSigner,
  packageQrPayload,
} from '../../src/index.js';
import { NOW } from './booking-support.js';
import { HOUR, usePaymentsHarness } from './payments-support.js';

// T-11 IssueHandover (I4-CUS-01): run by the payments intake right after T-09, as the system.

type PackageRow = {
  seq_no: number;
  total_packages: number;
  short_code: string;
  label_version: number;
  qr_payload: string;
  signing_key_id: string;
  status: string;
};

describe('T-11: the handover issued after a captured payment', () => {
  const h = usePaymentsHarness();

  const paid = async (columns: Record<string, unknown> = {}) => {
    const bookingId = await h.placeBooking('ACCEPTED', {
      payment_due_at: new Date(new Date(NOW).getTime() + 24 * HOUR),
      ...columns,
    });
    const { orderId } = await h.startPayment(bookingId);
    const ref = h.gateway.orderRefFor(orderId) ?? '';
    await h.deliver(h.gateway.completePayment(ref, { eventId: `cap-${bookingId}` }));
    await h.processAll();
    return bookingId;
  };

  const packagesOf = (bookingId: string) =>
    h.rows<PackageRow>(
      `SELECT seq_no, total_packages, short_code, label_version, qr_payload, signing_key_id,
              status::text AS status
         FROM package WHERE booking_id = $1 ORDER BY seq_no`,
      [bookingId],
    );

  it('issues one package per declared package with a signed QR and a short code', async () => {
    const bookingId = await paid({ declared_package_count: 3 });
    expect(await h.bookingStatus(bookingId)).toBe('HANDOVER_SET');
    const [booking] = await h.rows<{ booking_no: string }>(
      'SELECT booking_no FROM booking WHERE id = $1',
      [bookingId],
    );
    const bookingNo = booking?.booking_no ?? '';
    const packages = await packagesOf(bookingId);
    expect(packages.map((p) => [p.seq_no, p.total_packages, p.label_version, p.status])).toEqual([
      [1, 3, 1, 'ISSUED'],
      [2, 3, 1, 'ISSUED'],
      [3, 3, 1, 'ISSUED'],
    ]);
    for (const pkg of packages) {
      expect(pkg.short_code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
      expect(pkg.signing_key_id).toBe('k1');
      // The payload is ids and a MAC only, and the MAC is the signer's.
      expect(pkg.qr_payload).toBe(
        await packageQrPayload(
          h.qrSigner,
          { keyId: 'k1', kmsKeyArn: '' },
          { bookingNo, seqNo: pkg.seq_no, totalPackages: 3, labelVersion: 1 },
        ),
      );
      expect(pkg.qr_payload).toMatch(
        new RegExp(
          `^LC1\\.P\\.${bookingNo}\\.${String(pkg.seq_no)}-3\\.1\\.k1\\.[0-9A-HJKMNP-TV-Z]{26}$`,
        ),
      );
    }
    expect(new Set(packages.map((p) => p.short_code)).size).toBe(3);
    const events = await h.rows<{ event_type: string; actor_user_id: string | null }>(
      `SELECT event_type::text AS event_type, actor_user_id FROM custody_event WHERE booking_id = $1`,
      [bookingId],
    );
    expect(events).toEqual(
      Array.from({ length: 3 }, () => ({ event_type: 'QR_ISSUED', actor_user_id: null })),
    );
    const [history] = await h.rows<{ actor_party: string }>(
      `SELECT actor_party::text AS actor_party FROM booking_status_history
        WHERE booking_id = $1 AND transition_id = 'T-11'`,
      [bookingId],
    );
    expect(history).toEqual({ actor_party: 'SYSTEM' });
  });

  it('sets the drop deadline to the end of the drop date in IST (BR-040)', async () => {
    const bookingId = await paid();
    const [row] = await h.rows<{ drop_deadline_at: Date; drop_date: string }>(
      `SELECT b.drop_deadline_at,
              to_char(COALESCE(s.slot_date, b.preferred_drop_date), 'YYYY-MM-DD') AS drop_date
         FROM booking b LEFT JOIN slot s ON s.id = b.slot_id WHERE b.id = $1`,
      [bookingId],
    );
    const day = row?.drop_date ?? '';
    expect(row?.drop_deadline_at.toISOString()).toBe(`${day}T18:29:59.999Z`);
  });

  it('rolls the whole payment back when no QR can be signed, so the event is retried', async () => {
    const bookingId = await h.placeBooking('ACCEPTED', {
      payment_due_at: new Date(new Date(NOW).getTime() + 24 * HOUR),
    });
    const { orderId } = await h.startPayment(bookingId);
    const ref = h.gateway.orderRefFor(orderId) ?? '';
    await h.deliver(h.gateway.completePayment(ref, { eventId: `nokey-${bookingId}` }));
    // No ACTIVE package key while the event is processed (the world is shared, so it is put back).
    await h.rows(`UPDATE qr_signing_key SET status = 'RETIRED' WHERE key_id = 'k1'`);
    try {
      await h.processAll();
    } finally {
      await h.rows(`UPDATE qr_signing_key SET status = 'ACTIVE' WHERE key_id = 'k1'`);
    }
    expect(await h.bookingStatus(bookingId)).toBe('ACCEPTED');
    expect((await h.orderRow(orderId))?.status).toBe('PENDING');
    expect(await packagesOf(bookingId)).toEqual([]);
  });
});

describe('QR payloads', () => {
  const signer = new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: 'x'.repeat(40) });
  const key = { keyId: 'b1', kmsKeyArn: '' };

  it('signs the booking QR deterministically, and a different key id changes the MAC', async () => {
    const first = await bookingQrPayload(signer, key, 'LC-2611-0000001');
    expect(first).toMatch(/^LC1\.B\.LC-2611-0000001\.b1\.[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await bookingQrPayload(signer, key, 'LC-2611-0000001')).toBe(first);
    const rotated = await bookingQrPayload(
      signer,
      { keyId: 'b2', kmsKeyArn: '' },
      'LC-2611-0000001',
    );
    expect(rotated.split('.').at(-1)).not.toBe(first.split('.').at(-1));
  });

  it('refuses to sign in production or without a key', async () => {
    const prod = new LocalHmacQrSigner({
      APP_ENV: 'production',
      QR_SIGNING_LOCAL_KEY: 'x'.repeat(40),
    });
    await expect(bookingQrPayload(prod, key, 'LC-2611-0000001')).rejects.toThrow(/production/);
    const none = new LocalHmacQrSigner({});
    await expect(bookingQrPayload(none, key, 'LC-2611-0000001')).rejects.toThrow(
      /QR_SIGNING_LOCAL_KEY/,
    );
  });

  it('computes the deadline at 23:59:59.999 IST', () => {
    expect(dropDeadlineFor(new Date('2026-12-01T00:00:00Z')).toISOString()).toBe(
      '2026-12-01T18:29:59.999Z',
    );
  });
});
