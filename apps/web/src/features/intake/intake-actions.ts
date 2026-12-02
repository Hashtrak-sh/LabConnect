'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import { cleanEtag, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import {
  CHECKLIST,
  checkPhoto,
  INTAKE_ROLES,
  type IntakeNotice,
  intakeNotice,
  PHOTO_MAX_COUNT,
  readOutcome,
  SENDER_ROLES,
} from './intake-model';

export interface IntakeState {
  notice?: IntakeNotice;
  values?: Record<string, string>;
  key: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

const refused = (notice: IntakeNotice, values: Record<string, string>): IntakeState => ({
  notice,
  values,
  key: randomUUID(),
});

/** The booking and the version every command names, or why it cannot be sent. */
function target(form: FormData): { id: string; etag: string } | IntakeNotice {
  const id = form.get('bookingId');
  const etag = cleanEtag(form.get('etag'));
  if (!isUuid(id)) return 'not-found';
  return etag === null ? 'changed' : { id, etag };
}

/** `recordBookingDispatch` (T-12 for a courier): how the customer sends the sample. */
export async function dispatchAction(_previous: IntakeState, form: FormData): Promise<IntakeState> {
  const values = {
    mode: field(form, 'mode'),
    courierName: field(form, 'courierName'),
    awbNo: field(form, 'awbNo'),
    expectedArrival: field(form, 'expectedArrival'),
    confirmedSampleCount: field(form, 'confirmedSampleCount'),
    confirmedBatchNo: field(form, 'confirmedBatchNo'),
  };
  const gate = await actionGate(SENDER_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason, values);
  const booking = target(form);
  if (typeof booking === 'string') return refused(booking, values);
  const courier = values.mode === 'COURIER';
  const count = Number(values.confirmedSampleCount);
  if (!courier && values.mode !== 'IN_PERSON') return refused('invalid', values);
  if (courier && (values.courierName === '' || values.awbNo === ''))
    return refused('invalid', values);
  if (!DATE.test(values.expectedArrival) || !Number.isInteger(count) || count < 1)
    return refused('invalid', values);
  if (values.confirmedBatchNo === '') return refused('invalid', values);
  const { response, error } = await api(gate.token).POST('/bookings/{id}/dispatch', {
    params: {
      path: { id: booking.id },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': booking.etag },
    },
    body: {
      mode: courier ? 'COURIER' : 'IN_PERSON',
      courierName: courier ? values.courierName : null,
      awbNo: courier ? values.awbNo : null,
      dispatchedAt: new Date().toISOString(),
      expectedArrival: values.expectedArrival,
      confirmedSampleCount: count,
      confirmedBatchNo: values.confirmedBatchNo,
    },
  });
  if (!response.ok) return refused(intakeNotice(readProblem(response, error)), values);
  redirect(`/bookings/${booking.id}/handover?sent=1`);
}

export type PhotoTicket =
  | { ok: true; fileId: string; uploadUrl: string; headers: Record<string, string> }
  | { ok: false; reason: 'type' | 'size' | IntakeNotice };

/**
 * A pre-signed upload URL for one intake photo (`createIntakePhotoUploadUrl`). The browser then
 * sends the file straight to storage; this server never sees it. The URL is never logged or kept.
 */
export async function requestPhotoUploadAction(request: {
  bookingId: string;
  contentType: string;
  sizeBytes: number;
}): Promise<PhotoTicket> {
  const gate = await actionGate(INTAKE_ROLES);
  if (!gate.ok)
    return { ok: false, reason: gate.reason === 'unavailable' ? 'failed' : gate.reason };
  if (!isUuid(request.bookingId)) return { ok: false, reason: 'not-found' };
  const check = checkPhoto({ type: request.contentType, size: request.sizeBytes });
  if (check !== 'ok') return { ok: false, reason: check };
  const { data, response, error } = await api(gate.token).POST(
    '/bookings/{id}/intake/photos/upload-url',
    {
      params: { path: { id: request.bookingId }, header: { 'Idempotency-Key': randomUUID() } },
      body: {
        contentType: request.contentType as 'image/jpeg' | 'image/png' | 'image/heic',
        sizeBytes: request.sizeBytes,
      },
    },
  );
  if (data === undefined) return { ok: false, reason: intakeNotice(readProblem(response, error)) };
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

/** `recordIntake`: accept (T-13), ask the customer (T-14) or reject (T-15). */
export async function intakeAction(_previous: IntakeState, form: FormData): Promise<IntakeState> {
  const samples = form
    .getAll('sampleId')
    .filter((id): id is string => isUuid(id))
    .map((sampleId) => ({ sampleId, labSampleId: field(form, `lab:${sampleId}`) }));
  const values: Record<string, string> = {
    outcome: field(form, 'outcome'),
    actualSampleCount: field(form, 'actualSampleCount'),
    observedBatchNo: field(form, 'observedBatchNo'),
    slipRefSeen: field(form, 'slipRefSeen'),
    temperatureReading: field(form, 'temperatureReading'),
    reason: field(form, 'reason'),
    deviationNotes: field(form, 'deviationNotes'),
    ...Object.fromEntries(CHECKLIST.map((item) => [item, String(form.get(item) === 'on')])),
    ...Object.fromEntries(samples.map((s) => [`lab:${s.sampleId}`, s.labSampleId])),
  };
  const gate = await actionGate(INTAKE_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason, values);
  const booking = target(form);
  if (typeof booking === 'string') return refused(booking, values);
  const outcome = readOutcome(values.outcome);
  const count = Number(values.actualSampleCount);
  if (outcome === null || !Number.isInteger(count) || count < 0) return refused('invalid', values);
  const photoFileIds = form
    .getAll('photoFileId')
    .filter((id): id is string => isUuid(id))
    .slice(0, PHOTO_MAX_COUNT);
  if (photoFileIds.length === 0) return refused('photo-needed', values);
  const orNull = (value: string | undefined) =>
    value === undefined || value === '' ? null : value;
  const labSampleIds = samples.filter((sample) => sample.labSampleId !== '');
  const { response, error } = await api(gate.token).POST('/bookings/{id}/intake', {
    params: {
      path: { id: booking.id },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': booking.etag },
    },
    body: {
      outcome,
      receivedAt: new Date().toISOString(),
      slipRefSeen: orNull(values.slipRefSeen),
      observedBatchNo: orNull(values.observedBatchNo),
      actualSampleCount: count,
      sealIntact: values.sealIntact === 'true',
      quantitySufficient: values.quantitySufficient === 'true',
      containerCorrect: values.containerCorrect === 'true',
      labelLegible: values.labelLegible === 'true',
      conditionOk: values.conditionOk === 'true',
      temperatureReading: orNull(values.temperatureReading),
      reason: outcome === 'ACCEPTED' ? null : orNull(values.reason),
      deviationNotes: orNull(values.deviationNotes),
      photoFileIds,
      ...(labSampleIds.length === 0 ? {} : { labSampleIds }),
    },
  });
  if (!response.ok) return refused(intakeNotice(readProblem(response, error)), values);
  redirect(`/lab/bookings/${booking.id}?intake=${outcome}`);
}

/**
 * `decideIntakeDeviation`: PROCEED (T-16) or REPLACE (T-17). CANCEL is not offered until refunds
 * exist (the API answers 409).
 */
export async function consentAction(_previous: IntakeState, form: FormData): Promise<IntakeState> {
  const values = { decision: field(form, 'decision'), notes: field(form, 'notes') };
  const gate = await actionGate(SENDER_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason, values);
  const booking = target(form);
  if (typeof booking === 'string') return refused(booking, values);
  const { decision, notes } = values;
  if (decision !== 'PROCEED' && decision !== 'REPLACE') return refused('invalid', values);
  const { response, error } = await api(gate.token).POST('/bookings/{id}/intake/consent', {
    params: {
      path: { id: booking.id },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': booking.etag },
    },
    body: { decision, ...(notes === '' ? {} : { notes }) },
  });
  if (!response.ok) return refused(intakeNotice(readProblem(response, error)), values);
  redirect(`/bookings/${booking.id}?hold=${decision === 'PROCEED' ? 'proceed' : 'replace'}`);
}
