import type {
  EditBookingInput,
  RequestDetails,
  SampleInput,
  SubmitBookingInput,
} from '@labconnect/core';
import { DomainError, type ProblemIssue } from '../../common/domain-error.js';

// Bodies of the booking writes and pre-checks (`paths/bookings.yaml`: estimate, duplicate-check,
// createBooking, updateBooking), checked by hand against the contract. No field names an
// organisation.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Body = Record<string, unknown>;

const isRecord = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function fail(issues: ProblemIssue[]): never {
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields are missing or not valid.',
    errors: issues,
  });
}

function object(body: unknown): Body {
  if (!isRecord(body)) fail([{ path: '', code: 'INVALID_TYPE', message: 'Send a JSON object.' }]);
  return body;
}

function unknownFields(body: Body, allowed: readonly string[], issues: ProblemIssue[]): void {
  for (const field of Object.keys(body)) {
    if (!allowed.includes(field)) {
      issues.push({ path: field, code: 'UNKNOWN_FIELD', message: 'This field is not allowed.' });
    }
  }
}

function uuid(
  body: Body,
  field: string,
  issues: ProblemIssue[],
  required = true,
): string | undefined {
  const value = body[field];
  if (value === undefined && !required) return undefined;
  if (typeof value === 'string' && UUID.test(value)) return value.toLowerCase();
  issues.push({
    path: field,
    code: value === undefined ? 'REQUIRED' : 'INVALID_VALUE',
    message: 'Give a UUID.',
  });
  return undefined;
}

function date(
  body: Body,
  field: string,
  issues: ProblemIssue[],
  required = true,
): string | undefined {
  const value = body[field];
  if (value === undefined && !required) return undefined;
  if (
    typeof value === 'string' &&
    DATE.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    // A real calendar date: 2026-02-31 does not round-trip.
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  ) {
    return value;
  }
  issues.push({
    path: field,
    code: value === undefined ? 'REQUIRED' : 'INVALID_VALUE',
    message: 'A date (YYYY-MM-DD).',
  });
  return undefined;
}

function text(body: Body, field: string, max: number, issues: ProblemIssue[]): string | undefined {
  const value = body[field];
  if (typeof value === 'string' && value.trim() !== '' && value.length <= max) return value.trim();
  issues.push({
    path: field,
    code: value === undefined ? 'REQUIRED' : 'INVALID_VALUE',
    message: `1 to ${String(max)} characters.`,
  });
  return undefined;
}

/** `BookingLineRefs`: 1 to 100 `{ scopeLineId }`, each once. */
function lines(body: Body, issues: ProblemIssue[], required = true): string[] | undefined {
  const value = body.lines;
  if (value === undefined && !required) return undefined;
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    issues.push({
      path: 'lines',
      code: value === undefined ? 'REQUIRED' : 'INVALID_VALUE',
      message: 'One to 100 tests.',
    });
    return undefined;
  }
  const ids: string[] = [];
  value.forEach((item: unknown, index) => {
    const path = `lines[${String(index)}]`;
    if (!isRecord(item) || Object.keys(item).some((key) => key !== 'scopeLineId')) {
      issues.push({ path, code: 'INVALID_VALUE', message: 'An object with scopeLineId only.' });
      return;
    }
    const id = item.scopeLineId;
    if (typeof id !== 'string' || !UUID.test(id)) {
      issues.push({ path: `${path}.scopeLineId`, code: 'INVALID_VALUE', message: 'Give a UUID.' });
      return;
    }
    if (ids.includes(id.toLowerCase())) {
      issues.push({
        path: `${path}.scopeLineId`,
        code: 'DUPLICATE',
        message: 'A test may appear once.',
      });
      return;
    }
    ids.push(id.toLowerCase());
  });
  return ids;
}

const HAZARDS = new Set<string>(['NONE', 'FLAMMABLE', 'CORROSIVE', 'TOXIC', 'OTHER']);
const RETENTIONS = new Set<string>(['RETURN', 'RETAIN', 'DISPOSE']);
const SAMPLE_FIELDS = [
  'itemName',
  'materialGrade',
  'batchNo',
  'quantityText',
  'container',
  'hazardClass',
  'retentionPreference',
];
const REQUEST_FIELDS = ['samples', 'conformityRequired', 'decisionRule', 'specialInstructions'];

/** An optional text that may be `null` or blank: both mean none. */
function optionalText(
  body: Body,
  field: string,
  max: number,
  issues: ProblemIssue[],
): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    issues.push({
      path: field,
      code: 'INVALID_VALUE',
      message: `At most ${String(max)} characters.`,
    });
    return null;
  }
  return value.trim() === '' ? null : value.trim();
}

/** `BookingSampleInput`. */
function sample(value: unknown, issues: ProblemIssue[]): SampleInput | undefined {
  if (!isRecord(value)) {
    issues.push({ path: '', code: 'INVALID_TYPE', message: 'A sample.' });
    return undefined;
  }
  unknownFields(value, SAMPLE_FIELDS, issues);
  const itemName = text(value, 'itemName', 200, issues);
  const batchNo = text(value, 'batchNo', 100, issues);
  const quantityText = text(value, 'quantityText', 100, issues);
  const materialGrade = optionalText(value, 'materialGrade', 100, issues);
  const container = optionalText(value, 'container', 200, issues);
  const { hazardClass, retentionPreference = 'DISPOSE' } = value;
  if (typeof hazardClass !== 'string' || !HAZARDS.has(hazardClass)) {
    issues.push({ path: 'hazardClass', code: 'INVALID_VALUE', message: 'A hazard class.' });
  }
  if (typeof retentionPreference !== 'string' || !RETENTIONS.has(retentionPreference)) {
    issues.push({
      path: 'retentionPreference',
      code: 'INVALID_VALUE',
      message: 'RETURN, RETAIN or DISPOSE.',
    });
  }
  if (itemName === undefined || batchNo === undefined || quantityText === undefined)
    return undefined;
  return {
    itemName,
    materialGrade,
    batchNo,
    quantityText,
    container,
    hazardClass: hazardClass as SampleInput['hazardClass'],
    retentionPreference: retentionPreference as SampleInput['retentionPreference'],
  };
}

/** `samples`: one to 50 (`BookingCreate`, `BookingUpdate`). */
function samplesOf(body: Body, issues: ProblemIssue[]): SampleInput[] {
  const samples: SampleInput[] = [];
  if (!Array.isArray(body.samples) || body.samples.length < 1 || body.samples.length > 50) {
    issues.push({
      path: 'samples',
      code: body.samples === undefined ? 'REQUIRED' : 'INVALID_VALUE',
      message: 'One to 50 samples.',
    });
  } else {
    body.samples.forEach((value: unknown, index) => {
      const own: ProblemIssue[] = [];
      const parsed = sample(value, own);
      const at = `samples[${String(index)}]`;
      issues.push(
        ...own.map((issue) => ({
          ...issue,
          path: issue.path === '' ? at : `${at}.${issue.path}`,
        })),
      );
      if (parsed !== undefined) samples.push(parsed);
    });
  }
  return samples;
}

/** The samples with the statement of conformity and the instructions (`BookingCreate`). */
function requestDetails(body: Body, issues: ProblemIssue[]): RequestDetails | undefined {
  const samples = samplesOf(body, issues);
  const { conformityRequired } = body;
  if (typeof conformityRequired !== 'boolean') {
    issues.push({ path: 'conformityRequired', code: 'REQUIRED', message: 'true or false.' });
  }
  const decisionRule = optionalText(body, 'decisionRule', 2000, issues);
  const specialInstructions = optionalText(body, 'specialInstructions', 2000, issues);
  if (typeof conformityRequired !== 'boolean') return undefined;
  return { samples, conformityRequired, decisionRule, specialInstructions };
}

export function parseEstimate(raw: unknown): {
  labSiteId: string;
  scopeLineIds: string[];
  slotId?: string;
} {
  const body = object(raw);
  const issues: ProblemIssue[] = [];
  unknownFields(body, ['labSiteId', 'lines', 'slotId'], issues);
  const labSiteId = uuid(body, 'labSiteId', issues);
  const scopeLineIds = lines(body, issues);
  const slotId = uuid(body, 'slotId', issues, false);
  if (issues.length > 0 || labSiteId === undefined || scopeLineIds === undefined) fail(issues);
  return { labSiteId, scopeLineIds, ...(slotId === undefined ? {} : { slotId }) };
}

export function parseDuplicateCheck(raw: unknown): {
  itemName: string;
  batchNo: string;
  scopeLineIds: string[];
} {
  const body = object(raw);
  const issues: ProblemIssue[] = [];
  unknownFields(body, ['itemName', 'batchNo', 'lines'], issues);
  const itemName = text(body, 'itemName', 200, issues);
  const batchNo = text(body, 'batchNo', 100, issues);
  const scopeLineIds = lines(body, issues);
  if (
    issues.length > 0 ||
    itemName === undefined ||
    batchNo === undefined ||
    scopeLineIds === undefined
  )
    fail(issues);
  return { itemName, batchNo, scopeLineIds };
}

/**
 * `BookingCreate`. `onBehalfOf` (Ops booking for a customer) is not built yet: 403, as the
 * contract answers it from any membership but Platform Ops (decided 2026-11-29).
 */
export function parseBookingCreate(raw: unknown): SubmitBookingInput {
  const body = object(raw);
  if (body.onBehalfOf !== undefined) {
    throw new DomainError('FORBIDDEN', {
      detail: 'Booking on behalf of a customer is not available yet.',
    });
  }
  const issues: ProblemIssue[] = [];
  unknownFields(
    body,
    ['labSiteId', 'customerSiteId', 'slotId', 'preferredDropDate', 'lines', ...REQUEST_FIELDS],
    issues,
  );
  const labSiteId = uuid(body, 'labSiteId', issues);
  const customerSiteId = uuid(body, 'customerSiteId', issues, false);
  const slotId = uuid(body, 'slotId', issues);
  const preferredDropDate = date(body, 'preferredDropDate', issues);
  const scopeLineIds = lines(body, issues);
  const request = requestDetails(body, issues);
  if (
    issues.length > 0 ||
    labSiteId === undefined ||
    slotId === undefined ||
    preferredDropDate === undefined ||
    scopeLineIds === undefined ||
    request === undefined
  ) {
    fail(issues);
  }
  return {
    labSiteId,
    ...(customerSiteId === undefined ? {} : { customerSiteId }),
    slotId,
    preferredDropDate,
    scopeLineIds,
    request,
  };
}

/** `BookingUpdate`: at least one field; `customerSiteId` may be `null` (no billing site). */
export function parseBookingUpdate(raw: unknown): EditBookingInput {
  const body = object(raw);
  const issues: ProblemIssue[] = [];
  const allowed = ['customerSiteId', 'slotId', 'preferredDropDate', 'lines', ...REQUEST_FIELDS];
  unknownFields(body, allowed, issues);
  if (Object.keys(body).length === 0) {
    issues.push({ path: '', code: 'REQUIRED', message: 'Change at least one field.' });
  }
  const result: EditBookingInput = {};
  if (body.customerSiteId === null) result.customerSiteId = null;
  else {
    const site = uuid(body, 'customerSiteId', issues, false);
    if (site !== undefined) result.customerSiteId = site;
  }
  const slotId = uuid(body, 'slotId', issues, false);
  if (slotId !== undefined) result.slotId = slotId;
  const dropDate = date(body, 'preferredDropDate', issues, false);
  if (dropDate !== undefined) result.preferredDropDate = dropDate;
  const scopeLineIds = lines(body, issues, false);
  if (scopeLineIds !== undefined) result.scopeLineIds = scopeLineIds;
  // Only the fields that were sent change.
  const request: NonNullable<EditBookingInput['request']> = {};
  if (body.samples !== undefined) request.samples = samplesOf(body, issues);
  if (body.conformityRequired !== undefined) {
    if (typeof body.conformityRequired === 'boolean') {
      request.conformityRequired = body.conformityRequired;
    } else {
      issues.push({
        path: 'conformityRequired',
        code: 'INVALID_VALUE',
        message: 'true or false.',
      });
    }
  }
  if (body.decisionRule !== undefined) {
    request.decisionRule = optionalText(body, 'decisionRule', 2000, issues);
  }
  if (body.specialInstructions !== undefined) {
    request.specialInstructions = optionalText(body, 'specialInstructions', 2000, issues);
  }
  if (Object.keys(request).length > 0) result.request = request;
  if (issues.length > 0) fail(issues);
  return result;
}
