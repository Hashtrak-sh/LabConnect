'use server';

import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import { cleanEtag, etagOf, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import {
  addToCart,
  CART_COOKIE,
  CHECKER_ROLES,
  checkPhoto,
  HOLD_ROLES,
  MAKER_ROLES,
  PHOTO_MAX_COUNT,
  readCart,
  readCode,
  type ReceiptNotice,
  receiptNotice,
  type ScanNotice,
  scanNotice,
  writeCart,
} from './receipt-model';

const DEVICE_COOKIE = 'lc_device';
const YEAR = 365 * 24 * 60 * 60;
const SIX_HOURS = 6 * 60 * 60;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function checked(form: FormData, name: string): boolean {
  return form.get(name) === 'on' || form.get(name) === 'true';
}

function secure(): boolean {
  return (process.env.WEB_BASE_URL ?? '').startsWith('https://');
}

/**
 * This browser's scanner id (`deviceId`): made once and kept for a year. With the scan's
 * `clientSeq` it identifies one scan, so a scan the browser sends twice is recorded once.
 */
async function deviceId(): Promise<string> {
  const jar = await cookies();
  const known = jar.get(DEVICE_COOKIE)?.value;
  if (known !== undefined && /^web-[0-9a-f-]{36}$/.test(known)) return known;
  const id = `web-${randomUUID()}`;
  jar.set(DEVICE_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secure(),
    path: '/',
    maxAge: YEAR,
  });
  return id;
}

// ---- The counter scan (D1, M2) -------------------------------------------------------------------

export interface ScanState {
  notice?: ScanNotice;
  /** For `wrong-site`: the site the sample is booked at (public name and address only). */
  intendedSite?: { name: string; addressLine: string; city: string };
  key: string;
}

/**
 * `scanCustodyCode` with the QR text or the package code. An accepted package goes into this
 * browser's cart for the booking and the page reloads to show it; a scan of another booking at
 * this site opens that booking's counter page. A refused scan shows why, and nothing is added.
 */
export async function scanAction(_previous: ScanState, form: FormData): Promise<ScanState> {
  const fresh = (extra: Omit<ScanState, 'key'>): ScanState => ({ ...extra, key: randomUUID() });
  const gate = await actionGate(MAKER_ROLES);
  if (!gate.ok) return fresh({ notice: gate.reason === 'unavailable' ? 'failed' : gate.reason });
  const bookingId = field(form, 'bookingId');
  const siteId = field(form, 'siteId');
  if (!isUuid(bookingId) || !isUuid(siteId)) return fresh({ notice: 'not-found' });
  const code = readCode(field(form, 'code'));
  if (code === null) return fresh({ notice: 'unreadable' });

  const { data, response, error } = await api(gate.token).POST('/custody/scan', {
    params: { header: { 'Idempotency-Key': formKey(form.get('key')) } },
    body: {
      ...code,
      siteId,
      deviceId: await deviceId(),
      // Milliseconds since 1970: grows with every scan of this browser and never repeats.
      clientSeq: Date.now(),
      clientRecordedAt: new Date().toISOString(),
    },
  });
  if (data === undefined) {
    const problem = readProblem(response, error);
    const meta = (error as { meta?: { intendedSite?: ScanState['intendedSite'] } } | undefined)
      ?.meta;
    return fresh({
      notice: scanNotice(problem),
      ...(meta?.intendedSite === undefined ? {} : { intendedSite: meta.intendedSite }),
    });
  }

  const jar = await cookies();
  const cart = addToCart(readCart(jar.get(CART_COOKIE)?.value), {
    bookingId: data.booking.id,
    lockVersion: data.booking.lockVersion,
    scanEventId: data.scanEvent.id,
    package:
      data.package === null
        ? null
        : {
            packageId: data.package.id,
            seqNo: data.package.seqNo,
            total: data.package.total,
            manual: data.scanEvent.type === 'MANUAL_LOOKUP',
            topUp: data.package.isTopUp,
          },
  });
  jar.set(CART_COOKIE, writeCart(cart), {
    httpOnly: true,
    sameSite: 'lax',
    secure: secure(),
    path: '/lab',
    maxAge: SIX_HOURS,
  });
  const seq = data.package === null ? 'booking' : String(data.package.seqNo);
  redirect(`/lab/bookings/${data.booking.id}/receive?scanned=${seq}`);
}

/** Forgets this browser's scans (a "Start again" at the counter). */
export async function clearScansAction(form: FormData): Promise<void> {
  const jar = await cookies();
  jar.delete({ name: CART_COOKIE, path: '/lab' });
  const bookingId = field(form, 'bookingId');
  redirect(isUuid(bookingId) ? `/lab/bookings/${bookingId}/receive` : '/lab/inbox');
}

// ---- Receipt photos (D1 L3.6) --------------------------------------------------------------------

export type PhotoTicket =
  | { ok: true; fileId: string; uploadUrl: string; headers: Record<string, string> }
  | { ok: false; reason: 'type' | 'size' | ReceiptNotice };

/**
 * A pre-signed upload URL for one receipt photo (`createReceiptPhotoUploadUrl`). The browser then
 * sends the file straight to storage; this server never sees it. The URL is never logged or kept.
 */
export async function requestPhotoUploadAction(request: {
  bookingId: string;
  contentType: string;
  sizeBytes: number;
}): Promise<PhotoTicket> {
  const gate = await actionGate(MAKER_ROLES);
  if (!gate.ok)
    return { ok: false, reason: gate.reason === 'unavailable' ? 'failed' : gate.reason };
  if (!isUuid(request.bookingId)) return { ok: false, reason: 'not-found' };
  const check = checkPhoto({ type: request.contentType, size: request.sizeBytes });
  if (check !== 'ok') return { ok: false, reason: check };
  const { data, response, error } = await api(gate.token).POST(
    '/bookings/{id}/receipts/photos/upload-url',
    {
      params: { path: { id: request.bookingId }, header: { 'Idempotency-Key': randomUUID() } },
      body: {
        contentType: request.contentType as 'image/jpeg' | 'image/png' | 'image/heic',
        sizeBytes: request.sizeBytes,
      },
    },
  );
  if (data === undefined) return { ok: false, reason: receiptNotice(readProblem(response, error)) };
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

// ---- The Maker's receipt (D1 L3.5 to L3.6, M3) ---------------------------------------------------

export interface ReceiptFormState {
  notice?: ReceiptNotice | 'no-packages';
  values?: Record<string, string>;
  key: string;
}

/**
 * `submitReceipt` (T-13, or T-17 for a replacement) with the packages this browser scanned and the
 * Maker's checks. `If-Match` is the booking version the last scan returned. On success the cart is
 * cleared and the Maker lands on the booking, which now waits for a Checker.
 */
export async function submitReceiptAction(
  _previous: ReceiptFormState,
  form: FormData,
): Promise<ReceiptFormState> {
  const values = {
    actualPackageCount: field(form, 'actualPackageCount'),
    condition: field(form, 'condition'),
    observedBatchNo: field(form, 'observedBatchNo'),
    discrepancyNotes: field(form, 'discrepancyNotes'),
    itemMatches: String(checked(form, 'itemMatches')),
    batchMatches: String(checked(form, 'batchMatches')),
    quantitySufficient: String(checked(form, 'quantitySufficient')),
    sealIntact: String(checked(form, 'sealIntact')),
  };
  const fail = (notice: ReceiptFormState['notice']): ReceiptFormState => ({
    ...(notice === undefined ? {} : { notice }),
    values,
    key: randomUUID(),
  });
  const gate = await actionGate(MAKER_ROLES);
  if (!gate.ok) return fail(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const bookingId = field(form, 'bookingId');
  if (!isUuid(bookingId)) return fail('not-found');
  const jar = await cookies();
  const cart = readCart(jar.get(CART_COOKIE)?.value);
  if (cart === null || cart.bookingId !== bookingId || cart.packages.length === 0) {
    return fail('no-packages');
  }
  const count = Number(values.actualPackageCount);
  const photoFileIds = form
    .getAll('photoFileId')
    .filter((id): id is string => isUuid(id))
    .slice(0, PHOTO_MAX_COUNT);
  const discrepancyFlag = checked(form, 'discrepancyFlag');
  const notes = values.discrepancyNotes.trim();
  const observed = values.observedBatchNo.trim();

  const { data, response, error } = await api(gate.token).POST('/bookings/{id}/receipts', {
    params: {
      path: { id: bookingId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etagOf(cart.lockVersion) },
    },
    body: {
      receivedAt: new Date().toISOString(),
      actualPackageCount: Number.isInteger(count) && count >= 0 ? count : cart.packages.length,
      condition: values.condition,
      itemMatches: checked(form, 'itemMatches'),
      batchMatches: checked(form, 'batchMatches'),
      quantitySufficient: checked(form, 'quantitySufficient'),
      sealIntact: checked(form, 'sealIntact'),
      ...(observed === '' ? {} : { observedBatchNo: observed }),
      discrepancyFlag,
      ...(notes === '' ? {} : { discrepancyNotes: notes }),
      packages: cart.packages.map((p) => ({ packageId: p.packageId, scanEventId: p.scanEventId })),
      ...(photoFileIds.length === 0 ? {} : { photoFileIds }),
    },
  });
  if (data === undefined) return fail(receiptNotice(readProblem(response, error)));
  jar.delete({ name: CART_COOKIE, path: '/lab' });
  redirect(`/lab/bookings/${bookingId}?receipt=recorded`);
}

// ---- The Checker's decision (D2, M3) -------------------------------------------------------------

export interface DecisionFormState {
  notice?: ReceiptNotice;
  values?: Record<string, string>;
  key: string;
}

const DONE = { approve: 'approved', hold: 'held', reject: 'rejected' } as const;

/**
 * The Checker's decision on a receipt record: approve with the lab sample id (T-14), confirm a
 * discrepancy with a hold reason (T-15), or reject the sample as unfit (T-28). `If-Match` is the
 * record's version. The API refuses a Checker's own record (`SELF_APPROVAL_FORBIDDEN`).
 */
export async function decideReceiptAction(
  _previous: DecisionFormState,
  form: FormData,
): Promise<DecisionFormState> {
  const values = {
    labSampleId: field(form, 'labSampleId'),
    reason: field(form, 'reason'),
    details: field(form, 'details'),
    notes: field(form, 'notes'),
  };
  const fail = (notice: ReceiptNotice): DecisionFormState => ({
    notice,
    values,
    key: randomUUID(),
  });
  const gate = await actionGate(CHECKER_ROLES);
  if (!gate.ok) return fail(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const recordId = field(form, 'recordId');
  const bookingId = field(form, 'bookingId');
  const etag = cleanEtag(field(form, 'etag'));
  const action = field(form, 'decision');
  if (!isUuid(recordId) || !isUuid(bookingId)) return fail('not-found');
  if (etag === null) return fail('changed');
  if (action !== 'approve' && action !== 'hold' && action !== 'reject') return fail('invalid');
  const sampleId = values.labSampleId.trim();
  const details = values.details.trim();
  const notes = values.notes.trim();
  const params = {
    path: { id: recordId },
    header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
  };
  const client = api(gate.token);
  const { response, error } =
    action === 'approve'
      ? await client.POST('/receipts/{id}/approve', {
          params,
          body: { labSampleId: sampleId, ...(notes === '' ? {} : { notes }) },
        })
      : action === 'hold'
        ? await client.POST('/receipts/{id}/confirm-discrepancy', {
            params,
            body: {
              reason: values.reason,
              labSampleId: sampleId,
              ...(details === '' ? {} : { details }),
            },
          })
        : await client.POST('/receipts/{id}/reject-unfit', {
            params,
            body: { reason: values.reason.trim() },
          });
  if (!response.ok) return fail(receiptNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${bookingId}?receipt=${DONE[action]}`);
}

// ---- The customer's hold decision (C7-Hold) -----------------------------------------------------

/**
 * `decideBookingHold`: PROCEED (T-16) or REPLACE (a new label to print). CANCEL is not offered
 * until refunds exist (the API answers 409). `If-Match` is the booking's version.
 */
export async function decideHoldAction(
  _previous: DecisionFormState,
  form: FormData,
): Promise<DecisionFormState> {
  const values = { decision: field(form, 'decision'), notes: field(form, 'notes') };
  const fail = (notice: ReceiptNotice): DecisionFormState => ({
    notice,
    values,
    key: randomUUID(),
  });
  const gate = await actionGate(HOLD_ROLES);
  if (!gate.ok) return fail(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const bookingId = field(form, 'bookingId');
  const etag = cleanEtag(field(form, 'etag'));
  if (!isUuid(bookingId)) return fail('not-found');
  if (etag === null) return fail('changed');
  if (values.decision !== 'PROCEED' && values.decision !== 'REPLACE') return fail('invalid');
  const notes = values.notes.trim();
  const { response, error } = await api(gate.token).POST('/bookings/{id}/hold/decision', {
    params: {
      path: { id: bookingId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
    },
    body: { decision: values.decision, ...(notes === '' ? {} : { notes }) },
  });
  if (!response.ok) return fail(receiptNotice(readProblem(response, error)));
  redirect(`/bookings/${bookingId}?hold=${values.decision === 'PROCEED' ? 'proceed' : 'replace'}`);
}
