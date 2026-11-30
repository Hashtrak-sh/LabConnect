import { describe, expect, it } from 'vitest';
import { istToday, LINE_MOVES, testingNotice } from './testing-model';

describe('istToday', () => {
  it('is the calendar date in IST, which runs 5 h 30 min ahead of UTC', () => {
    expect(istToday(new Date('2026-11-30T18:29:59Z'))).toBe('2026-11-30');
    expect(istToday(new Date('2026-11-30T18:30:00Z'))).toBe('2026-12-01');
  });
});

describe('LINE_MOVES', () => {
  it('follows the line sub-state machine: forward only, cancel before done', () => {
    expect(LINE_MOVES.NOT_STARTED).toEqual(['IN_PROGRESS', 'CANCELLED']);
    expect(LINE_MOVES.IN_PROGRESS).toEqual(['DONE', 'CANCELLED']);
    expect(LINE_MOVES.DONE).toEqual([]);
    expect(LINE_MOVES.CANCELLED).toEqual([]);
  });
});

describe('testingNotice', () => {
  it('maps the contract errors', () => {
    expect(testingNotice({ status: 412, code: 'CONCURRENT_MODIFICATION' })).toBe('changed');
    expect(testingNotice({ status: 409, code: 'INVALID_STATE_TRANSITION' })).toBe('state');
    expect(testingNotice({ status: 422, code: 'VALIDATION_FAILED' })).toBe('invalid');
    expect(testingNotice({ status: 500 })).toBe('failed');
  });
});
