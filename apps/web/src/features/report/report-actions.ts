'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import type { RoleCode } from '@/features/access/roles';
import { cleanEtag, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import {
  checkReportFile,
  REPORT_ROLES,
  type ReportNotice,
  reportNotice,
  REVIEW_CHECKLIST,
} from './report-model';

export interface ReportFormState {
  notice?: ReportNotice;
  values?: Record<string, string>;
  key: string;
}

const CONFORMITY = new Set(['CONFORMS', 'DOES_NOT_CONFORM', 'NOT_STATED', 'NOT_APPLICABLE']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

async function gateFor(roles: readonly RoleCode[], values: Record<string, string>) {
  const fail = (notice: ReportNotice): ReportFormState => ({ notice, values, key: randomUUID() });
  const gate = await actionGate(roles);
  if (!gate.ok) {
    return {
      ok: false as const,
      state: fail(gate.reason === 'unavailable' ? 'failed' : gate.reason),
    };
  }
  return { ok: true as const, token: gate.token, fail };
}

// ---- Upload (F6 step 1, M5) ---------------------------------------------------------------------

export type ReportTicket =
  | { ok: true; fileId: string; uploadUrl: string; headers: Record<string, string> }
  | { ok: false; reason: 'type' | 'size' | ReportNotice };

/**
 * A pre-signed upload URL for the report PDF (`createReportUploadUrl`). The browser then sends the
 * file straight to storage; this server never sees it. The URL is never logged or kept.
 */
export async function requestReportUploadAction(request: {
  bookingId: string;
  sizeBytes: number;
  contentType: string;
}): Promise<ReportTicket> {
  const gate = await actionGate(REPORT_ROLES);
  if (!gate.ok)
    return { ok: false, reason: gate.reason === 'unavailable' ? 'failed' : gate.reason };
  if (!isUuid(request.bookingId)) return { ok: false, reason: 'not-found' };
  const check = checkReportFile({ type: request.contentType, size: request.sizeBytes });
  if (check !== 'ok') return { ok: false, reason: check };
  const { data, response, error } = await api(gate.token).POST(
    '/bookings/{id}/report-versions/upload-url',
    {
      params: { path: { id: request.bookingId }, header: { 'Idempotency-Key': randomUUID() } },
      body: { contentType: 'application/pdf', sizeBytes: request.sizeBytes },
    },
  );
  if (data === undefined) return { ok: false, reason: reportNotice(readProblem(response, error)) };
  return {
    ok: true,
    fileId: data.fileId,
    uploadUrl: data.uploadUrl,
    headers: Object.fromEntries(
      Object.entries(data.headers).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
  };
}

// ---- Draft (F6 steps 2 and 3, M6) ---------------------------------------------------------------

/**
 * `createReportVersion`. The report is bound to a received sample; the booking number and batch
 * typed from it must match (H-03), which the API checks.
 */
export async function createDraftAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const values = {
    fileId: field(form, 'fileId'),
    reportNo: field(form, 'reportNo'),
    ulrNo: field(form, 'ulrNo'),
    issueDate: field(form, 'issueDate'),
    sampleId: field(form, 'sampleId'),
    confirmedBookingNo: field(form, 'confirmedBookingNo'),
    confirmedBatchNo: field(form, 'confirmedBatchNo'),
  };
  const ready = await gateFor(REPORT_ROLES, values);
  if (!ready.ok) return ready.state;
  const bookingId = field(form, 'bookingId');
  if (!isUuid(bookingId)) return ready.fail('not-found');
  if (!isUuid(values.fileId)) return ready.fail('file-pending');
  if (values.reportNo === '' || !DATE.test(values.issueDate)) return ready.fail('invalid');
  if (!isUuid(values.sampleId)) return ready.fail('invalid');
  const parameterResults: { bookingLineId: string; conformity: never }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('conformity:') || typeof value !== 'string' || value === '') continue;
    const lineId = name.slice('conformity:'.length);
    if (isUuid(lineId) && CONFORMITY.has(value)) {
      parameterResults.push({ bookingLineId: lineId, conformity: value as never });
    }
  }
  const { response, error } = await api(ready.token).POST('/bookings/{id}/report-versions', {
    params: { path: { id: bookingId }, header: { 'Idempotency-Key': formKey(form.get('key')) } },
    body: {
      fileId: values.fileId,
      reportNo: values.reportNo,
      ...(values.ulrNo === '' ? {} : { ulrNo: values.ulrNo }),
      issueDate: values.issueDate,
      sampleId: values.sampleId,
      confirmedBookingNo: values.confirmedBookingNo,
      confirmedBatchNo: values.confirmedBatchNo,
      ...(parameterResults.length === 0 ? {} : { parameterResults }),
    },
  });
  if (!response.ok) return ready.fail(reportNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}/report?done=drafted`);
}

// ---- Submit, reopen, release (F6, D3, M7) -------------------------------------------------------

function versionFields(form: FormData) {
  const versionId = field(form, 'versionId');
  const bookingId = field(form, 'bookingId');
  const etag = cleanEtag(field(form, 'etag'));
  return { versionId, bookingId, etag };
}

/** `submitReportVersion` (T-19): the draft goes to review and signature. */
export async function submitVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const ready = await gateFor(REPORT_ROLES, {});
  if (!ready.ok) return ready.state;
  const { versionId, bookingId, etag } = versionFields(form);
  if (!isUuid(versionId) || !isUuid(bookingId)) return ready.fail('not-found');
  if (etag === null) return ready.fail('changed');
  const { response, error } = await api(ready.token).POST('/report-versions/{id}/submit', {
    params: {
      path: { id: versionId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
    },
  });
  if (!response.ok) return ready.fail(reportNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}/report?done=submitted`);
}

/** `reopenReportVersion` (T-20): back to the bench with what needs fixing. */
export async function reopenVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const values = { comments: field(form, 'comments') };
  const ready = await gateFor(REPORT_ROLES, values);
  if (!ready.ok) return ready.state;
  const { versionId, bookingId, etag } = versionFields(form);
  if (!isUuid(versionId) || !isUuid(bookingId)) return ready.fail('not-found');
  if (etag === null) return ready.fail('changed');
  if (values.comments === '' || values.comments.length > 4000) return ready.fail('invalid');
  const { response, error } = await api(ready.token).POST('/report-versions/{id}/reopen', {
    params: {
      path: { id: versionId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
    },
    body: { comments: values.comments },
  });
  if (!response.ok) return ready.fail(reportNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}/report?done=reopened`);
}

/** `releaseReportVersion` (T-21): signs and releases the report to the customer. */
export async function releaseVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const ready = await gateFor(REPORT_ROLES, {});
  if (!ready.ok) return ready.state;
  const { versionId, bookingId, etag } = versionFields(form);
  if (!isUuid(versionId) || !isUuid(bookingId)) return ready.fail('not-found');
  if (etag === null) return ready.fail('changed');
  if (REVIEW_CHECKLIST.some((item) => form.get(item) !== 'on')) return ready.fail('checklist');
  let released;
  try {
    released = await api(ready.token).POST('/report-versions/{id}/release', {
      params: {
        path: { id: versionId },
        header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
      },
      body: {
        reviewChecklist: {
          resultsMatchWorksheet: true,
          methodAndRangeInScope: true,
          sampleIdentityConfirmed: true,
          nablSymbolAndUlrPresent: true,
        },
      },
    });
  } catch {
    return ready.fail('failed');
  }
  if (!released.response.ok) {
    return ready.fail(reportNotice(readProblem(released.response, released.error)));
  }
  redirect(`/lab/bookings/${bookingId}/report?done=released`);
}
