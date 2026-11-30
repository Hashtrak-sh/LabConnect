'use client';

import { Alert, Button, Field, fieldProps, Input, Select, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState, useRef, useState } from 'react';
import type messages from '../../../messages/en.json';
import {
  createDraftAction,
  publishVersionAction,
  type ReportFormState,
  requestReportUploadAction,
  returnVersionAction,
  submitVersionAction,
} from './report-actions';
import { checkReportFile, type ReportNotice } from './report-model';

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
    'qr-invalid': text.noticeQrInvalid,
    'package-voided': text.noticePackageVoided,
    self: text.noticeSelf,
    'step-up': text.noticeStepUp,
    'mfa-invalid': text.noticeMfaInvalid,
    'mfa-locked': text.noticeMfaLocked,
    'mfa-enrol': text.noticeMfaEnrol,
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
export interface DraftPackage {
  id: string;
  label: string;
}

/**
 * The Maker's draft (boards F6, M5, M6): the PDF goes straight to storage through a pre-signed
 * URL, then the details, the statement of conformity per booked test, and the package the report
 * is bound to (picked, or its QR scanned into the field by a scanner).
 */
export function DraftForm({
  text,
  bookingId,
  initialKey,
  reloadHref,
  lines,
  packages,
  reportNo,
  ulrNo,
  today,
}: {
  text: ReportText;
  bookingId: string;
  initialKey: string;
  reloadHref: string;
  lines: readonly DraftLine[];
  packages: readonly DraftPackage[];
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
        <Field id={'report-f5'} label={text.bindPick}>
          <Select
            {...fieldProps('report-f5')}
            name="packageId"
            defaultValue={values.packageId ?? packages[0]?.id ?? ''}
          >
            {packages.map((pkg) => (
              <option key={pkg.id} value={pkg.id}>
                {pkg.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={'report-f6'} label={text.bindScan} help={text.bindScanHint}>
          <Input
            {...fieldProps('report-f6', { help: text.bindScanHint })}
            name="scanned"
            maxLength={200}
            autoComplete="off"
            defaultValue={values.scanned ?? ''}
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

/** "Submit for Checker review" (T-19, board F6). */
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

/** "Return to Maker" with what needs fixing (T-20, boards D3, M7). */
export function ReturnForm(props: VersionCommon & { cancelHref: string }) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(returnVersionAction, {
    key: props.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <VersionHidden {...props} stateKey={state.key} />
      <Notice notice={state.notice} text={props.text} reloadHref={props.reloadHref} />
      <Field id={'report-f7'} label={props.text.returnLabel} help={props.text.returnHint} required>
        <Textarea
          {...fieldProps('report-f7', { required: true, help: props.text.returnHint })}
          name="comments"
          required
          maxLength={4000}
          rows={4}
          defaultValue={state.values?.comments ?? ''}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {props.text.returnButton}
        </Button>
        <Button asChild variant="secondary">
          <Link href={props.cancelHref}>{props.text.cancel}</Link>
        </Button>
      </div>
    </form>
  );
}

/** "Publish report" with the authenticator code (T-21, board D3 "Confirm it's you"). */
export function PublishForm(props: VersionCommon & { reportNo: string }) {
  const [state, action, pending] = useActionState<ReportFormState, FormData>(publishVersionAction, {
    key: props.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <VersionHidden {...props} stateKey={state.key} />
      <Notice notice={state.notice} text={props.text} reloadHref={props.reloadHref} />
      <p className="text-sm">{props.text.publishEffect}</p>
      <Field
        id="report-mfa"
        label={props.text.mfaLabel}
        help={props.text.mfaHint.replace('{reportNo}', props.reportNo)}
        required
      >
        <Input
          {...fieldProps('report-mfa', { required: true, help: props.text.mfaHint })}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          required
        />
      </Field>
      <div>
        <Button type="submit" disabled={pending}>
          {props.text.publishButton}
        </Button>
      </div>
    </form>
  );
}
