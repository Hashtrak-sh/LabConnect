import { describe, expect, it } from 'vitest';
import { nextAction, readDraft, submitNotice, toCreateBody, withdrawable } from './book-model';

const SITE = '01930000-0000-7000-8000-000000000001';
const LINE = '01930000-0000-7000-8000-000000000004';
const SAMPLE = {
  itemName: 'HDPE pipe',
  batchNo: 'B-1',
  quantityText: '2 m',
  hazardClass: 'NONE',
  retentionPreference: 'DISPOSE',
};
const SLOT = '01930000-0000-7000-8000-000000000003';

function formOf(values: Record<string, string | string[]>) {
  return {
    get: (name: string) => {
      const value = values[name];
      return Array.isArray(value) ? value[0] : value;
    },
    getAll: (name: string) => {
      const value = values[name];
      return value === undefined ? [] : Array.isArray(value) ? value : [value];
    },
  };
}

describe('booking form', () => {
  it('builds BookingCreate with its samples, the slot date as drop date and no empty fields', () => {
    const draft = readDraft(
      formOf({
        labSiteId: SITE,
        scopeLineId: [LINE, 'not-a-uuid'],
        itemName: ' HDPE pipe ',
        batchNo: 'B-1',
        grade: '',
        quantityText: '2 m',
        hazardClass: 'NONE',
        sampleCount: '2',
        slotId: SLOT,
      }),
    );
    const result = toCreateBody(draft, new Map([[SLOT, '2026-12-03']]));
    expect(result).toEqual({
      ok: true,
      body: {
        labSiteId: SITE,
        slotId: SLOT,
        preferredDropDate: '2026-12-03',
        lines: [{ scopeLineId: LINE }],
        samples: [SAMPLE, SAMPLE],
        conformityRequired: false,
      },
    });
  });

  it('names the fields to fix', () => {
    const draft = readDraft(
      formOf({
        labSiteId: SITE,
        sampleCount: '0',
        conformityRequired: 'on',
        slotId: SLOT,
      }),
    );
    const result = toCreateBody(draft, new Map());
    expect(result).toEqual({
      ok: false,
      errors: [
        'scopeLineIds',
        'itemName',
        'batchNo',
        'quantityText',
        'sampleCount',
        'decisionRule',
        'slotId',
      ],
    });
  });

  it('maps refusals and next steps', () => {
    expect(submitNotice({ status: 429, code: 'OPEN_BOOKING_LIMIT' })).toBe('open-limit');
    expect(submitNotice({ status: 409, code: 'SLOT_UNAVAILABLE' })).toBe('slot-unavailable');
    expect(submitNotice({ status: 422, code: 'SCOPE_LINE_NOT_BOOKABLE' })).toBe(
      'line-not-bookable',
    );
    expect(nextAction('COUNTERED')).toBe('respond');
    expect(nextAction('UNDER_TEST')).toBeNull();
    expect(withdrawable('ACCEPTED')).toBe(true);
    expect(withdrawable('PAID')).toBe(false);
  });
});
