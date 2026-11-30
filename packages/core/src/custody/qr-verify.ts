import { timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@labconnect/database';
import { crockfordBase32, type QrKeyPurpose, type QrMacSigner } from './qr.js';

/**
 * Reading a scanned QR payload (QR_AND_VERIFICATION.md section 3): parse it, check that its key
 * id is known and may still verify, and recompute the MAC. The order matters only for the error
 * a caller gets; none of these steps reads the booking.
 */

export type ParsedQr =
  | { kind: 'BOOKING'; bookingNo: string; keyId: string; unsigned: string; mac: string }
  | {
      kind: 'PACKAGE';
      bookingNo: string;
      seqNo: number;
      totalPackages: number;
      labelVersion: number;
      keyId: string;
      unsigned: string;
      mac: string;
    };

// `LC-YYMM-NNNNNNN`; the demo seed numbers its bookings `LC-DEMO-NNNNNNN`.
const BOOKING_NO = /^LC-[A-Z0-9]{4}-\d{7}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,8}$/;
const MAC = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const POSITIVE = /^[1-9]\d{0,3}$/;

/**
 * `LC1.B.<bookingNo>.<keyId>.<mac>` or `LC1.P.<bookingNo>.<seq>-<total>.<labelVer>.<keyId>.<mac>`,
 * or `null` when the text is not one of them (the caller answers `VALIDATION_FAILED`).
 */
export function parseQrPayload(payload: string): ParsedQr | null {
  const parts = payload.trim().split('.');
  if (parts[0] !== 'LC1') return null;
  const mac = parts.at(-1) ?? '';
  if (!MAC.test(mac)) return null;
  const unsigned = parts.slice(0, -1).join('.');
  if (parts[1] === 'B' && parts.length === 5) {
    const [, , bookingNo = '', keyId = ''] = parts;
    if (!BOOKING_NO.test(bookingNo) || !KEY_ID.test(keyId)) return null;
    return { kind: 'BOOKING', bookingNo, keyId, unsigned, mac };
  }
  if (parts[1] === 'P' && parts.length === 7) {
    const [, , bookingNo = '', seqTotal = '', labelVer = '', keyId = ''] = parts;
    const [seq = '', total = '', extra] = seqTotal.split('-');
    if (
      !BOOKING_NO.test(bookingNo) ||
      !KEY_ID.test(keyId) ||
      extra !== undefined ||
      !POSITIVE.test(seq) ||
      !POSITIVE.test(total) ||
      !POSITIVE.test(labelVer)
    ) {
      return null;
    }
    return {
      kind: 'PACKAGE',
      bookingNo,
      seqNo: Number(seq),
      totalPackages: Number(total),
      labelVersion: Number(labelVer),
      keyId,
      unsigned,
      mac,
    };
  }
  return null;
}

interface KeyRow {
  kms_key_arn: string;
  purpose: QrKeyPurpose | 'REPORT';
  status: 'ACTIVE' | 'VERIFY_ONLY' | 'RETIRED';
  verify_until: Date | null;
}

/**
 * Whether the payload's MAC was made by its key: the key exists for the payload's purpose, is
 * `ACTIVE`, or `VERIFY_ONLY` before its `verify_until`, and the recomputed MAC is equal
 * (compared in constant time). A retired or unknown key is `false`, like a wrong MAC.
 */
export async function verifyQrSignature(
  tx: Prisma.TransactionClient,
  signer: QrMacSigner,
  parsed: ParsedQr,
  now: Date,
): Promise<boolean> {
  const rows = await tx.$queryRaw<KeyRow[]>`
    SELECT kms_key_arn, purpose::text AS purpose, status::text AS status, verify_until
      FROM qr_signing_key WHERE key_id = ${parsed.keyId}`;
  const key = rows[0];
  if (key === undefined || key.purpose !== parsed.kind) return false;
  const usable =
    key.status === 'ACTIVE' ||
    (key.status === 'VERIFY_ONLY' && (key.verify_until === null || key.verify_until > now));
  if (!usable) return false;
  const mac = await signer.generateMac({
    purpose: parsed.kind,
    keyId: parsed.keyId,
    kmsKeyArn: key.kms_key_arn,
    message: parsed.unsigned,
  });
  const expected = Buffer.from(crockfordBase32(mac.subarray(0, 16)), 'utf8');
  const given = Buffer.from(parsed.mac, 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
