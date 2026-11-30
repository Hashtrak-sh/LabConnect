'use server';

import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import type { RoleCode } from '@/features/access/roles';
import { cleanEtag, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api, apiBaseUrl } from '@/lib/api';
import { ACCESS_COOKIE, cookieOptions, readApiRefreshCookie, REFRESH_COOKIE } from '@/lib/session';
import { loadPackages } from './report-data';
import {
  checkReportFile,
  REPORT_CHECKER_ROLES,
  REPORT_MAKER_ROLES,
  type ReportNotice,
  reportNotice,
} from './report-model';

export interface ReportFormState {
  notice?: ReportNotice;
  values?: Record<string, string>;
  key: string;
}

const CONFORMITY = new Set(['CONFORMS', 'DOES_NOT_CONFORM', 'NOT_STATED', 'NOT_APPLICABLE']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^\d{6}$/;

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
  const gate = await actionGate(REPORT_MAKER_ROLES);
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
 * `createReportVersion`. The package is picked from the booking's packages (its QR text is read
 * here, from the handover) or its QR is scanned into the form; the API checks it is genuine and
 * received (BR-063).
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
    packageId: field(form, 'packageId'),
    scanned: field(form, 'scanned'),
  };
  const ready = await gateFor(REPORT_MAKER_ROLES, values);
  if (!ready.ok) return ready.state;
  const bookingId = field(form, 'bookingId');
  if (!isUuid(bookingId)) return ready.fail('not-found');
  if (!isUuid(values.fileId)) return ready.fail('file-pending');
  if (values.reportNo === '' || !DATE.test(values.issueDate)) return ready.fail('invalid');

  let payload = values.scanned;
  if (payload === '') {
    const pkg = (await loadPackages(ready.token, bookingId)).find((p) => p.id === values.packageId);
    if (pkg === undefined) return ready.fail('invalid');
    payload = pkg.qrPayload;
  }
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
      bindPackagePayload: payload,
      ...(parameterResults.length === 0 ? {} : { parameterResults }),
    },
  });
  if (!response.ok) return ready.fail(reportNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}/report?done=drafted`);
}

// ---- Submit, return, publish (F6, D3, M7) -------------------------------------------------------

function versionFields(form: FormData) {
  const versionId = field(form, 'versionId');
  const bookingId = field(form, 'bookingId');
  const etag = cleanEtag(field(form, 'etag'));
  return { versionId, bookingId, etag };
}

/** `submitReportVersion` (T-19): the version's Maker sends the draft to a Checker. */
export async function submitVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const ready = await gateFor(REPORT_MAKER_ROLES, {});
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

/** `returnReportVersion` (T-20): back to the Maker with what needs fixing. */
export async function returnVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const values = { comments: field(form, 'comments') };
  const ready = await gateFor(REPORT_CHECKER_ROLES, values);
  if (!ready.ok) return ready.state;
  const { versionId, bookingId, etag } = versionFields(form);
  if (!isUuid(versionId) || !isUuid(bookingId)) return ready.fail('not-found');
  if (etag === null) return ready.fail('changed');
  if (values.comments === '' || values.comments.length > 4000) return ready.fail('invalid');
  const { response, error } = await api(ready.token).POST('/report-versions/{id}/return', {
    params: {
      path: { id: versionId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
    },
    body: { comments: values.comments },
  });
  if (!response.ok) return ready.fail(reportNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}/report?done=returned`);
}

/** Why `verifyMfa` refused the step-up, in the words of board D3. */
function stepUpNotice(status: number, code: string | undefined): ReportNotice {
  if (status === 401) return 'signed-out';
  if (status === 429) return 'mfa-locked';
  if (code === 'MFA_ENROLMENT_REQUIRED') return 'mfa-enrol';
  if (code === 'REQUEST_IN_PROGRESS') return 'busy';
  if (status === 422 && code !== 'IDEMPOTENCY_KEY_REUSED') return 'mfa-invalid';
  return 'failed';
}

/**
 * `publishReportVersion` (T-21) after a step-up: the Checker's authenticator code is verified first
 * (`verifyMfa` with the full session, which records a fresh MFA and gives a new access token), and
 * the publish then runs with that token, well inside the 5 minutes.
 */
export async function publishVersionAction(
  _previous: ReportFormState,
  form: FormData,
): Promise<ReportFormState> {
  const ready = await gateFor(REPORT_CHECKER_ROLES, {});
  if (!ready.ok) return ready.state;
  const { versionId, bookingId, etag } = versionFields(form);
  if (!isUuid(versionId) || !isUuid(bookingId)) return ready.fail('not-found');
  if (etag === null) return ready.fail('changed');
  const code = field(form, 'code').replaceAll(/\s/g, '');
  if (!CODE.test(code)) return ready.fail('mfa-invalid');

  let verified: Response;
  try {
    verified = await fetch(`${apiBaseUrl()}/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ready.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify({ code }),
      cache: 'no-store',
    });
  } catch {
    return ready.fail('failed');
  }
  if (!verified.ok) {
    const problem = readProblem(verified, await verified.json().catch(() => undefined));
    return ready.fail(stepUpNotice(problem.status, problem.code));
  }
  const session = (await verified.json()) as { accessToken: string; expiresIn: number };
  const jar = await cookies();
  jar.set(ACCESS_COOKIE, session.accessToken, cookieOptions(session.expiresIn));
  const refresh = readApiRefreshCookie(verified.headers.getSetCookie());
  if (refresh !== null) jar.set(REFRESH_COOKIE, refresh.value, cookieOptions(refresh.maxAge));

  let published;
  try {
    published = await api(session.accessToken).POST('/report-versions/{id}/publish', {
      params: {
        path: { id: versionId },
        header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
      },
    });
  } catch {
    return ready.fail('failed');
  }
  if (!published.response.ok) {
    return ready.fail(reportNotice(readProblem(published.response, published.error)));
  }
  redirect(`/lab/bookings/${bookingId}/report?done=published`);
}
