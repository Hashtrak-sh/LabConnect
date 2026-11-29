import type { components } from '@labconnect/api-contract';
import type { PaymentAttempt } from '@labconnect/core';
import { CURRENCY, paiseToJson } from '@labconnect/shared';
import { DomainError, type ProblemIssue } from '../../common/domain-error.js';

// Inputs and bodies of the customer payment operations (`paths/payments.yaml`), checked by hand
// against the contract. No input names an organisation or an amount.

type Schemas = components['schemas'];
export type PaymentOrderBody = Schemas['PaymentOrder'];
export type PaymentOrderListBody = Schemas['PaymentOrderList'];
export type PaymentCheckoutBody = Schemas['PaymentCheckout'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 20;

function fail(issues: ProblemIssue[]): never {
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields are missing or not valid.',
    errors: issues,
  });
}

/** A path or query id: not a UUID is `422`. */
export function requireUuid(value: unknown, path: string): string {
  if (typeof value === 'string' && UUID.test(value)) return value.toLowerCase();
  fail([{ path, code: 'INVALID_VALUE', message: 'Give a UUID.' }]);
}

export function toPaymentOrderBody(attempt: PaymentAttempt): PaymentOrderBody {
  return {
    id: attempt.id,
    bookingId: attempt.bookingId,
    attemptNo: attempt.attemptNo,
    gateway: attempt.gateway,
    status: attempt.status as PaymentOrderBody['status'],
    amount: { amountPaise: paiseToJson(attempt.amountPaise), currency: CURRENCY },
    checkoutExpiresAt: attempt.checkoutExpiresAt?.toISOString() ?? null,
    createdAt: attempt.createdAt.toISOString(),
    updatedAt: attempt.updatedAt.toISOString(),
  };
}

const LIST_FIELDS = new Set(['cursor', 'limit']);

/** `cursor` (opaque, from the previous page) and `limit` (1 to 100) of `listPaymentOrders`. */
export function parsePaymentListQuery(query: Record<string, unknown>): {
  limit: number;
  beforeAttemptNo?: number;
} {
  const issues: ProblemIssue[] = [];
  for (const field of Object.keys(query)) {
    if (!LIST_FIELDS.has(field)) {
      issues.push({ path: field, code: 'UNKNOWN_FIELD', message: 'This parameter is not known.' });
    }
  }
  const result: { limit: number; beforeAttemptNo?: number } = { limit: DEFAULT_LIMIT };
  const { cursor, limit } = query;
  if (limit !== undefined) {
    const parsed = typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : 0;
    if (parsed < 1 || parsed > 100) {
      issues.push({
        path: 'limit',
        code: 'INVALID_VALUE',
        message: 'The limit is a whole number from 1 to 100.',
      });
    } else result.limit = parsed;
  }
  if (cursor !== undefined) {
    const decoded = typeof cursor === 'string' ? decodeCursor(cursor) : null;
    if (decoded === null) {
      issues.push({ path: 'cursor', code: 'INVALID_VALUE', message: 'The cursor is not valid.' });
    } else result.beforeAttemptNo = decoded;
  }
  if (issues.length > 0) fail(issues);
  return result;
}

export function encodeCursor(beforeAttemptNo: number): string {
  return Buffer.from(`a:${String(beforeAttemptNo)}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number | null {
  const match = /^a:(\d{1,6})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  const value = match ? Number(match[1]) : 0;
  return value >= 1 ? value : null;
}

/** The body of `setFakePaymentOutcome`: `{ "outcome": "CAPTURED" | "FAILED" }` and nothing else. */
export function parseFakeOutcome(body: unknown): 'CAPTURED' | 'FAILED' {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    fail([{ path: '', code: 'INVALID_TYPE', message: 'Send a JSON object.' }]);
  }
  const record = body as Record<string, unknown>;
  const issues: ProblemIssue[] = [];
  for (const field of Object.keys(record)) {
    if (field !== 'outcome') {
      issues.push({ path: field, code: 'UNKNOWN_FIELD', message: 'This field is not known.' });
    }
  }
  const outcome = record.outcome;
  if (outcome !== 'CAPTURED' && outcome !== 'FAILED') {
    issues.push({ path: 'outcome', code: 'INVALID_VALUE', message: 'CAPTURED or FAILED.' });
  }
  if (issues.length > 0) fail(issues);
  return outcome as 'CAPTURED' | 'FAILED';
}
