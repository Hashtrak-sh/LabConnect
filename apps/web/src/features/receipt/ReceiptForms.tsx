'use client';

import { Alert, Button, Field, fieldProps, Input, Select, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState, useEffect, useRef, useState } from 'react';
import type messages from '../../../messages/en.json';
import {
  decideHoldAction,
  decideReceiptAction,
  type DecisionFormState,
  type ReceiptFormState,
  requestPhotoUploadAction,
  scanAction,
  type ScanState,
  submitReceiptAction,
} from './receipt-actions';
import { checkPhoto, PHOTO_MAX_COUNT, type ReceiptNotice } from './receipt-model';

export type ReceiptText = typeof messages.receipt;

/** A refused receipt, decision or hold decision as a banner. */
function Notice({
  notice,
  text,
  reloadHref,
}: {
  notice: ReceiptNotice | 'no-packages' | undefined;
  text: ReceiptText;
  reloadHref: string;
}) {
  if (notice === undefined) return null;
  const reload = (message: string) => (
    <Alert tone="warning">
      <p>{message}</p>
      <Link href={reloadHref}>{text.reload}</Link>
    </Alert>
  );
  switch (notice) {
    case 'changed':
      return reload(text.noticeChanged);
    case 'already-decided':
      return reload(text.noticeDecided);
    case 'self-approval':
      return <Alert tone="danger">{text.noticeSelf}</Alert>;
    case 'photo-pending':
      return <Alert tone="warning">{text.photoPending}</Alert>;
    case 'already-received':
      return <Alert tone="danger">{text.noticeAlreadyReceived}</Alert>;
    case 'voided':
      return <Alert tone="danger">{text.noticeVoided}</Alert>;
    case 'invalid':
      return <Alert tone="danger">{text.noticeInvalid}</Alert>;
    case 'no-packages':
      return <Alert tone="warning">{text.noticeNoPackages}</Alert>;
    case 'forbidden':
      return <Alert tone="danger">{text.noticeForbidden}</Alert>;
    case 'not-found':
      return <Alert tone="danger">{text.noticeNotFound}</Alert>;
    case 'busy':
      return <Alert tone="warning">{text.noticeBusy}</Alert>;
    case 'rate-limited':
      return <Alert tone="warning">{text.noticeRateLimited}</Alert>;
    case 'signed-out':
      return (
        <Alert tone="warning">
          <p>{text.noticeSignedOut}</p>
          <Link href="/sign-in">{text.reload}</Link>
        </Alert>
      );
    default:
      return <Alert tone="danger">{text.noticeFailed}</Alert>;
  }
}

// ---- The counter scanner (D1 L3.1 to L3.4, M2) --------------------------------------------------

interface DetectedCode {
  rawValue: string;
}
interface CodeDetector {
  detect(source: HTMLVideoElement): Promise<DetectedCode[]>;
}
type DetectorClass = new (options: { formats: string[] }) => CodeDetector;

/**
 * The scanner: a text field a USB or Bluetooth scanner can type into (it ends with Enter), a
 * package code typed by hand, or the phone camera where the browser can read QR codes
 * (`BarcodeDetector`). Without JavaScript the text field still works.
 */
export function ScanPanel({
  text,
  bookingId,
  siteId,
  initialKey,
}: {
  text: ReceiptText;
  bookingId: string;
  siteId: string;
  initialKey: string;
}) {
  const [state, action, pending] = useActionState<ScanState, FormData>(scanAction, {
    key: initialKey,
  });
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<'off' | 'on' | 'unsupported' | 'denied'>('off');

  useEffect(() => {
    if (camera !== 'on') return;
    let stream: MediaStream | null = null;
    // An object, so the loop sees the cleanup's change (a plain flag reads as always false).
    const run = { stopped: false };
    const stoppedNow = () => run.stopped;
    const Detector = (globalThis as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
    if (
      Detector === undefined ||
      (navigator as { mediaDevices?: MediaDevices }).mediaDevices === undefined
    ) {
      setCamera('unsupported');
      return;
    }
    const detector = new Detector({ formats: ['qr_code'] });
    const release = () => {
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
      } catch {
        setCamera('denied');
        return;
      }
      // Stopped while the browser asked for permission (or a second effect run): let go at once.
      if (stoppedNow()) {
        release();
        return;
      }
      const element = video.current;
      if (element === null) {
        release();
        return;
      }
      element.srcObject = stream;
      await element.play().catch(() => undefined);
      while (!run.stopped) {
        const found = await detector.detect(element).catch(() => []);
        const code = found[0]?.rawValue;
        if (code !== undefined && field.current !== null) {
          field.current.value = code;
          run.stopped = true;
          release();
          setCamera('off');
          form.current?.requestSubmit();
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    })();
    return () => {
      run.stopped = true;
      release();
    };
  }, [camera]);

  const scanMessage: Record<string, string> = {
    'bad-signature': text.scanBadSignature,
    unreadable: text.scanUnreadable,
    voided: text.scanVoided,
    'already-received': text.scanAlreadyReceived,
    'not-waiting': text.scanNotWaiting,
    'not-found': text.scanNotFound,
    forbidden: text.noticeForbidden,
    busy: text.noticeBusy,
    'rate-limited': text.noticeRateLimited,
    'signed-out': text.noticeSignedOut,
    failed: text.noticeFailed,
  };

  return (
    <form ref={form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="siteId" value={siteId} />
      <input type="hidden" name="key" value={state.key} />
      {state.notice === 'wrong-site' && (
        <Alert tone="danger" title={text.scanWrongSite}>
          {state.intendedSite !== undefined && (
            <p className="font-semibold">
              {state.intendedSite.name} · {state.intendedSite.addressLine},{' '}
              {state.intendedSite.city}
            </p>
          )}
          <p>{text.scanWrongSiteNote}</p>
        </Alert>
      )}
      {state.notice !== undefined && state.notice !== 'wrong-site' && (
        <Alert tone="danger">{scanMessage[state.notice] ?? text.noticeFailed}</Alert>
      )}
      <Field id="scan-code" label={text.scanLabel} help={text.scanHint}>
        <Input
          {...fieldProps('scan-code', { help: text.scanHint })}
          ref={field}
          name="code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          // The counter's scanner types into this field and presses Enter.
          autoFocus
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {text.scanSubmit}
        </Button>
        {camera === 'on' ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setCamera('off');
            }}
          >
            {text.cameraStop}
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setCamera('on');
            }}
          >
            {text.cameraStart}
          </Button>
        )}
      </div>
      {camera === 'on' && (
        <div className="flex flex-col gap-1">
          <video ref={video} className="w-full max-w-sm rounded-md bg-black" muted playsInline />
          <p className="text-sm text-text-muted">{text.cameraNote}</p>
        </div>
      )}
      {camera === 'unsupported' && <Alert tone="info">{text.cameraUnsupported}</Alert>}
      {camera === 'denied' && <Alert tone="warning">{text.cameraDenied}</Alert>}
    </form>
  );
}

// ---- The Maker's checks, photos and submit (D1 L3.5, L3.6, M3) ----------------------------------

function Check({ name, label, value }: { name: string; label: string; value: boolean }) {
  return (
    <label className="flex min-h-11 items-center gap-3">
      <input type="checkbox" name={name} defaultChecked={value} className="h-5 w-5" />
      <span>{label}</span>
    </label>
  );
}

export function ReceiptForm({
  text,
  bookingId,
  initialKey,
  conditions,
  packageCount,
  reloadHref,
}: {
  text: ReceiptText;
  bookingId: string;
  initialKey: string;
  conditions: { code: string; name: string }[];
  packageCount: number;
  reloadHref: string;
}) {
  const [state, action, pending] = useActionState<ReceiptFormState, FormData>(submitReceiptAction, {
    key: initialKey,
  });
  const [photos, setPhotos] = useState<string[]>([]);
  const [upload, setUpload] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [discrepancy, setDiscrepancy] = useState(false);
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
      bookingId,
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

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="key" value={state.key} />
      {photos.map((id) => (
        <input key={id} type="hidden" name="photoFileId" value={id} />
      ))}
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />
      <h2 className="text-lg font-semibold">{text.checksTitle}</h2>
      <div className="flex flex-col">
        {(
          [
            ['itemMatches', text.itemMatches],
            ['batchMatches', text.batchMatches],
            ['quantitySufficient', text.quantitySufficient],
            ['sealIntact', text.sealIntact],
          ] as const
        ).map(([name, label]) => (
          // After a refused submit the box shows what was sent, never a fresh tick.
          <Check
            key={`${name}-${state.key}`}
            name={name}
            label={label}
            value={values[name] !== 'false'}
          />
        ))}
      </div>
      <Field id="receipt-condition" label={text.condition}>
        <Select
          {...fieldProps('receipt-condition')}
          name="condition"
          defaultValue={
            values.condition ??
            (conditions.some((node) => node.code === 'INTACT') ? 'INTACT' : conditions[0]?.code)
          }
        >
          {conditions.map((node) => (
            <option key={node.code} value={node.code}>
              {node.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="receipt-count" label={text.actualCount}>
        <Input
          {...fieldProps('receipt-count')}
          name="actualPackageCount"
          type="number"
          min={0}
          max={50}
          defaultValue={values.actualPackageCount ?? String(packageCount)}
        />
      </Field>
      <Field id="receipt-batch" label={text.observedBatch}>
        <Input
          {...fieldProps('receipt-batch')}
          name="observedBatchNo"
          maxLength={100}
          defaultValue={values.observedBatchNo ?? ''}
        />
      </Field>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          name="discrepancyFlag"
          className="h-5 w-5"
          checked={discrepancy}
          onChange={(event) => {
            setDiscrepancy(event.target.checked);
          }}
        />
        <span>{text.discrepancy}</span>
      </label>
      {discrepancy && (
        <Field id="receipt-notes" label={text.discrepancyNotes}>
          <Textarea
            {...fieldProps('receipt-notes')}
            name="discrepancyNotes"
            maxLength={4000}
            rows={3}
            required
            defaultValue={values.discrepancyNotes ?? ''}
          />
        </Field>
      )}
      <section className="flex flex-col gap-2" aria-labelledby="receipt-photos">
        <h3 id="receipt-photos" className="font-semibold">
          {text.photosTitle}
        </h3>
        <p className="text-sm text-text-muted">{text.photosHint}</p>
        <ul className="text-sm" aria-live="polite">
          {photos.map((id, index) => (
            <li key={id}>{text.photoSent.replace('{n}', String(index + 1))}</li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/heic"
            capture="environment"
            aria-label={text.photoAdd}
            onChange={() => {
              void addPhoto();
            }}
            disabled={upload.busy}
          />
        </div>
        <p role="status" className="text-sm">
          {upload.busy ? text.photoSending : ''}
        </p>
        {upload.error !== undefined && <Alert tone="danger">{upload.error}</Alert>}
      </section>
      <p className="text-sm text-text-muted">{text.checkerNote}</p>
      <div>
        <Button type="submit" disabled={pending || upload.busy}>
          {text.submit}
        </Button>
      </div>
    </form>
  );
}

// ---- The Checker's decision (D2, M3) -------------------------------------------------------------

export function ReceiptDecisionForm({
  text,
  bookingId,
  recordId,
  etag,
  initialKey,
  decision,
  holdReasons,
  cancelHref,
}: {
  text: ReceiptText;
  bookingId: string;
  recordId: string;
  etag: string;
  initialKey: string;
  decision: 'approve' | 'hold' | 'reject';
  holdReasons: { code: string; name: string }[];
  cancelHref: string;
}) {
  const [state, action, pending] = useActionState<DecisionFormState, FormData>(
    decideReceiptAction,
    { key: initialKey },
  );
  const values = state.values ?? {};
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="recordId" value={recordId} />
      <input type="hidden" name="etag" value={etag} />
      <input type="hidden" name="key" value={state.key} />
      <input type="hidden" name="decision" value={decision} />
      <Notice notice={state.notice} text={text} reloadHref={cancelHref} />
      {decision === 'hold' && <h3 className="font-semibold">{text.holdTitle}</h3>}
      {decision === 'reject' && <h3 className="font-semibold">{text.rejectTitle}</h3>}
      {decision !== 'reject' && (
        <Field id="decision-sample" label={text.labSampleId}>
          <Input
            {...fieldProps('decision-sample', { required: true })}
            name="labSampleId"
            maxLength={60}
            required
            defaultValue={values.labSampleId ?? ''}
          />
        </Field>
      )}
      {decision === 'approve' && (
        <Field id="decision-notes" label={text.approveNotes}>
          <Input
            {...fieldProps('decision-notes')}
            name="notes"
            maxLength={4000}
            defaultValue={values.notes ?? ''}
          />
        </Field>
      )}
      {decision === 'hold' && (
        <>
          <Field id="decision-reason" label={text.holdReason}>
            <Select
              {...fieldProps('decision-reason', { required: true })}
              name="reason"
              required
              defaultValue={values.reason ?? holdReasons[0]?.code ?? ''}
            >
              {holdReasons.map((node) => (
                <option key={node.code} value={node.code}>
                  {node.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="decision-details" label={text.holdDetails}>
            <Textarea
              {...fieldProps('decision-details')}
              name="details"
              maxLength={4000}
              rows={3}
              defaultValue={values.details ?? ''}
            />
          </Field>
          <p className="text-sm text-text-muted">{text.holdEffect}</p>
        </>
      )}
      {decision === 'reject' && (
        <>
          <Field id="decision-reject" label={text.rejectReason}>
            <Textarea
              {...fieldProps('decision-reject', { required: true })}
              name="reason"
              maxLength={4000}
              rows={3}
              required
              defaultValue={values.reason ?? ''}
            />
          </Field>
          <p className="text-sm text-text-muted">{text.rejectEffect}</p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={pending}
          variant={decision === 'reject' ? 'destructive' : 'primary'}
        >
          {decision === 'approve'
            ? text.approve
            : decision === 'hold'
              ? text.holdSubmit
              : text.rejectSubmit}
        </Button>
        {decision !== 'approve' && (
          <Button asChild variant="secondary">
            <Link href={cancelHref}>{text.cancel}</Link>
          </Button>
        )}
      </div>
    </form>
  );
}

// ---- The customer's hold decision (C7-Hold) ------------------------------------------------------

export function HoldDecisionForm({
  text,
  bookingId,
  etag,
  initialKey,
  reloadHref,
}: {
  text: ReceiptText;
  bookingId: string;
  etag: string;
  initialKey: string;
  reloadHref: string;
}) {
  const [state, action, pending] = useActionState<DecisionFormState, FormData>(decideHoldAction, {
    key: initialKey,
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
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="etag" value={etag} />
      <input type="hidden" name="key" value={state.key} />
      <Notice notice={state.notice} text={text} reloadHref={reloadHref} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">{text.holdQuestion}</legend>
        {option('PROCEED', text.proceedTitle, text.proceedText)}
        {option('REPLACE', text.replaceTitle, text.replaceText)}
        {option('CANCEL', text.cancelTitle, text.cancelText, true)}
      </fieldset>
      <Field id="hold-notes" label={text.holdNotes}>
        <Textarea
          {...fieldProps('hold-notes')}
          name="notes"
          maxLength={2000}
          rows={2}
          defaultValue={state.values?.notes ?? ''}
        />
      </Field>
      <div>
        <Button type="submit" disabled={pending}>
          {text.holdConfirm}
        </Button>
      </div>
    </form>
  );
}
