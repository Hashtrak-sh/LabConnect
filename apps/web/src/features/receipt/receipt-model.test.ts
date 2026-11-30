import { describe, expect, it } from 'vitest';
import {
  addToCart,
  CART_MAX_PACKAGES,
  checkPhoto,
  readCart,
  readCode,
  receiptNotice,
  scanNotice,
  writeCart,
} from './receipt-model';

const B1 = '01930000-0000-7000-8000-000000000001';
const B2 = '01930000-0000-7000-8000-000000000002';
const id = (n: number) => `01930000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const pkg = (n: number) => ({
  packageId: id(100 + n),
  seqNo: n,
  total: 3,
  manual: false,
  topUp: false,
});

describe('readCode', () => {
  it('reads a package code, case-insensitively, and the text of a LabConnect QR', () => {
    expect(readCode(' h2p8rt ')).toEqual({ shortCode: 'H2P8RT' });
    expect(readCode('LC1.P.LC-2611-0000042.1-3.1.k1.ABCDEFGHJKMNPQRSTVWXYZ0123')).toEqual({
      payload: 'LC1.P.LC-2611-0000042.1-3.1.k1.ABCDEFGHJKMNPQRSTVWXYZ0123',
    });
  });

  it('refuses anything else', () => {
    for (const text of ['', '   ', 'H2P8R', 'H2P8RTX', 'https://example.com', 'LC2.P.x']) {
      expect(readCode(text), text).toBeNull();
    }
  });
});

describe('the scan cart', () => {
  it('survives the cookie round trip', () => {
    const cart = addToCart(null, {
      bookingId: B1,
      lockVersion: 4,
      scanEventId: id(201),
      package: { ...pkg(2), manual: true },
    });
    expect(readCart(writeCart(cart))).toEqual(cart);
  });

  it('keeps the first scan of a package, sorts by sequence, and starts again for another booking', () => {
    let cart = addToCart(null, {
      bookingId: B1,
      lockVersion: 1,
      scanEventId: id(202),
      package: pkg(2),
    });
    cart = addToCart(cart, {
      bookingId: B1,
      lockVersion: 2,
      scanEventId: id(201),
      package: pkg(1),
    });
    cart = addToCart(cart, {
      bookingId: B1,
      lockVersion: 3,
      scanEventId: id(299),
      package: pkg(2),
    });
    expect(cart.packages.map((p) => [p.seqNo, p.scanEventId])).toEqual([
      [1, id(201)],
      [2, id(202)],
    ]);
    expect(cart.lockVersion).toBe(3);
    // A booking QR only refreshes the version.
    expect(
      addToCart(cart, { bookingId: B1, lockVersion: 5, scanEventId: id(300), package: null })
        .packages,
    ).toHaveLength(2);
    const other = addToCart(cart, {
      bookingId: B2,
      lockVersion: 0,
      scanEventId: id(301),
      package: pkg(1),
    });
    expect(other).toMatchObject({ bookingId: B2, lockVersion: 0 });
    expect(other.packages).toHaveLength(1);
  });

  it('holds at most the limit, and refuses a cookie it did not write', () => {
    let cart = null;
    for (let n = 1; n <= CART_MAX_PACKAGES + 3; n += 1) {
      cart = addToCart(cart, {
        bookingId: B1,
        lockVersion: n,
        scanEventId: id(400 + n),
        package: pkg(n),
      });
    }
    expect(cart?.packages).toHaveLength(CART_MAX_PACKAGES);
    for (const raw of [
      undefined,
      '',
      'not json',
      '{"b":"x","v":1,"s":[]}',
      `{"b":"${B1}","v":-1,"s":[]}`,
      `{"b":"${B1}","v":1,"s":[["x"]]}`,
    ]) {
      expect(readCart(raw), String(raw)).toBeNull();
    }
  });
});

describe('refusals', () => {
  it('maps the scan errors of the contract', () => {
    expect(scanNotice({ status: 422, code: 'QR_WRONG_SITE' })).toBe('wrong-site');
    expect(scanNotice({ status: 422, code: 'QR_INVALID_SIGNATURE' })).toBe('bad-signature');
    expect(scanNotice({ status: 409, code: 'PACKAGE_ALREADY_RECEIVED' })).toBe('already-received');
    expect(scanNotice({ status: 409, code: 'INVALID_STATE_TRANSITION' })).toBe('not-waiting');
    expect(scanNotice({ status: 500 })).toBe('failed');
  });

  it('maps the receipt and decision errors', () => {
    expect(receiptNotice({ status: 412, code: 'CONCURRENT_MODIFICATION' })).toBe('changed');
    expect(receiptNotice({ status: 403, code: 'SELF_APPROVAL_FORBIDDEN' })).toBe('self-approval');
    expect(receiptNotice({ status: 422, code: 'FILE_NOT_CLEAN' })).toBe('photo-pending');
    expect(receiptNotice({ status: 409, code: 'INVALID_STATE_TRANSITION' })).toBe(
      'already-decided',
    );
  });
});

describe('checkPhoto', () => {
  it('allows the API\x27s receipt photo types up to 10 MB', () => {
    expect(checkPhoto({ type: 'image/jpeg', size: 1000 })).toBe('ok');
    expect(checkPhoto({ type: 'image/heic', size: 10 * 1024 * 1024 })).toBe('ok');
    expect(checkPhoto({ type: 'application/pdf', size: 1000 })).toBe('type');
    expect(checkPhoto({ type: 'image/png', size: 10 * 1024 * 1024 + 1 })).toBe('size');
    expect(checkPhoto({ type: 'image/png', size: 0 })).toBe('size');
  });
});
