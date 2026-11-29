import type { Prisma } from '@labconnect/database';
import { describe, expect, it } from 'vitest';
import { bookingQrPayload, LocalHmacQrSigner, packageQrPayload } from './qr.js';
import { parseQrPayload, verifyQrSignature } from './qr-verify.js';

const signer = new LocalHmacQrSigner({ QR_SIGNING_LOCAL_KEY: 'k'.repeat(40) });
const key = { keyId: 'k1', kmsKeyArn: 'arn:test' };
const NOW = new Date('2026-11-30T10:00:00Z');

/** A transaction whose only query is the key lookup, answering with `row` (or nothing). */
function txWithKey(row: Record<string, unknown> | undefined): Prisma.TransactionClient {
  return {
    $queryRaw: () => Promise.resolve(row === undefined ? [] : [row]),
  } as unknown as Prisma.TransactionClient;
}
const activePackageKey = {
  kms_key_arn: 'arn:test',
  purpose: 'PACKAGE',
  status: 'ACTIVE',
  verify_until: null,
};

describe('parseQrPayload', () => {
  it('reads a package and a booking payload', async () => {
    const pkg = await packageQrPayload(signer, key, {
      bookingNo: 'LC-2611-0000042',
      seqNo: 2,
      totalPackages: 3,
      labelVersion: 1,
    });
    expect(parseQrPayload(pkg)).toMatchObject({
      kind: 'PACKAGE',
      bookingNo: 'LC-2611-0000042',
      seqNo: 2,
      totalPackages: 3,
      labelVersion: 1,
      keyId: 'k1',
    });
    const booking = await bookingQrPayload(signer, key, 'LC-DEMO-0000001');
    expect(parseQrPayload(booking)).toMatchObject({
      kind: 'BOOKING',
      bookingNo: 'LC-DEMO-0000001',
    });
  });

  it('refuses anything else', () => {
    for (const text of [
      '',
      'hello',
      'LC2.P.LC-2611-0000042.1-1.1.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
      'LC1.P.LC-2611-0000042.0-1.1.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
      'LC1.P.LC-2611-0000042.1-1-1.1.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
      'LC1.P.LC-2611-0000042.1-1.1.k1.too-short',
      'LC1.B.not-a-number.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
      'LC1.X.LC-2611-0000042.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
    ]) {
      expect(parseQrPayload(text), text).toBeNull();
    }
  });
});

describe('verifyQrSignature', () => {
  const payload = () =>
    packageQrPayload(signer, key, {
      bookingNo: 'LC-2611-0000042',
      seqNo: 1,
      totalPackages: 1,
      labelVersion: 1,
    });

  it('accepts the MAC its key made, and refuses one changed character', async () => {
    const parsed = parseQrPayload(await payload());
    if (parsed === null) throw new Error('unparsed');
    expect(await verifyQrSignature(txWithKey(activePackageKey), signer, parsed, NOW)).toBe(true);
    const last = parsed.mac.endsWith('0') ? '1' : '0';
    const tampered = { ...parsed, mac: `${parsed.mac.slice(0, -1)}${last}` };
    expect(await verifyQrSignature(txWithKey(activePackageKey), signer, tampered, NOW)).toBe(false);
    const otherBooking = { ...parsed, unsigned: parsed.unsigned.replace('0000042', '0000043') };
    expect(await verifyQrSignature(txWithKey(activePackageKey), signer, otherBooking, NOW)).toBe(
      false,
    );
  });

  it('refuses an unknown or retired key, a key of another purpose, and an expired verify-only key', async () => {
    const parsed = parseQrPayload(await payload());
    if (parsed === null) throw new Error('unparsed');
    expect(await verifyQrSignature(txWithKey(undefined), signer, parsed, NOW)).toBe(false);
    for (const row of [
      { ...activePackageKey, status: 'RETIRED' },
      { ...activePackageKey, purpose: 'BOOKING' },
      {
        ...activePackageKey,
        status: 'VERIFY_ONLY',
        verify_until: new Date('2026-11-01T00:00:00Z'),
      },
    ]) {
      expect(await verifyQrSignature(txWithKey(row), signer, parsed, NOW)).toBe(false);
    }
    const stillValid = {
      ...activePackageKey,
      status: 'VERIFY_ONLY',
      verify_until: new Date('2027-01-01T00:00:00Z'),
    };
    expect(await verifyQrSignature(txWithKey(stillValid), signer, parsed, NOW)).toBe(true);
  });
});
