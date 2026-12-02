// Public report verification (I5-SHR-02, board B3). The API decides the result; this reads the
// ULR or code the visitor typed or scanned, and checks a PDF they want to compare.

/** The 16-character Crockford base32 code, without the spaces it is printed with. */
const CODE = /^[0-9A-HJKMNP-TV-Z]{16}$/;

/** A ULR as NABL prints it, for example TC123426000000001F (as `normaliseUlr` of packages/shared). */
const ULR = /^TC\d{6,26}[FP]$/;

/** What a visitor typed: spaces and dashes dropped, upper case. `null` when it is neither. */
export function readVerificationCode(raw: string): string | null {
  const code = raw.replaceAll(/[\s-]/g, '').toUpperCase();
  return CODE.test(code) ? code : ULR.test(code) ? code : null;
}

/** "7GQ2X9KD4M1TRV8B" as printed: "7GQ2 X9KD 4M1T RV8B". */
export function groupVerificationCode(code: string): string {
  return CODE.test(code) ? code.replace(/(.{4})(?=.)/g, '$1 ') : code;
}

export const COMPARE_MAX_BYTES = 20 * 1024 * 1024;

/** A copy the browser may compare: a PDF of at most 20 MB (board B3). */
export function checkCompareFile(file: { name: string; type: string; size: number }) {
  const pdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!pdf) return 'type' as const;
  if (file.size < 1 || file.size > COMPARE_MAX_BYTES) return 'size' as const;
  return 'ok' as const;
}

/** Lower-case hex of a digest, as the API gives `stampedSha256`. */
export function toHex(digest: ArrayBuffer): string {
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
