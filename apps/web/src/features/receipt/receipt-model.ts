import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

// Receipt at the lab counter (I5-LAB-02, boards D1, M2, M3, D2, C7-Hold). The API decides every
// rule; this decides what to show and which refusal message fits.

/** Who records a receipt (`receipt.record`): the lab's Maker. */
export const MAKER_ROLES: readonly RoleCode[] = ['LAB_MAKER'];
/** Who decides on a receipt (`receipt.approve`): the lab's Checker, never on their own record. */
export const CHECKER_ROLES: readonly RoleCode[] = ['LAB_CHECKER'];
/** Who answers a hold (`hold.decide`): the owner or a Customer Admin; the API narrows it. */
export const HOLD_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];

/** The 6-character package code printed under a package QR (Crockford base32). */
const SHORT_CODE = /^[0-9A-Za-z]{6}$/;

/** What the Maker typed or the camera read: a short code, or the text of a QR. */
export function readCode(raw: string): { shortCode: string } | { payload: string } | null {
  const text = raw.trim();
  if (text === '') return null;
  if (SHORT_CODE.test(text)) return { shortCode: text.toUpperCase() };
  if (text.startsWith('LC1.') && text.length <= 200) return { payload: text };
  return null;
}

/** One package identified at the counter, as the receipt will list it. */
export interface CartPackage {
  packageId: string;
  scanEventId: string;
  seqNo: number;
  total: number;
  /** Identified by its short code: the receipt then needs a photo. */
  manual: boolean;
  topUp: boolean;
}

/**
 * The packages scanned for one booking, kept in an httpOnly cookie between scans so the counter
 * works without JavaScript. `lockVersion` is the booking's version the last scan returned, the
 * `If-Match` of the receipt. Ids only: the API checks every one again when the receipt is sent.
 */
export interface ScanCart {
  bookingId: string;
  lockVersion: number;
  packages: CartPackage[];
}

export const CART_COOKIE = 'lc_receive';
/** Keeps the cookie well under the 4 KB browsers allow. */
export const CART_MAX_PACKAGES = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function writeCart(cart: ScanCart): string {
  return JSON.stringify({
    b: cart.bookingId,
    v: cart.lockVersion,
    s: cart.packages.map((p) => [
      p.packageId,
      p.scanEventId,
      p.seqNo,
      p.total,
      p.manual ? 1 : 0,
      p.topUp ? 1 : 0,
    ]),
  });
}

/** The cart in the cookie, or `null` when it is missing or not one this app wrote. */
export function readCart(raw: string | undefined): ScanCart | null {
  if (raw === undefined) return null;
  try {
    const value = JSON.parse(raw) as { b?: unknown; v?: unknown; s?: unknown };
    if (typeof value.b !== 'string' || !UUID.test(value.b)) return null;
    if (typeof value.v !== 'number' || !Number.isInteger(value.v) || value.v < 0) return null;
    if (!Array.isArray(value.s)) return null;
    const packages: CartPackage[] = [];
    for (const row of value.s.slice(0, CART_MAX_PACKAGES)) {
      if (!Array.isArray(row)) return null;
      const [packageId, scanEventId, seqNo, total, manual, topUp] = row as unknown[];
      if (
        typeof packageId !== 'string' ||
        !UUID.test(packageId) ||
        typeof scanEventId !== 'string' ||
        !UUID.test(scanEventId) ||
        typeof seqNo !== 'number' ||
        typeof total !== 'number'
      ) {
        return null;
      }
      packages.push({
        packageId,
        scanEventId,
        seqNo,
        total,
        manual: manual === 1,
        topUp: topUp === 1,
      });
    }
    return { bookingId: value.b, lockVersion: value.v, packages };
  } catch {
    return null;
  }
}

/**
 * The cart after an accepted scan: a scan of another booking starts a new cart; a package already
 * in the cart keeps its first scan; a booking QR (no package) only refreshes the version.
 */
export function addToCart(
  cart: ScanCart | null,
  scan: {
    bookingId: string;
    lockVersion: number;
    package: Omit<CartPackage, 'scanEventId'> | null;
    scanEventId: string;
  },
): ScanCart {
  const base: ScanCart =
    cart !== null && cart.bookingId === scan.bookingId
      ? { ...cart, lockVersion: scan.lockVersion }
      : { bookingId: scan.bookingId, lockVersion: scan.lockVersion, packages: [] };
  if (scan.package === null || base.packages.some((p) => p.packageId === scan.package?.packageId)) {
    return base;
  }
  if (base.packages.length >= CART_MAX_PACKAGES) return base;
  const packages = [...base.packages, { ...scan.package, scanEventId: scan.scanEventId }];
  packages.sort((a, b) => a.seqNo - b.seqNo);
  return { ...base, packages };
}

/** Why a scan was refused (board M2), from the API's code. */
export type ScanNotice =
  | 'wrong-site'
  | 'bad-signature'
  | 'unreadable'
  | 'voided'
  | 'already-received'
  | 'not-waiting'
  | 'not-found'
  | 'forbidden'
  | 'busy'
  | 'rate-limited'
  | 'signed-out'
  | 'failed';

export function scanNotice(problem: Problem): ScanNotice {
  switch (problem.code) {
    case 'QR_WRONG_SITE':
      return 'wrong-site';
    case 'QR_INVALID_SIGNATURE':
      return 'bad-signature';
    case 'VALIDATION_FAILED':
      return 'unreadable';
    case 'PACKAGE_VOIDED':
      return 'voided';
    case 'PACKAGE_ALREADY_RECEIVED':
      return 'already-received';
    case 'INVALID_STATE_TRANSITION':
      return 'not-waiting';
    case 'NOT_FOUND':
      return 'not-found';
    case 'FORBIDDEN':
      return 'forbidden';
    case 'REQUEST_IN_PROGRESS':
      return 'busy';
    case 'RATE_LIMITED':
      return 'rate-limited';
    case 'UNAUTHENTICATED':
      return 'signed-out';
    default:
      return 'failed';
  }
}

/** Why a receipt, a Checker's decision or a hold decision was refused (boards M3, D2, C7-Hold). */
export type ReceiptNotice =
  | 'changed'
  | 'already-decided'
  | 'self-approval'
  | 'photo-pending'
  | 'already-received'
  | 'voided'
  | 'invalid'
  | 'forbidden'
  | 'not-found'
  | 'busy'
  | 'rate-limited'
  | 'signed-out'
  | 'failed';

export function receiptNotice(problem: Problem): ReceiptNotice {
  switch (problem.code) {
    case 'CONCURRENT_MODIFICATION':
      return 'changed';
    case 'INVALID_STATE_TRANSITION':
      return 'already-decided';
    case 'SELF_APPROVAL_FORBIDDEN':
      return 'self-approval';
    case 'FILE_NOT_CLEAN':
      return 'photo-pending';
    case 'PACKAGE_ALREADY_RECEIVED':
      return 'already-received';
    case 'PACKAGE_VOIDED':
      return 'voided';
    case 'VALIDATION_FAILED':
      return 'invalid';
    case 'FORBIDDEN':
      return 'forbidden';
    case 'NOT_FOUND':
      return 'not-found';
    case 'REQUEST_IN_PROGRESS':
      return 'busy';
    case 'RATE_LIMITED':
      return 'rate-limited';
    case 'UNAUTHENTICATED':
      return 'signed-out';
    default:
      return 'failed';
  }
}

/** The receipt photo rule of the API (`RECEIPT_PHOTO`): JPEG, PNG or HEIC, at most 10 MB. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/heic'] as const;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MAX_COUNT = 10;

export function checkPhoto(file: { type: string; size: number }): 'ok' | 'type' | 'size' {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size < 1 || file.size > PHOTO_MAX_BYTES) return 'size';
  return 'ok';
}
