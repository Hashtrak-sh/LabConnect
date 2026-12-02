import type { ParameterResultInput, ReportVersionCreateInput } from '@labconnect/core';
import { DomainError, type ProblemIssue } from '../../common/domain-error.js';

// Bodies of the report routes (`paths/reports.yaml`, `components/schemas/reports.yaml`), checked
// by hand against the contract.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONFORMITY = new Set(['CONFORMS', 'DOES_NOT_CONFORM', 'NOT_STATED', 'NOT_APPLICABLE']);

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

function unknownFields(
  object: Record<string, unknown>,
  allowed: readonly string[],
  prefix = '',
): ProblemIssue[] {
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

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length >= 1 && value.length <= max;
}

/** A path id: not a UUID is answered as an unknown id. */
export function requireId(id: string, what: string): string {
  if (!UUID.test(id)) throw new DomainError('NOT_FOUND', { detail: `No such ${what}.` });
  return id.toLowerCase();
}

/** `ReportOriginalUploadUrlRequest`: the type and size are checked against the purpose's rule. */
export function parseReportUploadRequest(body: unknown): {
  fileName?: string;
  contentType: string;
  sizeBytes: number;
} {
  const object = asObject(body);
  const issues = unknownFields(object, ['fileName', 'contentType', 'sizeBytes']);
  const { fileName, contentType, sizeBytes } = object;
  if (fileName !== undefined && !text(fileName, 255)) {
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

/** `ReportVersionCreate`. */
export function parseReportVersionCreate(body: unknown): ReportVersionCreateInput {
  const object = asObject(body);
  const issues = unknownFields(object, [
    'fileId',
    'reportNo',
    'ulrNo',
    'issueDate',
    'sampleId',
    'confirmedBookingNo',
    'confirmedBatchNo',
    'parameterResults',
    'amendmentReason',
  ]);
  const { fileId, reportNo, ulrNo, issueDate, sampleId, parameterResults } = object;
  const { amendmentReason, confirmedBookingNo, confirmedBatchNo } = object;
  if (typeof fileId !== 'string' || !UUID.test(fileId)) issues.push(bad('fileId', 'Give a UUID.'));
  if (reportNo !== undefined && !text(reportNo, 60)) {
    issues.push(bad('reportNo', 'The report number, 1 to 60 characters.'));
  }
  if (ulrNo !== undefined && ulrNo !== null && !text(ulrNo, 30)) {
    issues.push(bad('ulrNo', 'The ULR, 1 to 30 characters, or null.'));
  }
  if (typeof issueDate !== 'string' || !DATE.test(issueDate)) {
    issues.push(bad('issueDate', 'A date, YYYY-MM-DD.'));
  }
  if (typeof sampleId !== 'string' || !UUID.test(sampleId)) {
    issues.push(bad('sampleId', 'Give a UUID.'));
  }
  if (!text(confirmedBookingNo, 20)) {
    issues.push(bad('confirmedBookingNo', 'The booking number on the slip.'));
  }
  if (!text(confirmedBatchNo, 100)) {
    issues.push(bad('confirmedBatchNo', 'The batch number on the sample.'));
  }
  if (amendmentReason !== undefined && !text(amendmentReason, 4000)) {
    issues.push(bad('amendmentReason', '1 to 4000 characters.'));
  }
  const results: ParameterResultInput[] = [];
  if (parameterResults !== undefined) {
    if (!Array.isArray(parameterResults) || parameterResults.length > 200) {
      issues.push(bad('parameterResults', 'A list of at most 200 results.'));
    } else {
      parameterResults.forEach((item: unknown, index) => {
        const path = `parameterResults[${String(index)}]`;
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
          issues.push(bad(path, 'A result.'));
          return;
        }
        const entry = item as Record<string, unknown>;
        issues.push(...unknownFields(entry, ['bookingLineId', 'conformity'], `${path}.`));
        const lineOk = typeof entry.bookingLineId === 'string' && UUID.test(entry.bookingLineId);
        if (!lineOk) issues.push(bad(`${path}.bookingLineId`, 'Give a UUID.'));
        const conformityOk =
          typeof entry.conformity === 'string' && CONFORMITY.has(entry.conformity);
        if (!conformityOk) issues.push(bad(`${path}.conformity`, 'A statement of conformity.'));
        if (lineOk && conformityOk) {
          results.push({
            bookingLineId: (entry.bookingLineId as string).toLowerCase(),
            conformity: entry.conformity as ParameterResultInput['conformity'],
          });
        }
      });
    }
  }
  if (issues.length > 0) fail(issues);
  return {
    fileId: (fileId as string).toLowerCase(),
    ...(typeof reportNo === 'string' && { reportNo: reportNo.trim() }),
    ...(ulrNo !== undefined && { ulrNo: typeof ulrNo === 'string' ? ulrNo.trim() : null }),
    issueDate: issueDate as string,
    sampleId: (sampleId as string).toLowerCase(),
    confirmedBookingNo: (confirmedBookingNo as string).trim(),
    confirmedBatchNo: (confirmedBatchNo as string).trim(),
    ...(parameterResults !== undefined && { parameterResults: results }),
    ...(typeof amendmentReason === 'string' && { amendmentReason: amendmentReason.trim() }),
  };
}

/** `ReportReopen`: the comments are required. */
export function parseReportReopen(body: unknown): { comments: string } {
  const object = asObject(body);
  const issues = unknownFields(object, ['comments']);
  if (!text(object.comments, 4000)) {
    issues.push(bad('comments', 'Why the report is reopened, 1 to 4000 characters.'));
  }
  if (issues.length > 0) fail(issues);
  return { comments: (object.comments as string).trim() };
}

const CHECKLIST = [
  'resultsMatchWorksheet',
  'methodAndRangeInScope',
  'sampleIdentityConfirmed',
  'nablSymbolAndUlrPresent',
] as const;
export type ReviewChecklist = Record<(typeof CHECKLIST)[number], boolean>;

/** `ReportRelease`: every item of the checklist, true or false; the release rule wants them true. */
export function parseReportRelease(body: unknown): { reviewChecklist: ReviewChecklist } {
  const object = asObject(body);
  const issues = unknownFields(object, ['reviewChecklist']);
  const checklist = object.reviewChecklist;
  if (typeof checklist !== 'object' || checklist === null || Array.isArray(checklist)) {
    issues.push(bad('reviewChecklist', 'The review checklist.'));
    fail(issues);
  }
  const items = checklist as Record<string, unknown>;
  issues.push(...unknownFields(items, CHECKLIST, 'reviewChecklist.'));
  for (const item of CHECKLIST) {
    if (typeof items[item] !== 'boolean') {
      issues.push(bad(`reviewChecklist.${item}`, 'true or false.'));
    }
  }
  if (issues.length > 0) fail(issues);
  return { reviewChecklist: items as ReviewChecklist };
}

/** A body that must be empty or absent (submit, download URL). */
export function parseEmptyBody(body: unknown): void {
  if (body === undefined || body === null) return;
  const object = asObject(body);
  const issues = unknownFields(object, []);
  if (issues.length > 0) fail(issues);
}
