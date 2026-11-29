import type { CustodyScanInput, ReceiptPackageInput } from '@labconnect/core';
import { DomainError, type ProblemIssue } from '../../common/domain-error.js';

// Bodies of the custody routes (`paths/custody.yaml`, `components/schemas/custody.yaml`), checked
// by hand against the contract.
// Taxonomy codes are only shaped here; the custody rules check them against the master data.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE_CODE = /^[A-Z0-9_]{1,100}$/;
const SHORT_CODE = /^[0-9A-Za-z]{6}$/;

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

/** `CustodyScanRequest`: exactly one of `payload` and `shortCode`. */
export function parseCustodyScan(body: unknown): CustodyScanInput {
  const object = asObject(body);
  const issues = noOtherFields(object, [
    'payload',
    'shortCode',
    'siteId',
    'deviceId',
    'clientRecordedAt',
    'clientSeq',
  ]);
  const siteId = uuid(object.siteId, 'siteId', issues);
  const { deviceId, clientSeq, payload, shortCode } = object;
  if (typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 64) {
    issues.push(bad('deviceId', '1 to 64 characters.'));
  }
  if (typeof clientSeq !== 'number' || !Number.isSafeInteger(clientSeq) || clientSeq < 0) {
    issues.push(bad('clientSeq', 'A whole number of at least 0.'));
  }
  const clientRecordedAt = timestamp(object.clientRecordedAt, 'clientRecordedAt', issues);
  if ((payload === undefined) === (shortCode === undefined)) {
    issues.push(bad('payload', 'Send either the QR text or the short code.'));
  } else if (
    payload !== undefined &&
    (typeof payload !== 'string' || payload.length < 1 || payload.length > 200)
  ) {
    issues.push(bad('payload', 'The text of the QR code.'));
  } else if (
    shortCode !== undefined &&
    (typeof shortCode !== 'string' || !SHORT_CODE.test(shortCode))
  ) {
    issues.push(bad('shortCode', 'The 6 characters printed under the QR code.'));
  }
  if (issues.length > 0 || siteId === undefined || clientRecordedAt === undefined) fail(issues);
  return {
    siteId,
    deviceId: deviceId as string,
    clientSeq: BigInt(clientSeq as number),
    clientRecordedAt,
    ...(typeof payload === 'string' && { payload }),
    ...(typeof shortCode === 'string' && { shortCode: shortCode.toUpperCase() }),
  };
}

/** `ReceiptPhotoUploadUrlRequest`: `{ fileName?, contentType, sizeBytes }`; the file service checks the rule. */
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

export interface ReceiptSubmitBody {
  receivedAt: Date;
  actualPackageCount: number;
  condition: string;
  itemMatches: boolean;
  batchMatches: boolean;
  quantitySufficient: boolean;
  sealIntact: boolean;
  observedBatchNo: string | null;
  discrepancyFlag: boolean;
  discrepancyNotes: string | null;
  packages: ReceiptPackageInput[];
  photoFileIds: string[];
}

/** `ReceiptSubmit`, with the discrepancy rule of its `if`/`then`. */
export function parseReceiptSubmit(body: unknown): ReceiptSubmitBody {
  const object = asObject(body);
  const issues = noOtherFields(object, [
    'receivedAt',
    'actualPackageCount',
    'condition',
    'itemMatches',
    'batchMatches',
    'quantitySufficient',
    'sealIntact',
    'observedBatchNo',
    'discrepancyFlag',
    'discrepancyNotes',
    'packages',
    'photoFileIds',
  ]);
  const receivedAt = timestamp(object.receivedAt, 'receivedAt', issues);
  const count = object.actualPackageCount;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 50) {
    issues.push(bad('actualPackageCount', 'A whole number from 0 to 50.'));
  }
  const condition = code(object.condition, 'condition', issues);
  const itemMatches = bool(object.itemMatches, 'itemMatches', issues);
  const batchMatches = bool(object.batchMatches, 'batchMatches', issues);
  const quantitySufficient = bool(object.quantitySufficient, 'quantitySufficient', issues);
  const sealIntact = bool(object.sealIntact, 'sealIntact', issues);
  const discrepancyFlag = bool(object.discrepancyFlag, 'discrepancyFlag', issues);
  let observedBatchNo: string | null = null;
  if (object.observedBatchNo !== undefined && object.observedBatchNo !== null) {
    observedBatchNo = optionalText(object.observedBatchNo, 'observedBatchNo', 100, issues) ?? null;
  }
  const discrepancyNotes = optionalText(object.discrepancyNotes, 'discrepancyNotes', 4000, issues);

  const packages: ReceiptPackageInput[] = [];
  if (
    !Array.isArray(object.packages) ||
    object.packages.length < 1 ||
    object.packages.length > 50
  ) {
    issues.push(bad('packages', '1 to 50 packages.'));
  } else {
    for (const [index, raw] of object.packages.entries()) {
      const path = `packages[${String(index)}]`;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        issues.push(bad(path, 'A package object.'));
        continue;
      }
      const item = raw as Record<string, unknown>;
      issues.push(
        ...noOtherFields(item, ['packageId', 'scanEventId', 'condition', 'notes'], `${path}.`),
      );
      const packageId = uuid(item.packageId, `${path}.packageId`, issues);
      const scanEventId = uuid(item.scanEventId, `${path}.scanEventId`, issues);
      const itemCondition =
        item.condition === undefined
          ? undefined
          : code(item.condition, `${path}.condition`, issues);
      const notes = optionalText(item.notes, `${path}.notes`, 2000, issues);
      if (packageId !== undefined && scanEventId !== undefined) {
        packages.push({
          packageId,
          scanEventId,
          ...(itemCondition !== undefined && { condition: itemCondition }),
          ...(notes !== undefined && { notes }),
        });
      }
    }
  }

  const photoFileIds: string[] = [];
  if (object.photoFileIds !== undefined) {
    if (!Array.isArray(object.photoFileIds) || object.photoFileIds.length > 10) {
      issues.push(bad('photoFileIds', 'At most 10 file ids.'));
    } else {
      for (const [index, raw] of object.photoFileIds.entries()) {
        const id = uuid(raw, `photoFileIds[${String(index)}]`, issues);
        if (id !== undefined) {
          if (photoFileIds.includes(id))
            issues.push(bad(`photoFileIds[${String(index)}]`, 'Listed twice.'));
          else photoFileIds.push(id);
        }
      }
    }
  }
  if (discrepancyFlag) {
    if (discrepancyNotes === undefined) {
      issues.push({
        path: 'discrepancyNotes',
        code: 'REQUIRED',
        message: 'Describe the discrepancy.',
      });
    }
    if (photoFileIds.length === 0) {
      issues.push({
        path: 'photoFileIds',
        code: 'REQUIRED',
        message: 'A discrepancy needs a photo.',
      });
    }
  }
  if (issues.length > 0 || receivedAt === undefined || condition === undefined) fail(issues);
  return {
    receivedAt,
    actualPackageCount: count as number,
    condition,
    itemMatches,
    batchMatches,
    quantitySufficient,
    sealIntact,
    observedBatchNo,
    discrepancyFlag,
    discrepancyNotes: discrepancyNotes ?? null,
    packages,
    photoFileIds,
  };
}

const LAB_SAMPLE_ID = /^\S(.{0,58}\S)?$/;

function labSampleId(value: unknown, issues: ProblemIssue[]): string | undefined {
  if (typeof value !== 'string' || !LAB_SAMPLE_ID.test(value)) {
    issues.push(bad('labSampleId', "The lab's sample id, 1 to 60 characters."));
    return undefined;
  }
  return value;
}

/** `ReceiptApprove`: the lab sample id, optional notes. */
export function parseReceiptApprove(body: unknown): { labSampleId: string; notes?: string } {
  const object = asObject(body);
  const issues = noOtherFields(object, ['labSampleId', 'notes']);
  const id = labSampleId(object.labSampleId, issues);
  const notes = optionalText(object.notes, 'notes', 4000, issues);
  if (issues.length > 0 || id === undefined) fail(issues);
  return { labSampleId: id, ...(notes !== undefined && { notes }) };
}

/** `ReceiptConfirmDiscrepancy`: a HOLD_REASON code, the lab sample id, optional details. */
export function parseReceiptDiscrepancy(body: unknown): {
  reason: string;
  labSampleId: string;
  details?: string;
} {
  const object = asObject(body);
  const issues = noOtherFields(object, ['reason', 'details', 'labSampleId']);
  const reason = code(object.reason, 'reason', issues);
  const id = labSampleId(object.labSampleId, issues);
  const details = optionalText(object.details, 'details', 4000, issues);
  if (issues.length > 0 || reason === undefined || id === undefined) fail(issues);
  return { reason, labSampleId: id, ...(details !== undefined && { details }) };
}

/** `ReceiptRejectUnfit`: the reason, required. */
export function parseReceiptRejectUnfit(body: unknown): { reason: string } {
  const object = asObject(body);
  const issues = noOtherFields(object, ['reason']);
  const reason = requiredText(object.reason, 'reason', 4000, issues);
  if (issues.length > 0 || reason === undefined) fail(issues);
  return { reason };
}
