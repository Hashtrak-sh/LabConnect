import { describe, expect, it } from 'vitest';
import {
  checkCompareFile,
  COMPARE_MAX_BYTES,
  groupVerificationCode,
  readVerificationCode,
  toHex,
} from './verify-model';

describe('verify model', () => {
  it('reads a code typed with spaces, dashes or lower case', () => {
    expect(readVerificationCode('7gq2 x9kd-4m1t rv8b')).toBe('7GQ2X9KD4M1TRV8B');
    expect(readVerificationCode('tc 1234 26000000001 f')).toBe('TC123426000000001F');
    expect(readVerificationCode('7GQ2X9KD4M1TRV8')).toBeNull();
    expect(readVerificationCode('7GQ2X9KD4M1TRV8U')).toBeNull(); // U is not Crockford base32
  });

  it('groups a code by four, as printed', () => {
    expect(groupVerificationCode('7GQ2X9KD4M1TRV8B')).toBe('7GQ2 X9KD 4M1T RV8B');
  });

  it('compares only a PDF of at most 20 MB', () => {
    expect(checkCompareFile({ name: 'r.pdf', type: 'application/pdf', size: 10 })).toBe('ok');
    expect(checkCompareFile({ name: 'r.PDF', type: '', size: 10 })).toBe('ok');
    expect(checkCompareFile({ name: 'r.docx', type: 'application/msword', size: 10 })).toBe('type');
    expect(
      checkCompareFile({ name: 'r.pdf', type: 'application/pdf', size: COMPARE_MAX_BYTES + 1 }),
    ).toBe('size');
  });

  it('writes a digest as lower-case hex', () => {
    expect(toHex(new Uint8Array([0, 15, 255]).buffer)).toBe('000fff');
  });
});
