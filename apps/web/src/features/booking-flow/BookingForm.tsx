'use client';

import {
  Alert,
  Button,
  Card,
  Field,
  fieldProps,
  formatMoney,
  Input,
  Select,
  Textarea,
} from '@labconnect/ui';
import Link from 'next/link';
import { useActionState } from 'react';
import type messages from '../../../messages/en.json';
import { bookAction, type BookState } from './book-actions';
import { type BookingDraft, type DraftField, HAZARDS, RETENTIONS } from './book-model';

type BookText = typeof messages.book;

export interface BookableTest {
  scopeLineId: string;
  label: string;
}

export interface OfferedSlot {
  id: string;
  date: string;
  label: string;
}

const NOTICE: Record<NonNullable<BookState['notice']>, keyof BookText> = {
  'signed-out': 'noticeSignedOut',
  forbidden: 'noticeForbidden',
  'site-not-bookable': 'noticeSite',
  'line-not-bookable': 'noticeLine',
  'slot-unavailable': 'noticeSlot',
  'open-limit': 'noticeLimit',
  invalid: 'noticeInvalid',
  'rate-limited': 'noticeRateLimited',
  failed: 'noticeFailed',
};

const FIELD_ERROR: Record<DraftField, keyof BookText> = {
  scopeLineIds: 'testsRequired',
  itemName: 'itemRequired',
  batchNo: 'batchRequired',
  quantityText: 'quantityRequired',
  sampleCount: 'samplesInvalid',
  decisionRule: 'decisionRuleRequired',
  slotId: 'slotRequired',
};

/** Every draft field as hidden inputs, so the review step submits exactly what was reviewed. */
function DraftFields({ draft }: { draft: BookingDraft }) {
  const { scopeLineIds, conformityRequired, ...rest } = draft;
  return (
    <>
      {Object.entries(rest).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {scopeLineIds.map((id) => (
        <input key={id} type="hidden" name="scopeLineId" value={id} />
      ))}
      {conformityRequired && <input type="hidden" name="conformityRequired" value="on" />}
    </>
  );
}

/**
 * The booking steps (boards K1 and C3) on one page: tests, item, samples, billing site and the
 * drop-off slot, then a review with the estimate and the duplicate warning before submitting. A
 * plain form, so it works without JavaScript; every refusal keeps what was typed.
 */
export function BookingForm({
  text,
  labSiteId,
  tests,
  slots,
  sites,
  initialKey,
}: {
  text: BookText;
  labSiteId: string;
  tests: BookableTest[];
  slots: OfferedSlot[];
  sites: { id: string; name: string }[];
  initialKey: string;
}) {
  const [state, action, pending] = useActionState<BookState, FormData>(bookAction, {
    phase: 'edit',
    key: initialKey,
  });
  const draft = state.draft;
  const errorOf = (field: DraftField) =>
    state.errors?.includes(field) === true ? text[FIELD_ERROR[field]] : undefined;
  const notice =
    state.notice === undefined ? null : (
      <Alert
        tone={state.notice === 'failed' || state.notice === 'forbidden' ? 'danger' : 'warning'}
      >
        <p>{text[NOTICE[state.notice]]}</p>
        {state.notice === 'signed-out' && <Link href="/sign-in">{text.signInAgain}</Link>}
      </Alert>
    );
  const slotOptions = slots.map((slot) => (
    <input key={slot.id} type="hidden" name="slotOption" value={`${slot.id}|${slot.date}`} />
  ));

  if (state.phase === 'review' && draft !== undefined && state.estimate !== undefined) {
    const estimate = state.estimate;
    const slot = slots.find((candidate) => candidate.id === draft.slotId);
    const duplicates = state.duplicates;
    return (
      <form action={action} className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">{text.reviewTitle}</h2>
        {notice}
        {duplicates?.duplicateFound === true && (
          <Alert tone="warning" title={text.duplicateTitle}>
            <p>{text.duplicateText.replace('{days}', String(duplicates.windowDays))}</p>
            {duplicates.matches.length === 0 ? (
              <p>{text.duplicateHidden}</p>
            ) : (
              <ul>
                {duplicates.matches.map((match) => (
                  <li key={match.id}>
                    <Link href={`/bookings/${match.id}`}>{match.bookingNo}</Link> ·{' '}
                    {match.labSiteName}
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        <Card className="flex flex-col gap-2 p-4">
          <h3 className="font-semibold">{text.stepItem}</h3>
          <p>
            {draft.itemName}
            {draft.batchNo === '' ? '' : ` · ${text.batchNo} ${draft.batchNo}`}
          </p>
          <h3 className="font-semibold">{text.stepSlot}</h3>
          <p>{slot?.label ?? '—'}</p>
          <p>
            {text.samples}: {draft.sampleCount}
          </p>
        </Card>
        <Card className="flex flex-col gap-2 p-4">
          <h3 className="font-semibold">{text.priceEstimate}</h3>
          <table className="w-full text-sm">
            <tbody>
              {estimate.lines.map((line) => (
                <tr key={line.scopeLineId} className="border-b border-border">
                  <th scope="row" className="py-1 text-left font-normal">
                    {line.snapshot.parameter.name}
                  </th>
                  <td className="py-1 text-right">{formatMoney(line.unitPrice)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row" className="py-1 text-left font-normal">
                  {text.subtotal}
                </th>
                <td className="py-1 text-right">{formatMoney(estimate.subtotal)}</td>
              </tr>
              <tr>
                <th scope="row" className="py-1 text-left font-normal">
                  {text.gst}
                </th>
                <td className="py-1 text-right">{formatMoney(estimate.gst)}</td>
              </tr>
              <tr>
                <th scope="row" className="py-1 text-left">
                  {text.total}
                </th>
                <td className="py-1 text-right font-semibold">{formatMoney(estimate.total)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-sm text-text-muted">{text.estimateNote}</p>
        </Card>
        <Card className="flex flex-col gap-2 p-4">
          <h3 className="font-semibold">{text.nextTitle}</h3>
          <p>{text.next}</p>
        </Card>
        <DraftFields draft={draft} />
        {slotOptions}
        <input type="hidden" name="key" value={state.key} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="intent" value="edit" variant="secondary" disabled={pending}>
            {text.back}
          </Button>
          <Button type="submit" name="intent" value="submit" loading={pending}>
            {pending ? text.submitting : text.submit}
          </Button>
        </div>
      </form>
    );
  }

  const testsError = errorOf('scopeLineIds');
  const slotError = errorOf('slotId');
  const chosen = new Set(draft?.scopeLineIds ?? []);
  return (
    <form action={action} className="flex flex-col gap-4">
      {notice}
      <input type="hidden" name="labSiteId" value={labSiteId} />
      {slotOptions}
      <Card className="flex flex-col gap-3 p-4">
        <fieldset
          aria-describedby={testsError === undefined ? undefined : 'tests-error'}
          className="flex flex-col gap-2"
        >
          <legend className="text-lg font-semibold">{text.stepTests}</legend>
          <p className="text-sm text-text-muted">{text.testsHelp}</p>
          {testsError !== undefined && (
            <p id="tests-error" className="text-sm text-danger">
              {testsError}
            </p>
          )}
          {tests.map((test) => (
            <label key={test.scopeLineId} className="flex items-start gap-2 max-md:min-h-11">
              <input
                type="checkbox"
                name="scopeLineId"
                value={test.scopeLineId}
                defaultChecked={chosen.has(test.scopeLineId)}
                className="mt-1"
              />
              <span>{test.label}</span>
            </label>
          ))}
        </fieldset>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-lg font-semibold">{text.stepItem}</h2>
        <TextField
          id="itemName"
          label={text.itemName}
          required
          max={200}
          value={draft?.itemName}
          error={errorOf('itemName')}
        />
        <TextField id="grade" label={text.grade} max={100} value={draft?.grade} />
        <TextField
          id="batchNo"
          label={text.batchNo}
          help={text.batchHelp}
          required
          max={100}
          value={draft?.batchNo}
          error={errorOf('batchNo')}
        />
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-lg font-semibold">{text.stepSample}</h2>
        <TextField
          id="sampleCount"
          label={text.samples}
          help={text.samplesHelp}
          type="number"
          required
          value={draft?.sampleCount ?? '1'}
          error={errorOf('sampleCount')}
        />
        <TextField
          id="quantityText"
          label={text.quantity}
          help={text.quantityHelp}
          required
          max={100}
          value={draft?.quantityText}
          error={errorOf('quantityText')}
        />
        <TextField id="container" label={text.container} max={200} value={draft?.container} />
        <Field id="hazardClass" label={text.hazard}>
          <Select
            {...fieldProps('hazardClass')}
            name="hazardClass"
            defaultValue={draft?.hazardClass ?? 'NONE'}
          >
            {HAZARDS.map((code) => (
              <option key={code} value={code}>
                {text[`hazard_${code}`]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="retentionPreference" label={text.retention}>
          <Select
            {...fieldProps('retentionPreference')}
            name="retentionPreference"
            defaultValue={draft?.retentionPreference ?? 'DISPOSE'}
          >
            {RETENTIONS.map((code) => (
              <option key={code} value={code}>
                {text[`retention_${code}`]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="specialInstructions" label={text.specialInstructions}>
          <Textarea
            {...fieldProps('specialInstructions')}
            name="specialInstructions"
            maxLength={2000}
            defaultValue={draft?.specialInstructions ?? ''}
          />
        </Field>
        <label className="flex items-center gap-2 max-md:min-h-11">
          <input
            type="checkbox"
            name="conformityRequired"
            defaultChecked={draft?.conformityRequired === true}
          />
          <span>{text.conformity}</span>
        </label>
        <TextField
          id="decisionRule"
          label={text.decisionRule}
          max={2000}
          value={draft?.decisionRule}
          error={errorOf('decisionRule')}
        />
      </Card>
      {sites.length > 0 && (
        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-lg font-semibold">{text.stepReport}</h2>
          <Field id="customerSiteId" label={text.customerSite}>
            <Select
              {...fieldProps('customerSiteId')}
              name="customerSiteId"
              defaultValue={draft?.customerSiteId ?? ''}
            >
              <option value="">{text.customerSiteNone}</option>
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </Select>
          </Field>
        </Card>
      )}
      <Card className="flex flex-col gap-3 p-4">
        <fieldset
          aria-describedby={slotError === undefined ? 'slot-help' : 'slot-help slot-error'}
          className="flex flex-col gap-2"
        >
          <legend className="text-lg font-semibold">{text.stepSlot}</legend>
          <p id="slot-help" className="text-sm text-text-muted">
            {text.slotHelp}
          </p>
          {slotError !== undefined && (
            <p id="slot-error" className="text-sm text-danger">
              {slotError}
            </p>
          )}
          {slots.length === 0 && <Alert tone="warning">{text.noSlots}</Alert>}
          {slots.map((slot) => (
            <label key={slot.id} className="flex items-center gap-2 max-md:min-h-11">
              <input
                type="radio"
                name="slotId"
                value={slot.id}
                defaultChecked={draft?.slotId === slot.id}
              />
              <span>{slot.label}</span>
            </label>
          ))}
        </fieldset>
      </Card>
      <input type="hidden" name="key" value={state.key} />
      <Button type="submit" name="intent" value="review" loading={pending} className="self-start">
        {pending ? text.reviewing : text.review}
      </Button>
    </form>
  );
}

function TextField({
  id,
  label,
  help,
  required,
  max,
  type = 'text',
  value,
  error,
}: {
  id: string;
  label: string;
  help?: string;
  required?: boolean;
  max?: number;
  type?: 'text' | 'number';
  value?: string | undefined;
  error?: string | undefined;
}) {
  const extra = {
    ...(help === undefined ? {} : { help }),
    ...(error === undefined ? {} : { error }),
    ...(required === true ? { required: true } : {}),
  };
  return (
    <Field id={id} label={label} {...extra}>
      <Input
        {...fieldProps(id, extra)}
        name={id}
        type={type}
        {...(max === undefined ? {} : { maxLength: max })}
        {...(type === 'number' ? { min: 1, max: 50, inputMode: 'numeric' as const } : {})}
        defaultValue={value ?? ''}
      />
    </Field>
  );
}
