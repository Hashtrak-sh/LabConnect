import type { DispatchInput, IntakeInput, RecordedOutcome } from '@labconnect/core';
import { DomainError, type ProblemIssue } from '../../common/domain-error.js';

// Bodies of the custody routes (`paths/custody.yaml`, `components/schemas/custody.yaml`), checked
// by hand against the contract.
// Taxonomy codes are only shaped here; the custody rules check them against the master data.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE_CODE = /^[A-Z0-9_]{1,100}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fail(issues: ProblemIssue[]): never {
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields are missing or not valid.',
    errors: issues,
  });
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    fail([{ path: '', code: 'INVALID_TYPE', message: 'Send a JSON object.' }]);
  }
  return body as Record<string, unknown>;
}

function noOtherFields(object: Record<string, unknown>, allowed: readonly string[], prefix = '') {
  return Object.keys(object)
    .filter((field) => !allowed.includes(field))
    .map((field) => ({
      path: `${prefix}${field}`,
      code: 'UNKNOWN_FIELD',
      message: 'This field is not allowed.',
    }));
}

const bad = (path: string, message: string): ProblemIssue => ({
  path,
  code: 'INVALID_VALUE',
  message,
});

function timestamp(value: unknown, path: string, issues: ProblemIssue[]): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    issues.push(bad(path, 'An ISO 8601 date and time.'));
    return undefined;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    issues.push(bad(path, 'An ISO 8601 date and time.'));
    return undefined;
  }
  return date;
}

function uuid(value: unknown, path: string, issues: ProblemIssue[]): string | undefined {
  if (typeof value !== 'string' || !UUID.test(value)) {
    issues.push(bad(path, 'Give a UUID.'));
    return undefined;
  }
  return value.toLowerCase();
}

function bool(value: unknown, path: string, issues: ProblemIssue[]): boolean {
  if (typeof value !== 'boolean') issues.push(bad(path, 'true or false.'));
  return value === true;
}

function code(value: unknown, path: string, issues: ProblemIssue[]): string | undefined {
  if (typeof value !== 'string' || !NODE_CODE.test(value)) {
    issues.push(bad(path, 'A code of the taxonomy.'));
    return undefined;
  }
  return value;
}

function optionalText(
  value: unknown,
  path: string,
  max: number,
  issues: ProblemIssue[],
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max) {
    issues.push(bad(path, `At most ${String(max)} characters.`));
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function requiredText(value: unknown, path: string, max: number, issues: ProblemIssue[]) {
  const text = optionalText(value, path, max, issues);
  if (text === undefined && !issues.some((issue) => issue.path === path)) {
    issues.push({ path, code: 'REQUIRED', message: 'This field is required.' });
  }
  return text;
}

/** A path id: a UUID, or 404 like an unknown id. */
export function requireId(id: string, what: string): string {
  if (!UUID.test(id)) throw new DomainError('NOT_FOUND', { detail: `No such ${what}.` });
  return id.toLowerCase();
}

/** `IntakePhotoUploadUrlRequest`, `DispatchPhotoUploadUrlRequest`: `{ fileName?, contentType, sizeBytes }`; the file service checks the rule. */
export function parsePhotoUploadRequest(body: unknown): {
  fileName?: string;
  contentType: string;
  sizeBytes: number;
} {
  const object = asObject(body);
  const issues = noOtherFields(object, ['fileName', 'contentType', 'sizeBytes']);
  const { fileName, contentType, sizeBytes } = object;
  if (
    fileName !== undefined &&
    (typeof fileName !== 'string' || fileName.length < 1 || fileName.length > 255)
  ) {
    issues.push(bad('fileName', 'Give the file name, 1 to 255 characters, or leave it out.'));
  }
  if (typeof contentType !== 'string' || contentType === '') {
    issues.push(bad('contentType', 'Give the content type.'));
  }
  if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    issues.push(bad('sizeBytes', 'Give the size in bytes, a whole number of at least 1.'));
  }
  if (issues.length > 0) fail(issues);
  return {
    ...(typeof fileName === 'string' && { fileName }),
    contentType: contentType as string,
    sizeBytes: sizeBytes as number,
  };
}

/** A text that may be absent, `null` or blank: all mean none. */
function nullableText(
  value: unknown,
  path: string,
  max: number,
  issues: ProblemIssue[],
): string | null {
  return value === null ? null : (optionalText(value, path, max, issues) ?? null);
}

function count(value: unknown, path: string, min: number, issues: ProblemIssue[]): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 50) {
    return value;
  }
  issues.push(bad(path, `A whole number from ${String(min)} to 50.`));
  return 0;
}

/** A real calendar date: 2026-02-31 does not round-trip. */
function realDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** `DispatchCreate`: a courier dispatch names the courier and its AWB number. */
export function parseDispatch(body: unknown): DispatchInput {
  const object = asObject(body);
  const issues = noOtherFields(object, [
    'mode',
    'courierName',
    'awbNo',
    'dispatchedAt',
    'expectedArrival',
    'confirmedSampleCount',
    'confirmedBatchNo',
    'photoFileId',
  ]);
  const { mode, expectedArrival } = object;
  if (mode !== 'IN_PERSON' && mode !== 'COURIER') {
    issues.push(bad('mode', 'IN_PERSON or COURIER.'));
  }
  const courierName = nullableText(object.courierName, 'courierName', 120, issues);
  const awbNo = nullableText(object.awbNo, 'awbNo', 60, issues);
  if (mode === 'COURIER') {
    const required = { courierName, awbNo };
    for (const [path, value] of Object.entries(required)) {
      if (value === null && !issues.some((issue) => issue.path === path)) {
        issues.push({ path, code: 'REQUIRED', message: 'Required for a courier.' });
      }
    }
  }
  const dispatchedAt = timestamp(object.dispatchedAt, 'dispatchedAt', issues);
  if (
    typeof expectedArrival !== 'string' ||
    !DATE.test(expectedArrival) ||
    !realDate(expectedArrival)
  ) {
    issues.push(bad('expectedArrival', 'A date, YYYY-MM-DD.'));
  }
  const confirmedSampleCount = count(
    object.confirmedSampleCount,
    'confirmedSampleCount',
    1,
    issues,
  );
  const confirmedBatchNo = requiredText(object.confirmedBatchNo, 'confirmedBatchNo', 100, issues);
  const photoFileId =
    object.photoFileId === undefined || object.photoFileId === null
      ? null
      : (uuid(object.photoFileId, 'photoFileId', issues) ?? null);
  if (issues.length > 0 || dispatchedAt === undefined || confirmedBatchNo === undefined) {
    fail(issues);
  }
  return {
    mode: mode as DispatchInput['mode'],
    courierName: mode === 'COURIER' ? courierName : null,
    awbNo: mode === 'COURIER' ? awbNo : null,
    dispatchedAt,
    expectedArrival: expectedArrival as string,
    confirmedSampleCount,
    confirmedBatchNo,
    photoFileId,
  };
}

const LAB_SAMPLE_ID = /^\S(.{0,58}\S)?$/;

function photoIds(value: unknown, issues: ProblemIssue[]): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) {
    issues.push(bad('photoFileIds', '1 to 10 file ids.'));
    return [];
  }
  const ids: string[] = [];
  value.forEach((raw: unknown, index) => {
    const path = `photoFileIds[${String(index)}]`;
    const id = uuid(raw, path, issues);
    if (id === undefined) return;
    if (ids.includes(id)) issues.push(bad(path, 'Listed twice.'));
    else ids.push(id);
  });
  return ids;
}

function labSampleIds(
  value: unknown,
  issues: ProblemIssue[],
): { sampleId: string; labSampleId: string }[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) {
    issues.push(bad('labSampleIds', 'At most 50 entries.'));
    return [];
  }
  return value.flatMap((raw: unknown, index) => {
    const path = `labSampleIds[${String(index)}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      issues.push(bad(path, 'A sample and its lab id.'));
      return [];
    }
    const item = raw as Record<string, unknown>;
    issues.push(...noOtherFields(item, ['sampleId', 'labSampleId'], `${path}.`));
    const sampleId = uuid(item.sampleId, `${path}.sampleId`, issues);
    const { labSampleId } = item;
    if (typeof labSampleId !== 'string' || !LAB_SAMPLE_ID.test(labSampleId)) {
      issues.push(bad(`${path}.labSampleId`, "The lab's sample id, 1 to 60 characters."));
      return [];
    }
    return sampleId === undefined ? [] : [{ sampleId, labSampleId }];
  });
}

const CHECKS = [
  'sealIntact',
  'quantitySufficient',
  'containerCorrect',
  'labelLegible',
  'conditionOk',
] as const;

/** `IntakeCreate`. The three-way match and the required reason are the intake rules' to check. */
export function parseIntake(body: unknown): { outcome: RecordedOutcome; intake: IntakeInput } {
  const object = asObject(body);
  const issues = noOtherFields(object, [
    'outcome',
    'receivedAt',
    'slipRefSeen',
    'observedBatchNo',
    'actualSampleCount',
    ...CHECKS,
    'temperatureReading',
    'reason',
    'deviationNotes',
    'photoFileIds',
    'labSampleIds',
    'clientRequestId',
  ]);
  const { outcome } = object;
  if (outcome !== 'ACCEPTED' && outcome !== 'AWAITING_CONSENT' && outcome !== 'REJECTED') {
    issues.push(bad('outcome', 'ACCEPTED, AWAITING_CONSENT or REJECTED.'));
  }
  const receivedAt = timestamp(object.receivedAt, 'receivedAt', issues);
  const checks = Object.fromEntries(
    CHECKS.map((field) => [field, bool(object[field], field, issues)]),
  ) as Record<(typeof CHECKS)[number], boolean>;
  const reason =
    object.reason === undefined || object.reason === null
      ? null
      : (code(object.reason, 'reason', issues) ?? null);
  const intake = {
    slipRefSeen: nullableText(object.slipRefSeen, 'slipRefSeen', 40, issues),
    observedBatchNo: nullableText(object.observedBatchNo, 'observedBatchNo', 100, issues),
    actualSampleCount: count(object.actualSampleCount, 'actualSampleCount', 0, issues),
    ...checks,
    temperatureReading: nullableText(object.temperatureReading, 'temperatureReading', 40, issues),
    reason,
    deviationNotes: nullableText(object.deviationNotes, 'deviationNotes', 2000, issues),
    photoFileIds: photoIds(object.photoFileIds, issues),
    labSampleIds: labSampleIds(object.labSampleIds, issues),
    clientRequestId: nullableText(object.clientRequestId, 'clientRequestId', 64, issues),
  };
  if (issues.length > 0 || receivedAt === undefined) fail(issues);
  return { outcome: outcome as RecordedOutcome, intake: { receivedAt, ...intake } };
}

export type IntakeConsentBody =
  | { decision: 'PROCEED' | 'REPLACE'; notes?: string }
  | { decision: 'CANCEL'; reasonCode: string; notes?: string };

/** `IntakeConsentRequest`: `reasonCode` with `CANCEL` only, and optional notes. */
export function parseIntakeConsent(body: unknown): IntakeConsentBody {
  const object = asObject(body);
  const issues = noOtherFields(object, ['decision', 'reasonCode', 'notes']);
  const { decision } = object;
  if (decision !== 'PROCEED' && decision !== 'REPLACE' && decision !== 'CANCEL') {
    issues.push(bad('decision', 'PROCEED, REPLACE or CANCEL.'));
  }
  const notes = optionalText(object.notes, 'notes', 2000, issues);
  let reasonCode: string | undefined;
  if (decision === 'CANCEL') {
    reasonCode = requiredText(object.reasonCode, 'reasonCode', 100, issues);
  } else if (object.reasonCode !== undefined) {
    issues.push(bad('reasonCode', 'Only with CANCEL.'));
  }
  if (issues.length > 0) fail(issues);
  const extra = notes === undefined ? {} : { notes };
  return decision === 'CANCEL'
    ? { decision, reasonCode: reasonCode ?? '', ...extra }
    : { decision: decision as 'PROCEED' | 'REPLACE', ...extra };
}
