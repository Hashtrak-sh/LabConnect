'use client';

import { Alert, Button, Field, fieldProps, Input, Select, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState, useRef, useState } from 'react';
import type messages from '../../../messages/en.json';
import {
  createDraftAction,
  releaseVersionAction,
  reopenVersionAction,
  type ReportFormState,
  requestReportUploadAction,
  submitVersionAction,
} from './report-actions';
import { checkReportFile, type ReportNotice, REVIEW_CHECKLIST } from './report-model';

export type ReportText = typeof messages.report;

function Notice({
  notice,
  text,
  reloadHref,
}: {
  notice: ReportNotice | undefined;
  text: ReportText;
  reloadHref: string;
}) {
  if (notice === undefined) return null;
  const messageOf: Record<ReportNotice, string> = {
    changed: text.noticeChanged,
    state: text.noticeState,
    invalid: text.noticeInvalid,
    'file-pending': text.noticeFilePending,
    'ulr-taken': text.noticeUlrTaken,
    parameter: text.noticeParameter,
    checklist: text.noticeChecklist,
    forbidden: text.noticeForbidden,
    'not-found': text.noticeNotFound,
    busy: text.noticeBusy,
    'signed-out': text.noticeSignedOut,
    failed: text.noticeFailed,
  };
  const reload = notice === 'changed' || notice === 'state';
  return (
    <Alert tone={reload || notice === 'busy' || notice === 'file-pending' ? 'warning' : 'danger'}>
      <p>{messageOf[notice]}</p>
      {reload && <Link href={reloadHref}>{text.reload}</Link>}
    </Alert>
  );
}

export interface DraftLine {
  id: string;
  name: string;
}
export interface DraftSample {
  id: string;
  label: string;
}

/**
 * The lab's draft (boards F6, M5, M6): the PDF goes straight to storage through a pre-signed
 * URL, then the details, the statement of conformity per booked test, and the sample the report
 * is bound to, with the numbers typed from it.
 */
export function DraftForm({
  text,
  bookingId,
  initialKey,
  reloadHref,
  lines,
  samples,
  reportNo,
  ulrNo,
  today,
}: {
  text: ReportText;
  bookingId: string;
  initialKey: string;
  reloadHref: string;
  lines: readonly DraftLine[];
  samples: readonly DraftSample[];
  reportNo: string | null;
  ulrNo: string | null;
  today: string;
}) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(createDraftAction, {
    key: initialKey,
  });
  const [file, setFile] = useState<{ id: string; name: string } | null>(null);
  const [upload, setUpload] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const picker = useRef<HTMLInputElement>(null);
  const values = state.values ?? {};

  async function sendFile() {
    const chosen = picker.current?.files?.[0];
    if (chosen === undefined) return;
    const check = checkReportFile(chosen);
    if (check !== 'ok') {
      setUpload({ busy: false, error: check === 'type' ? text.fileType : text.fileSize });
      return;
    }
    setUpload({ busy: true });
    const ticket = await requestReportUploadAction({
      bookingId,
      contentType: chosen.type,
      sizeBytes: chosen.size,
    }).catch(() => null);
    if (ticket === null || !ticket.ok) {
      setUpload({ busy: false, error: text.fileFailed });
      return;
    }
    try {
      // The browser sets Content-Length from the body; the signed Content-Type must match.
      const headers = Object.fromEntries(
        Object.entries(ticket.headers).filter(([name]) => name.toLowerCase() !== 'content-length'),
      );
      const response = await fetch(ticket.uploadUrl, { method: 'PUT', headers, body: chosen });
      if (!response.ok) throw new Error('upload refused');
    } catch {
      setUpload({ busy: false, error: text.fileFailed });
      return;
    }
    setFile({ id: ticket.fileId, name: chosen.name });
    setUpload({ busy: false });
  }

  return (
    <form action={action} className="flex flex-col gap-5">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="key" value={state.key} />
      <input type="hidden" name="fileId" value={file?.id ?? values.fileId ?? ''} />
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />

      <fieldset className="flex flex-col gap-2">
        <legend className="font-semibold">{text.stepFile}</legend>
        <label className="flex flex-col gap-1 text-sm">
          <span>{text.fileLabel}</span>
          <input
            ref={picker}
            type="file"
            accept="application/pdf"
            onChange={() => void sendFile()}
            disabled={upload.busy}
            className="min-h-11"
          />
        </label>
        <p className="text-sm text-text-muted" role="status">
          {upload.busy ? text.fileSending : file === null ? text.fileHint : text.fileSent}
        </p>
        {upload.error !== undefined && <Alert tone="danger">{upload.error}</Alert>}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-semibold">{text.stepDetails}</legend>
        <Field id={'report-f1'} label={text.reportNo} required>
          <Input
            {...fieldProps('report-f1', { required: true })}
            name="reportNo"
            required
            maxLength={60}
            defaultValue={values.reportNo ?? reportNo ?? ''}
          />
        </Field>
        <Field id={'report-f2'} label={text.ulrNo} help={text.ulrHint}>
          <Input
            {...fieldProps('report-f2', { help: text.ulrHint })}
            name="ulrNo"
            maxLength={30}
            defaultValue={values.ulrNo ?? ulrNo ?? ''}
          />
        </Field>
        <Field id={'report-f3'} label={text.issueDate} required>
          <Input
            {...fieldProps('report-f3', { required: true })}
            type="date"
            name="issueDate"
            required
            defaultValue={values.issueDate ?? today}
          />
        </Field>
      </fieldset>

      {lines.length > 0 && (
        <fieldset className="flex flex-col gap-3">
          <legend className="font-semibold">{text.conformityTitle}</legend>
          {lines.map((line) => (
            <Field key={line.id} id={`report-conformity-${line.id}`} label={line.name}>
              <Select
                {...fieldProps(`report-conformity-${line.id}`)}
                name={`conformity:${line.id}`}
                defaultValue=""
              >
                <option value="">{text.conformityNone}</option>
                <option value="CONFORMS">{text.conforms}</option>
                <option value="DOES_NOT_CONFORM">{text.doesNotConform}</option>
                <option value="NOT_STATED">{text.notStated}</option>
                <option value="NOT_APPLICABLE">{text.notApplicable}</option>
              </Select>
            </Field>
          ))}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-3">
        <legend className="font-semibold">{text.stepBind}</legend>
        <p className="text-sm text-text-muted">{text.bindHint}</p>
        <Field id={'report-f5'} label={text.bindSample}>
          <Select
            {...fieldProps('report-f5')}
            name="sampleId"
            defaultValue={values.sampleId ?? samples[0]?.id ?? ''}
          >
            {samples.map((sample) => (
              <option key={sample.id} value={sample.id}>
                {sample.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={'report-f6'} label={text.bindBookingNo} required>
          <Input
            {...fieldProps('report-f6', { required: true })}
            name="confirmedBookingNo"
            required
            maxLength={20}
            autoComplete="off"
            defaultValue={values.confirmedBookingNo ?? ''}
          />
        </Field>
        <Field id={'report-f8'} label={text.bindBatch} required>
          <Input
            {...fieldProps('report-f8', { required: true })}
            name="confirmedBatchNo"
            required
            maxLength={100}
            autoComplete="off"
            defaultValue={values.confirmedBatchNo ?? ''}
          />
        </Field>
      </fieldset>

      <div>
        <Button
          type="submit"
          disabled={pending || upload.busy || (file === null && !values.fileId)}
        >
          {text.saveDraft}
        </Button>
      </div>
    </form>
  );
}

interface VersionCommon {
  text: ReportText;
  bookingId: string;
  versionId: string;
  etag: string;
  initialKey: string;
  reloadHref: string;
}

function VersionHidden({
  bookingId,
  versionId,
  etag,
  stateKey,
}: {
  bookingId: string;
  versionId: string;
  etag: string;
  stateKey: string;
}) {
  return (
    <>
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="etag" value={etag} />
      <input type="hidden" name="key" value={stateKey} />
    </>
  );
}

/** "Submit for signature" (T-19, board F6). */
export function SubmitForm(props: VersionCommon) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(submitVersionAction, {
    key: props.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <VersionHidden {...props} stateKey={state.key} />
      <Notice notice={state.notice} text={props.text} reloadHref={props.reloadHref} />
      <div>
        <Button type="submit" disabled={pending}>
          {props.text.submit}
        </Button>
      </div>
    </form>
  );
}

/** "Reopen" with what needs fixing (T-20, boards D3, M7). */
export function ReopenForm(props: VersionCommon & { cancelHref: string }) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(reopenVersionAction, {
    key: props.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <VersionHidden {...props} stateKey={state.key} />
      <Notice notice={state.notice} text={props.text} reloadHref={props.reloadHref} />
      <Field id={'report-f7'} label={props.text.reopenLabel} help={props.text.reopenHint} required>
        <Textarea
          {...fieldProps('report-f7', { required: true, help: props.text.reopenHint })}
          name="comments"
          required
          maxLength={4000}
          rows={4}
          defaultValue={state.values?.comments ?? ''}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {props.text.reopenButton}
        </Button>
        <Button asChild variant="secondary">
          <Link href={props.cancelHref}>{props.text.cancel}</Link>
        </Button>
      </div>
    </form>
  );
}

/** "Review, sign and release" (T-21, H-05): every item of the checklist is confirmed first. */
export function ReleaseForm(props: VersionCommon & { reportNo: string }) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(releaseVersionAction, {
    key: props.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <VersionHidden {...props} stateKey={state.key} />
      <Notice notice={state.notice} text={props.text} reloadHref={props.reloadHref} />
      <fieldset className="flex flex-col">
        {REVIEW_CHECKLIST.map((item) => (
          <label key={`${item}-${state.key}`} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name={item} required />
            <span>{props.text[`check_${item}`]}</span>
          </label>
        ))}
      </fieldset>
      <p className="text-sm">{props.text.releaseEffect}</p>
      <div>
        <Button type="submit" disabled={pending}>
          {props.text.releaseButton}
        </Button>
      </div>
    </form>
  );
}
