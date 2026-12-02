import type { Prisma } from '@labconnect/database';

/**
 * What is left of the signed QR codes: samples travel with plain slips, and the code on a released
 * report is its public verification address, so nothing is signed here. A report version records
 * the REPORT key of its submission (C-55).
 */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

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

/** The ACTIVE signing key of released reports. Throws if the seeds have not created one. */
export async function activeReportKey(tx: Prisma.TransactionClient): Promise<{ keyId: string }> {
  const rows = await tx.$queryRaw<{ key_id: string }[]>`
    SELECT key_id FROM qr_signing_key
     WHERE purpose = 'REPORT' AND status = 'ACTIVE'
     ORDER BY activated_at DESC NULLS LAST LIMIT 1`;
  const row = rows[0];
  if (!row) throw new Error('There is no ACTIVE REPORT signing key. Run the reference seed.');
  return { keyId: row.key_id };
}
