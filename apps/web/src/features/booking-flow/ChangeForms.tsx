'use client';

import { Alert, Button, Field, fieldProps, Input, Textarea } from '@labconnect/ui';
import Link from 'next/link';
import { useActionState } from 'react';
import type messages from '../../../messages/en.json';
import { type ChangeState, editRequestAction, withdrawAction } from './book-actions';

type BookText = typeof messages.book;

const NOTICE: Record<NonNullable<ChangeState['notice']>, keyof BookText> = {
  'signed-out': 'noticeSignedOut',
  forbidden: 'changeForbidden',
  changed: 'changeChanged',
  state: 'changeState',
  invalid: 'noticeInvalid',
  slot: 'changeSlot',
  failed: 'noticeFailed',
};

function Notice({
  state,
  text,
  reloadHref,
}: {
  state: ChangeState;
  text: BookText;
  reloadHref: string;
}) {
  if (state.notice === undefined) return null;
  return (
    <Alert tone={state.notice === 'failed' || state.notice === 'forbidden' ? 'danger' : 'warning'}>
      <p>{text[NOTICE[state.notice]]}</p>
      {state.notice === 'changed' && <Link href={reloadHref}>{text.reload}</Link>}
      {state.notice === 'signed-out' && <Link href="/sign-in">{text.signInAgain}</Link>}
    </Alert>
  );
}

interface Common {
  text: BookText;
  bookingId: string;
  etag: string;
  initialKey: string;
  cancelHref: string;
}

/** "Edit the request" (K4): item, batch and samples; the rest is kept. */
export function EditRequestForm({
  itemName,
  batchNo,
  samples,
  requestJson,
  ...common
}: Common & { itemName: string; batchNo: string; samples: number; requestJson: string }) {
  const { text } = common;
  const [state, action, pending] = useActionState<ChangeState, FormData>(editRequestAction, {
    key: common.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{text.editTitle}</h2>
      <Alert tone="info">{text.editNote}</Alert>
      <Notice state={state} text={text} reloadHref={common.cancelHref} />
      <input type="hidden" name="bookingId" value={common.bookingId} />
      <input type="hidden" name="etag" value={common.etag} />
      <input type="hidden" name="request" value={requestJson} />
      <Field id="edit-item" label={text.itemName} required>
        <Input
          {...fieldProps('edit-item', { required: true })}
          name="itemName"
          maxLength={200}
          required
          defaultValue={itemName}
        />
      </Field>
      <Field id="edit-batch" label={text.batchNo} required>
        <Input
          {...fieldProps('edit-batch', { required: true })}
          name="batchNo"
          required
          maxLength={100}
          defaultValue={batchNo}
        />
      </Field>
      <Field id="edit-samples" label={text.samples} help={text.samplesHelp} required>
        <Input
          {...fieldProps('edit-samples', { help: text.samplesHelp, required: true })}
          name="sampleCount"
          type="number"
          min={1}
          max={50}
          required
          defaultValue={String(samples)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={pending}>
          {pending ? text.saving : text.save}
        </Button>
        <Button asChild variant="secondary">
          <Link href={common.cancelHref}>{text.cancel}</Link>
        </Button>
      </div>
    </form>
  );
}

/** "Withdraw request" (K4): free before handover; an optional note for the lab. */
export function WithdrawForm(common: Common) {
  const { text } = common;
  const [state, action, pending] = useActionState<ChangeState, FormData>(withdrawAction, {
    key: common.initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{text.withdrawTitle}</h2>
      <p>{text.withdrawNote}</p>
      <Notice state={state} text={text} reloadHref={common.cancelHref} />
      <input type="hidden" name="bookingId" value={common.bookingId} />
      <input type="hidden" name="etag" value={common.etag} />
      <input type="hidden" name="key" value={state.key} />
      <Field id="withdraw-notes" label={text.withdrawNotes}>
        <Textarea {...fieldProps('withdraw-notes')} name="notes" maxLength={2000} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" loading={pending}>
          {pending ? text.withdrawing : text.withdraw}
        </Button>
        <Button asChild variant="secondary">
          <Link href={common.cancelHref}>{text.cancel}</Link>
        </Button>
      </div>
    </form>
  );
}
