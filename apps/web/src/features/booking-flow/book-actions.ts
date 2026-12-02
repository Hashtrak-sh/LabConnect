'use server';

import { randomUUID } from 'node:crypto';
import type { components } from '@labconnect/api-contract';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import { cleanEtag, formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import {
  type BookingDraft,
  BOOKER_ROLES,
  type DraftField,
  readDraft,
  type SubmitNotice,
  submitNotice,
  toCreateBody,
} from './book-model';

type Estimate = components['schemas']['BookingEstimate'];
type Duplicates = components['schemas']['BookingDuplicateCheck'];

/** The booking form's state: editing, or reviewing the estimate before submitting (C3). */
export interface BookState {
  phase: 'edit' | 'review';
  draft?: BookingDraft;
  errors?: DraftField[];
  notice?: SubmitNotice;
  estimate?: Estimate;
  duplicates?: Duplicates;
  /** The idempotency key of the next submission: one per review, so a double click books once. */
  key: string;
}

/** A text field of the form, `''` when absent or not text. */
function textOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** The slots the page offered, as `id|date` hidden fields: the slot's date is the drop date. */
function slotDates(form: FormData): Map<string, string> {
  const dates = new Map<string, string>();
  for (const value of form.getAll('slotOption')) {
    if (typeof value !== 'string') continue;
    const [id = '', date = ''] = value.split('|');
    if (isUuid(id) && /^\d{4}-\d{2}-\d{2}$/.test(date)) dates.set(id, date);
  }
  return dates;
}

/**
 * The booking form (boards K1, C3). `intent=review` checks the fields, asks for the estimate and
 * the duplicate warning (BR-016) and shows the review; `intent=edit` goes back; `intent=submit`
 * submits (`createBooking`, T-01) and opens the new booking. A refusal keeps everything typed.
 */
export async function bookAction(previous: BookState, form: FormData): Promise<BookState> {
  const draft = readDraft(form);
  const intent = form.get('intent');
  const edit = (extra: Partial<BookState> = {}): BookState => ({
    phase: 'edit',
    draft,
    key: randomUUID(),
    ...extra,
  });
  if (intent === 'edit') return edit();
  const gate = await actionGate(BOOKER_ROLES);
  if (!gate.ok) return edit({ notice: gate.reason === 'unavailable' ? 'failed' : gate.reason });
  if (!isUuid(draft.labSiteId)) return edit({ notice: 'failed' });
  const built = toCreateBody(draft, slotDates(form));
  if (!built.ok) return edit({ errors: built.errors });
  const client = api(gate.token);

  if (intent === 'submit') {
    const { data, response, error } = await client.POST('/bookings', {
      params: { header: { 'Idempotency-Key': formKey(form.get('key')) } },
      body: built.body,
    });
    if (data !== undefined) redirect(`/bookings/${data.id}?submitted=1`);
    return edit({ notice: submitNotice(readProblem(response, error)) });
  }

  const estimate = await client.POST('/bookings/estimate', {
    params: { header: { 'Idempotency-Key': randomUUID() } },
    body: { labSiteId: built.body.labSiteId, lines: built.body.lines, slotId: built.body.slotId },
  });
  if (estimate.data === undefined) {
    return edit({ notice: submitNotice(readProblem(estimate.response, estimate.error)) });
  }
  const check = await client.POST('/bookings/duplicate-check', {
    params: { header: { 'Idempotency-Key': randomUUID() } },
    body: { itemName: draft.itemName, batchNo: draft.batchNo, lines: built.body.lines },
  });
  const duplicates: Duplicates | undefined = check.data;
  return {
    phase: 'review',
    draft,
    estimate: estimate.data,
    ...(duplicates === undefined ? {} : { duplicates }),
    key: previous.phase === 'review' ? previous.key : randomUUID(),
  };
}

export type ChangeNotice =
  'signed-out' | 'forbidden' | 'changed' | 'state' | 'invalid' | 'slot' | 'failed';

export interface ChangeState {
  notice?: ChangeNotice;
  key: string;
}

function changeNotice(status: number, code: string | undefined): ChangeNotice {
  if (status === 401) return 'signed-out';
  if (status === 403) return 'forbidden';
  if (status === 412) return 'changed';
  if (status === 409) return code === 'SLOT_UNAVAILABLE' ? 'slot' : 'state';
  if (status === 422) return 'invalid';
  return 'failed';
}

/**
 * "Edit the request" (board K4): the item, the batch and the number of samples (`updateBooking`,
 * T-02); the rest of the request is kept as it was (the `request` hidden field, from the booking
 * the page showed; the API checks it again). Restarts the lab's decision time.
 */
export async function editRequestAction(
  _previous: ChangeState,
  form: FormData,
): Promise<ChangeState> {
  const refused = (notice: ChangeNotice): ChangeState => ({ notice, key: randomUUID() });
  const gate = await actionGate(BOOKER_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const id = form.get('bookingId');
  const etag = cleanEtag(form.get('etag'));
  if (!isUuid(id)) return refused('failed');
  if (etag === null) return refused('changed');
  const itemName = textOf(form, 'itemName').trim();
  const batchNo = textOf(form, 'batchNo').trim();
  const count = Number(form.get('sampleCount'));
  if (itemName === '' || itemName.length > 200 || batchNo === '' || batchNo.length > 100)
    return refused('invalid');
  if (!Number.isInteger(count) || count < 1 || count > 50) return refused('invalid');
  let body: components['schemas']['BookingUpdate'];
  try {
    const current = JSON.parse(textOf(form, 'request')) as Pick<
      components['schemas']['BookingCreate'],
      'samples' | 'conformityRequired' | 'decisionRule' | 'specialInstructions'
    >;
    // An added sample is like the first one.
    const samples = Array.from({ length: count }, (_, index) => ({
      ...(current.samples[index] ?? current.samples[0]),
      itemName,
      batchNo,
    })) as typeof current.samples;
    body = { ...current, samples };
  } catch {
    return refused('failed');
  }
  const { response, error } = await api(gate.token).PATCH('/bookings/{id}', {
    params: { path: { id }, header: { 'If-Match': etag } },
    body,
  });
  if (response.ok) redirect(`/bookings/${id}?edited=1`);
  const problem = readProblem(response, error);
  return refused(changeNotice(problem.status, problem.code));
}

/** "Withdraw request" (K4): `cancelBooking` (T-25, free before handover), reason CUSTOMER_REQUEST. */
export async function withdrawAction(_previous: ChangeState, form: FormData): Promise<ChangeState> {
  const refused = (notice: ChangeNotice): ChangeState => ({ notice, key: randomUUID() });
  const gate = await actionGate(BOOKER_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const id = form.get('bookingId');
  const etag = cleanEtag(form.get('etag'));
  if (!isUuid(id)) return refused('failed');
  if (etag === null) return refused('changed');
  const notes = textOf(form, 'notes').trim();
  if (notes.length > 2000) return refused('invalid');
  const { response, error } = await api(gate.token).POST('/bookings/{id}/cancel', {
    params: {
      path: { id },
      header: { 'Idempotency-Key': formKey(form.get('key')), 'If-Match': etag },
    },
    body: { reasonCode: 'CUSTOMER_REQUEST', ...(notes === '' ? {} : { notes }) },
  });
  if (response.ok) redirect(`/bookings/${id}?withdrawn=1`);
  const problem = readProblem(response, error);
  return refused(changeNotice(problem.status, problem.code));
}
