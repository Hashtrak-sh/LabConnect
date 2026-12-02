import { describe, expect, it } from 'vitest';
import { checkPhoto, intakeNotice, PHOTO_MAX_BYTES, readOutcome } from './intake-model';

describe('intake model', () => {
  it('takes a JPEG, PNG or HEIC photo of at most 10 MB', () => {
    expect(checkPhoto({ type: 'image/jpeg', size: 10 })).toBe('ok');
    expect(checkPhoto({ type: 'application/pdf', size: 10 })).toBe('type');
    expect(checkPhoto({ type: 'image/png', size: PHOTO_MAX_BYTES + 1 })).toBe('size');
  });

  it('reads an outcome the lab may record, and nothing else', () => {
    expect(readOutcome('ACCEPTED')).toBe('ACCEPTED');
    expect(readOutcome('ACCEPTED_WITH_DEVIATION')).toBeNull();
    expect(readOutcome(null)).toBeNull();
  });

  it('maps the catalogued refusals', () => {
    expect(intakeNotice({ status: 422, code: 'INTAKE_MISMATCH' })).toBe('mismatch');
    expect(intakeNotice({ status: 409, code: 'INVALID_STATE_TRANSITION' })).toBe('state');
    expect(intakeNotice({ status: 500, code: 'SOMETHING' })).toBe('failed');
  });
});
