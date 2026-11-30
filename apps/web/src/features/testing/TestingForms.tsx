'use client';

import { Alert, Button, Field, fieldProps, Input, Select, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState } from 'react';
import type messages from '../../../messages/en.json';
import {
  changeReportDateAction,
  lineStatusAction,
  startTestingAction,
  type TestingFormState,
} from './testing-actions';
import type { LineStatus, TestingNotice } from './testing-model';

export type TestingText = typeof messages.testing;

function Notice({
  notice,
  text,
  reloadHref,
}: {
  notice: TestingNotice | undefined;
  text: TestingText;
  reloadHref: string;
}) {
  if (notice === undefined) return null;
  const messageOf: Record<TestingNotice, string> = {
    changed: text.noticeChanged,
    state: text.noticeState,
    past: text.noticePast,
    invalid: text.noticeInvalid,
    reason: text.noticeReason,
    forbidden: text.noticeForbidden,
    'not-found': text.noticeNotFound,
    busy: text.noticeBusy,
    'signed-out': text.noticeSignedOut,
    failed: text.noticeFailed,
  };
  const reload = notice === 'changed' || notice === 'state';
  return (
    <Alert tone={reload || notice === 'busy' ? 'warning' : 'danger'}>
      <p>{messageOf[notice]}</p>
      {reload && <Link href={reloadHref}>{text.reload}</Link>}
    </Alert>
  );
}

interface Common {
  text: TestingText;
  bookingId: string;
  etag: string;
  initialKey: string;
  reloadHref: string;
}

function Hidden({
  bookingId,
  etag,
  stateKey,
}: {
  bookingId: string;
  etag: string;
  stateKey: string;
}) {
  return (
    <>
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="etag" value={etag} />
      <input type="hidden" name="key" value={stateKey} />
    </>
  );
}

/** Start testing (T-18) with the expected report date (board M4). */
export function StartTestingForm({
  text,
  bookingId,
  etag,
  initialKey,
  reloadHref,
  minDate,
}: Common & { minDate: string }) {
  const [state, action, pending] = useActionState<TestingFormState, FormData>(startTestingAction, {
    key: initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <Hidden bookingId={bookingId} etag={etag} stateKey={state.key} />
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />
      <p>{text.startIntro}</p>
      <Field id="testing-date" label={text.expectedDate}>
        <Input
          {...fieldProps('testing-date', { required: true })}
          type="date"
          name="expectedReportDate"
          min={minDate}
          required
          defaultValue={state.values?.expectedReportDate ?? ''}
        />
      </Field>
      <div>
        <Button type="submit" disabled={pending}>
          {text.startSubmit}
        </Button>
      </div>
    </form>
  );
}

/** A new expected report date and the reason the customer sees (EC-36, EC-37). */
export function ReportDateForm({
  text,
  bookingId,
  etag,
  initialKey,
  reloadHref,
  minDate,
  current,
}: Common & { minDate: string; current: string | null }) {
  const [state, action, pending] = useActionState<TestingFormState, FormData>(
    changeReportDateAction,
    { key: initialKey },
  );
  return (
    <form action={action} className="flex flex-col gap-3">
      <Hidden bookingId={bookingId} etag={etag} stateKey={state.key} />
      <h3 className="font-semibold">{text.etaTitle}</h3>
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />
      <Field id="eta-date" label={text.newDate}>
        <Input
          {...fieldProps('eta-date', { required: true })}
          type="date"
          name="expectedReportDate"
          min={minDate}
          required
          defaultValue={state.values?.expectedReportDate ?? current ?? ''}
        />
      </Field>
      <Field id="eta-reason" label={text.etaReason}>
        <Textarea
          {...fieldProps('eta-reason', { required: true })}
          name="reason"
          maxLength={2000}
          rows={2}
          required
          defaultValue={state.values?.reason ?? ''}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {text.etaSubmit}
        </Button>
        <Button asChild variant="secondary">
          <Link href={reloadHref}>{text.cancel}</Link>
        </Button>
      </div>
    </form>
  );
}

/** One test's next status; a cancellation needs a reason (board M4 "Per-line status"). */
export function LineStatusForm({
  text,
  bookingId,
  etag,
  initialKey,
  reloadHref,
  lineId,
  testName,
  moves,
}: Common & {
  lineId: string;
  testName: string;
  moves: readonly Exclude<LineStatus, 'NOT_STARTED'>[];
}) {
  const [state, action, pending] = useActionState<TestingFormState, FormData>(lineStatusAction, {
    key: initialKey,
  });
  const label: Record<Exclude<LineStatus, 'NOT_STARTED'>, string> = {
    IN_PROGRESS: text.statusInProgress,
    DONE: text.statusDone,
    CANCELLED: text.statusCancelled,
  };
  const id = `line-${lineId}`;
  return (
    <form action={action} className="flex flex-col gap-2">
      <Hidden bookingId={bookingId} etag={etag} stateKey={state.key} />
      <input type="hidden" name="lineId" value={lineId} />
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />
      <div className="flex flex-wrap items-end gap-2">
        <Field id={`${id}-status`} label={`${text.colChange}: ${testName}`}>
          <Select
            key={state.key}
            {...fieldProps(`${id}-status`)}
            name="status"
            defaultValue={state.values?.status ?? moves[0]}
          >
            {moves.map((move) => (
              <option key={move} value={move}>
                {label[move]}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="secondary" disabled={pending}>
          {text.lineSave}
        </Button>
      </div>
      {moves.includes('CANCELLED') && (
        <Field id={`${id}-reason`} label={text.lineReason} help={text.lineCancelNote}>
          <Input
            {...fieldProps(`${id}-reason`, { help: text.lineCancelNote })}
            name="reason"
            maxLength={2000}
            defaultValue={state.values?.reason ?? ''}
          />
        </Field>
      )}
    </form>
  );
}
