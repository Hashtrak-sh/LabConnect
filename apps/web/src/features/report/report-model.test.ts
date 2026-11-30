import { describe, expect, it } from 'vitest';
import {
  canDraft,
  checkReportFile,
  groupCode,
  isSameSiteRequest,
  lastReturn,
  REPORT_MAX_BYTES,
  reportNotice,
  versionStage,
} from './report-model';

describe('report model', () => {
  it('takes a PDF of at most 20 MB', () => {
    expect(checkReportFile({ type: 'application/pdf', size: 1024 })).toBe('ok');
    expect(checkReportFile({ type: 'image/png', size: 1024 })).toBe('type');
    expect(checkReportFile({ type: 'application/pdf', size: REPORT_MAX_BYTES + 1 })).toBe('size');
    expect(checkReportFile({ type: 'application/pdf', size: 0 })).toBe('size');
  });

  it('shows a version in review without its stamped copy as preparing', () => {
    expect(versionStage({ status: 'IN_REVIEW', stampedSha256: null })).toBe('preparing');
    expect(versionStage({ status: 'IN_REVIEW', stampedSha256: 'ab' })).toBe('in-review');
    expect(versionStage({ status: 'RETURNED', stampedSha256: 'ab' })).toBe('returned');
  });

  it('offers a new draft only under test and with no open version', () => {
    expect(canDraft('UNDER_TEST', [])).toBe(true);
    expect(canDraft('UNDER_TEST', [{ status: 'RETURNED' }])).toBe(true);
    expect(canDraft('UNDER_TEST', [{ status: 'DRAFT' }])).toBe(false);
    expect(canDraft('UNDER_TEST', [{ status: 'IN_REVIEW' }])).toBe(false);
    expect(canDraft('RECEIVED', [])).toBe(false);
  });

  it("gives the latest return's comments", () => {
    expect(
      lastReturn([
        { status: 'RETURNED', reviewComments: 'old', versionNo: 1 },
        { status: 'RETURNED', reviewComments: 'new', versionNo: 2 },
        { status: 'DRAFT', reviewComments: null, versionNo: 3 },
      ]),
    ).toEqual({ versionNo: 2, comments: 'new' });
    expect(lastReturn([])).toBeNull();
  });

  it('groups the verification code by four, as printed', () => {
    expect(groupCode('7GQ2X9KD4M1TRV8B')).toBe('7GQ2 X9KD 4M1T RV8B');
  });

  it('maps the catalogued refusals to their messages', () => {
    expect(reportNotice({ status: 400, code: 'ULR_NOT_UNIQUE' })).toBe('ulr-taken');
    expect(reportNotice({ status: 400, code: 'SELF_APPROVAL_FORBIDDEN' })).toBe('self');
    expect(reportNotice({ status: 400, code: 'STEP_UP_REQUIRED' })).toBe('step-up');
    expect(reportNotice({ status: 400, code: 'FILE_NOT_CLEAN' })).toBe('file-pending');
    expect(reportNotice({ status: 400, code: 'SOMETHING_ELSE' })).toBe('failed');
  });
});

describe('isSameSiteRequest', () => {
  const own = 'https://uat.example';
  const headers = (values: Record<string, string>) => ({
    get: (name: string) => values[name] ?? null,
  });
  it('lets a same-origin or typed request through, and refuses another site', () => {
    expect(isSameSiteRequest(headers({ 'sec-fetch-site': 'same-origin' }), own)).toBe(true);
    expect(isSameSiteRequest(headers({ 'sec-fetch-site': 'none' }), own)).toBe(true);
    expect(isSameSiteRequest(headers({ 'sec-fetch-site': 'cross-site' }), own)).toBe(false);
    expect(isSameSiteRequest(headers({ 'sec-fetch-site': 'same-site' }), own)).toBe(false);
  });
  it('falls back to Origin, then Referer', () => {
    expect(isSameSiteRequest(headers({ origin: own }), own)).toBe(true);
    expect(isSameSiteRequest(headers({ origin: 'https://evil.example' }), own)).toBe(false);
    expect(isSameSiteRequest(headers({ referer: `${own}/bookings/1` }), own)).toBe(true);
    expect(isSameSiteRequest(headers({ referer: 'https://evil.example/x' }), own)).toBe(false);
    expect(isSameSiteRequest(headers({}), own)).toBe(true);
  });
});
