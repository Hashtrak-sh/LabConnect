'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import { cleanEtag, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import { istToday, TESTER_ROLES, type TestingNotice, testingNotice } from './testing-model';

export interface TestingFormState {
  notice?: TestingNotice;
  values?: Record<string, string>;
  key: string;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** The checks every testing form shares: a Maker, a booking id and the version it was shown at. */
async function prepare(form: FormData, values: Record<string, string>) {
  const fail = (notice: TestingNotice): TestingFormState => ({ notice, values, key: randomUUID() });
  const gate = await actionGate(TESTER_ROLES);
  if (!gate.ok) {
    return {
      ok: false as const,
      state: fail(gate.reason === 'unavailable' ? 'failed' : gate.reason),
    };
  }
  const id = field(form, 'bookingId');
  const etag = cleanEtag(field(form, 'etag'));
  if (!isUuid(id)) return { ok: false as const, state: fail('not-found') };
  if (etag === null) return { ok: false as const, state: fail('changed') };
  return { ok: true as const, token: gate.token, id, etag, fail };
}

/** `startBookingTesting` (T-18) with the expected report date. */
export async function startTestingAction(
  _previous: TestingFormState,
  form: FormData,
): Promise<TestingFormState> {
  const values = { expectedReportDate: field(form, 'expectedReportDate') };
  const ready = await prepare(form, values);
  if (!ready.ok) return ready.state;
  if (values.expectedReportDate < istToday(new Date())) return ready.fail('past');
  const { response, error } = await api(ready.token).POST('/bookings/{id}/start-testing', {
    params: {
      path: { id: ready.id },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': ready.etag },
    },
    body: { expectedReportDate: values.expectedReportDate },
  });
  if (!response.ok) return ready.fail(testingNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${ready.id}?testing=started`);
}

/** `updateBookingExpectedReportDate`: a new date and the reason the customer sees. */
export async function changeReportDateAction(
  _previous: TestingFormState,
  form: FormData,
): Promise<TestingFormState> {
  const values = {
    expectedReportDate: field(form, 'expectedReportDate'),
    reason: field(form, 'reason').trim(),
  };
  const ready = await prepare(form, values);
  if (!ready.ok) return ready.state;
  if (values.expectedReportDate < istToday(new Date())) return ready.fail('past');
  if (values.reason === '') return ready.fail('invalid');
  const { response, error } = await api(ready.token).PATCH('/bookings/{id}/expected-report-date', {
    params: { path: { id: ready.id }, header: { 'If-Match': ready.etag } },
    body: { expectedReportDate: values.expectedReportDate, reason: values.reason },
  });
  if (!response.ok) return ready.fail(testingNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${ready.id}?testing=eta`);
}

/** `setBookingLineStatus`: one test one step; a cancellation needs a reason. */
export async function lineStatusAction(
  _previous: TestingFormState,
  form: FormData,
): Promise<TestingFormState> {
  const values = { status: field(form, 'status'), reason: field(form, 'reason').trim() };
  const ready = await prepare(form, values);
  if (!ready.ok) return ready.state;
  const lineId = field(form, 'lineId');
  if (!isUuid(lineId)) return ready.fail('not-found');
  const status = values.status;
  if (status !== 'IN_PROGRESS' && status !== 'DONE' && status !== 'CANCELLED') {
    return ready.fail('invalid');
  }
  if (status === 'CANCELLED' && values.reason === '') return ready.fail('reason');
  const { response, error } = await api(ready.token).POST('/bookings/{id}/lines/{lineId}/status', {
    params: {
      path: { id: ready.id, lineId },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': ready.etag },
    },
    body: { status, ...(status === 'CANCELLED' ? { reason: values.reason } : {}) },
  });
  if (!response.ok) return ready.fail(testingNotice(readProblem(response, error)));
  redirect(`/lab/bookings/${ready.id}?testing=line`);
}
