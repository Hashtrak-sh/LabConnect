import { createHmac, randomInt } from 'node:crypto';
import type { Prisma } from '@labconnect/database';

/**
 * Signed QR payloads (QR_AND_VERIFICATION.md section 1). A payload carries ids and a signature
 * only, never a name, batch or result:
 *
 * - booking: `LC1.B.<bookingNo>.<keyId>.<mac>`
 * - package: `LC1.P.<bookingNo>.<seq>-<total>.<labelVer>.<keyId>.<mac>`
 *
 * `mac` is the first 128 bits of HMAC-SHA256 over the payload without its last dot and mac,
 * in Crockford base32 (26 characters). In a deployed environment the HMAC is computed by the
 * KMS key that `qr_signing_key.kms_key_arn` names (`GenerateMac`); that adapter is not built
 * yet, so the `QrMacSigner` port has only the local implementation (OQ-274).
 */

export type QrKeyPurpose = 'BOOKING' | 'PACKAGE';

/** The port a KMS adapter implements: `GenerateMac` (HMAC-SHA256) under the key of one `qr_signing_key` row. */
export interface QrMacSigner {
  generateMac(input: {
    purpose: QrKeyPurpose;
    keyId: string;
    kmsKeyArn: string;
    message: string;
  }): Promise<Buffer>;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAC_BYTES = 16;

/** Crockford base32 of the bytes, no padding. */
export function crockfordBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) out += CROCKFORD.charAt((value << (5 - bits)) & 31);
  return out;
}

/** A random package short code: 6 Crockford base32 characters (QR_AND_VERIFICATION.md section 2). */
export function randomShortCode(): string {
  let code = '';
  for (let index = 0; index < 6; index += 1) code += CROCKFORD.charAt(randomInt(32));
  return code;
}

/**
 * The local `QrMacSigner`: HMAC-SHA256 with a key derived from `QR_SIGNING_LOCAL_KEY` per key
 * id and purpose, so that rotating the `qr_signing_key` row changes the MACs as KMS would. For
 * development, tests and the demo server only: it refuses to sign in production. The secret is
 * read on first use, so a process that never signs does not need it.
 */
export class LocalHmacQrSigner implements QrMacSigner {
  private secret: Buffer | undefined;

  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  generateMac(input: { purpose: QrKeyPurpose; keyId: string; message: string }): Promise<Buffer> {
    const derived = createHmac('sha256', this.key())
      .update(`labconnect.qr.${input.purpose}.${input.keyId}`)
      .digest();
    return Promise.resolve(createHmac('sha256', derived).update(input.message, 'utf8').digest());
  }

  private key(): Buffer {
    if (this.secret) return this.secret;
    // The production rule of the fake payment gateway: APP_ENV=production, or NODE_ENV=production
    // without APP_ENV=uat.
    const appEnv = (this.env.APP_ENV ?? '').toLowerCase();
    if (appEnv === 'production' || (this.env.NODE_ENV === 'production' && appEnv !== 'uat')) {
      throw new Error('The local QR signer may not run in production; QR codes are signed by KMS.');
    }
    const raw = this.env.QR_SIGNING_LOCAL_KEY;
    if (raw === undefined || raw.trim().length < 32) {
      throw new Error('QR_SIGNING_LOCAL_KEY is not set (32 or more characters). See .env.example.');
    }
    this.secret = Buffer.from(raw.trim(), 'utf8');
    return this.secret;
  }
}

interface KeyRow {
  key_id: string;
  kms_key_arn: string;
}

/**
 * The ACTIVE signing key of a purpose. Throws if the seeds have not created one. A report version
 * records the REPORT key at submission (C-55), although its QR carries no MAC.
 */
export async function activeQrKey(
  tx: Prisma.TransactionClient,
  purpose: QrKeyPurpose | 'REPORT',
): Promise<{ keyId: string; kmsKeyArn: string }> {
  const rows = await tx.$queryRaw<KeyRow[]>`
    SELECT key_id, kms_key_arn FROM qr_signing_key
     WHERE purpose = ${purpose}::qr_purpose AND status = 'ACTIVE'
     ORDER BY activated_at DESC NULLS LAST LIMIT 1`;
  const row = rows[0];
  if (!row)
    throw new Error(`There is no ACTIVE ${purpose} QR signing key. Run the reference seed.`);
  return { keyId: row.key_id, kmsKeyArn: row.kms_key_arn };
}

async function signed(
  signer: QrMacSigner,
  purpose: QrKeyPurpose,
  key: { keyId: string; kmsKeyArn: string },
  unsigned: string,
): Promise<string> {
  const mac = await signer.generateMac({ purpose, ...key, message: unsigned });
  return `${unsigned}.${crockfordBase32(mac.subarray(0, MAC_BYTES))}`;
}

/** `LC1.B.<bookingNo>.<keyId>.<mac>`. Deterministic for one key, so it is computed on read, not stored. */
export function bookingQrPayload(
  signer: QrMacSigner,
  key: { keyId: string; kmsKeyArn: string },
  bookingNo: string,
): Promise<string> {
  return signed(signer, 'BOOKING', key, `LC1.B.${bookingNo}.${key.keyId}`);
}

/** `LC1.P.<bookingNo>.<seq>-<total>.<labelVer>.<keyId>.<mac>`, stored in `package.qr_payload`. */
export function packageQrPayload(
  signer: QrMacSigner,
  key: { keyId: string; kmsKeyArn: string },
  input: { bookingNo: string; seqNo: number; totalPackages: number; labelVersion: number },
): Promise<string> {
  return signed(
    signer,
    'PACKAGE',
    key,
    `LC1.P.${input.bookingNo}.${String(input.seqNo)}-${String(input.totalPackages)}.${String(input.labelVersion)}.${key.keyId}`,
  );
}
