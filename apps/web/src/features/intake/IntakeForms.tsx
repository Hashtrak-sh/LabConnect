'use client';

import { Alert, Button, Field, fieldProps, Input, Select, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState, useRef, useState } from 'react';
import type messages from '../../../messages/en.json';
import {
  consentAction,
  dispatchAction,
  intakeAction,
  type IntakeState,
  requestPhotoUploadAction,
} from './intake-actions';
import { CHECKLIST, checkPhoto, type IntakeNotice, PHOTO_MAX_COUNT } from './intake-model';

export type IntakeText = typeof messages.intake;

const NOTICES: Record<IntakeNotice, keyof IntakeText> = {
  changed: 'noticeChanged',
  state: 'noticeState',
  mismatch: 'noticeMismatch',
  'photo-pending': 'photoPending',
  'photo-needed': 'photoNeeded',
  invalid: 'noticeInvalid',
  forbidden: 'noticeForbidden',
  'not-found': 'noticeNotFound',
  busy: 'noticeBusy',
  'rate-limited': 'noticeRateLimited',
  'signed-out': 'noticeSignedOut',
  failed: 'noticeFailed',
};

function Notice({
  notice,
  text,
  reloadHref,
}: {
  notice: IntakeNotice | undefined;
  text: IntakeText;
  reloadHref: string;
}) {
  if (notice === undefined) return null;
  const reload = notice === 'changed' || notice === 'state' || notice === 'signed-out';
  return (
    <Alert tone={reload || notice === 'busy' || notice === 'photo-pending' ? 'warning' : 'danger'}>
      <p>{text[NOTICES[notice]]}</p>
      {reload && (
        <Link href={notice === 'signed-out' ? '/sign-in' : reloadHref}>{text.reload}</Link>
      )}
    </Alert>
  );
}

interface Common {
  text: IntakeText;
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

/** How the sample is sent (F-02, F-03): the count and the batch are confirmed first. */
export function DispatchForm({
  minDate,
  correction,
  ...props
}: Common & { minDate: string; correction: boolean }) {
  const { text } = props;
  const [state, action, pending] = useActionState<IntakeState, FormData>(dispatchAction, {
    key: props.initialKey,
  });
  const values = state.values ?? {};
  const input = (
    name: string,
    label: string,
    extra: { type?: string; required?: boolean; max?: number; min?: string } = {},
  ) => (
    <Field
      id={`dispatch-${name}`}
      label={label}
      {...(extra.required === true && { required: true })}
    >
      <Input
        {...fieldProps(`dispatch-${name}`, extra.required === true ? { required: true } : {})}
        name={name}
        type={extra.type ?? 'text'}
        maxLength={extra.max}
        min={extra.min}
        defaultValue={values[name] ?? ''}
      />
    </Field>
  );
  return (
    <form action={action} className="flex flex-col gap-3">
      <Hidden bookingId={props.bookingId} etag={props.etag} stateKey={state.key} />
      <Notice notice={state.notice} text={text} reloadHref={props.reloadHref} />
      {input('confirmedSampleCount', text.confirmCount, {
        type: 'number',
        required: true,
        min: '1',
      })}
      {input('confirmedBatchNo', text.confirmBatch, { required: true, max: 100 })}
      <Field id="dispatch-mode" label={text.mode}>
        <Select
          {...fieldProps('dispatch-mode')}
          name="mode"
          defaultValue={values.mode ?? 'COURIER'}
        >
          <option value="COURIER">{text.modeCourier}</option>
          {!correction && <option value="IN_PERSON">{text.modeInPerson}</option>}
        </Select>
      </Field>
      {input('courierName', text.courierName, { max: 120 })}
      {input('awbNo', text.awbNo, { max: 60 })}
      {input('expectedArrival', text.expectedArrival, {
        type: 'date',
        required: true,
        min: minDate,
      })}
      <div>
        <Button type="submit" loading={pending}>
          {correction ? text.dispatchCorrect : text.dispatchSubmit}
        </Button>
      </div>
    </form>
  );
}

/** What the lab found (G-01 to G-04). Accepting needs the full match; the API names a mismatch. */
export function IntakeForm({
  samples,
  reasons,
  ...props
}: Common & {
  samples: { id: string; sampleRef: string }[];
  reasons: { code: string; name: string }[];
}) {
  const { text } = props;
  const [state, action, pending] = useActionState<IntakeState, FormData>(intakeAction, {
    key: props.initialKey,
  });
  const [photos, setPhotos] = useState<string[]>([]);
  const [upload, setUpload] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const picker = useRef<HTMLInputElement>(null);
  const values = state.values ?? {};

  async function addPhoto() {
    const file = picker.current?.files?.[0];
    if (file === undefined) return;
    if (photos.length >= PHOTO_MAX_COUNT) {
      setUpload({ busy: false, error: text.photoLimit });
      return;
    }
    const check = checkPhoto(file);
    if (check !== 'ok') {
      setUpload({ busy: false, error: check === 'type' ? text.photoType : text.photoSize });
      return;
    }
    setUpload({ busy: true });
    const ticket = await requestPhotoUploadAction({
      bookingId: props.bookingId,
      contentType: file.type,
      sizeBytes: file.size,
    }).catch(() => null);
    if (ticket === null || !ticket.ok) {
      setUpload({ busy: false, error: text.photoFailed });
      return;
    }
    try {
      // The browser sets Content-Length from the body; the signed Content-Type must match.
      const headers = Object.fromEntries(
        Object.entries(ticket.headers).filter(([name]) => name.toLowerCase() !== 'content-length'),
      );
      const response = await fetch(ticket.uploadUrl, { method: 'PUT', headers, body: file });
      if (!response.ok) throw new Error('upload refused');
    } catch {
      setUpload({ busy: false, error: text.photoFailed });
      return;
    }
    setPhotos((list) => [...list, ticket.fileId]);
    setUpload({ busy: false });
    if (picker.current !== null) picker.current.value = '';
  }

  const textField = (name: string, label: string, max: number, fallback = '') => (
    <Field id={`intake-${name}`} label={label}>
      <Input
        {...fieldProps(`intake-${name}`)}
        name={name}
        maxLength={max}
        defaultValue={values[name] ?? fallback}
      />
    </Field>
  );

  return (
    <form action={action} className="flex flex-col gap-4">
      <Hidden bookingId={props.bookingId} etag={props.etag} stateKey={state.key} />
      {photos.map((id) => (
        <input key={id} type="hidden" name="photoFileId" value={id} />
      ))}
      <Notice notice={state.notice} text={text} reloadHref={props.reloadHref} />
      {textField('slipRefSeen', text.slipRef, 40)}
      {textField('observedBatchNo', text.observedBatch, 100)}
      <Field id="intake-count" label={text.actualCount} required>
        <Input
          {...fieldProps('intake-count', { required: true })}
          name="actualSampleCount"
          type="number"
          min={0}
          max={50}
          required
          defaultValue={values.actualSampleCount ?? ''}
        />
      </Field>
      <fieldset className="flex flex-col">
        <legend className="mb-1 font-semibold">{text.checklist}</legend>
        {CHECKLIST.map((item) => (
          <label key={`${item}-${state.key}`} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name={item} defaultChecked={values[item] === 'true'} />
            <span>{text[item]}</span>
          </label>
        ))}
      </fieldset>
      {textField('temperatureReading', text.temperature, 40)}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">{text.labIds}</legend>
        <p className="text-sm text-text-muted">{text.labIdsHelp}</p>
        {samples.map((sample) => (
          <div key={sample.id}>
            <input type="hidden" name="sampleId" value={sample.id} />
            {textField(`lab:${sample.id}`, sample.sampleRef, 60)}
          </div>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">{text.photosTitle}</legend>
        <p className="text-sm text-text-muted">{text.photosHint}</p>
        <label className="flex flex-col gap-1 text-sm">
          <span>{text.photoAdd}</span>
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/heic"
            onChange={() => void addPhoto()}
            disabled={upload.busy}
            className="min-h-11"
          />
        </label>
        <p role="status" className="text-sm text-text-muted">
          {upload.busy
            ? text.photoSending
            : photos.length > 0
              ? text.photoSent.replace('{n}', String(photos.length))
              : ''}
        </p>
        {upload.error !== undefined && <Alert tone="danger">{upload.error}</Alert>}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">{text.outcomeTitle}</legend>
        {(
          [
            ['ACCEPTED', text.accept],
            ['AWAITING_CONSENT', text.askCustomer],
            ['REJECTED', text.rejectSample],
          ] as const
        ).map(([value, label]) => (
          <label key={`${value}-${state.key}`} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="outcome"
              value={value}
              defaultChecked={(values.outcome ?? 'ACCEPTED') === value}
            />
            <span>{label}</span>
          </label>
        ))}
        <Field id="intake-reason" label={text.reason}>
          <Select {...fieldProps('intake-reason')} name="reason" defaultValue={values.reason ?? ''}>
            <option value="">{text.reasonNone}</option>
            {reasons.map((reason) => (
              <option key={reason.code} value={reason.code}>
                {reason.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="intake-notes" label={text.deviationNotes}>
          <Textarea
            {...fieldProps('intake-notes')}
            name="deviationNotes"
            maxLength={2000}
            rows={3}
            defaultValue={values.deviationNotes ?? ''}
          />
        </Field>
      </fieldset>
      <div>
        <Button type="submit" loading={pending} disabled={upload.busy}>
          {text.submit}
        </Button>
      </div>
    </form>
  );
}

/** The customer's answer to a deviation (G-03). */
export function ConsentForm(props: Common) {
  const { text } = props;
  const [state, action, pending] = useActionState<IntakeState, FormData>(consentAction, {
    key: props.initialKey,
  });
  const picked = state.values?.decision ?? 'PROCEED';
  const option = (value: string, title: string, description: string, disabled = false) => (
    <label
      className={`flex items-start gap-3 rounded-md border border-border p-4 ${disabled ? 'opacity-60' : ''}`}
    >
      <input
        type="radio"
        name="decision"
        value={value}
        defaultChecked={!disabled && picked === value}
        disabled={disabled}
        className="mt-1 h-5 w-5"
      />
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-text-muted">{description}</span>
      </span>
    </label>
  );
  return (
    <form action={action} className="flex flex-col gap-3">
      <Hidden bookingId={props.bookingId} etag={props.etag} stateKey={state.key} />
      <Notice notice={state.notice} text={text} reloadHref={props.reloadHref} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">{text.holdQuestion}</legend>
        {option('PROCEED', text.proceedTitle, text.proceedText)}
        {option('REPLACE', text.replaceTitle, text.replaceText)}
        {option('CANCEL', text.cancelTitle, text.cancelText, true)}
      </fieldset>
      <Field id="consent-notes" label={text.holdNotes}>
        <Textarea
          {...fieldProps('consent-notes')}
          name="notes"
          maxLength={2000}
          rows={2}
          defaultValue={state.values?.notes ?? ''}
        />
      </Field>
      <div>
        <Button type="submit" loading={pending}>
          {text.holdConfirm}
        </Button>
      </div>
    </form>
  );
}
