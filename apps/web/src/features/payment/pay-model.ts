import type { components } from '@labconnect/api-contract';
import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

export type PaymentOrder = components['schemas']['PaymentOrder'];
export type PaymentCheckout = components['schemas']['PaymentCheckout'];
export type BookingHandover = components['schemas']['BookingHandover'];

/** Who may start a payment (the `Pay` row): a requester only when the organisation allows it, which the API decides. */
export const PAY_ROLES: readonly RoleCode[] = [
  'CUSTOMER_ADMIN',
  'CUSTOMER_FINANCE',
  'CUSTOMER_REQUESTER',
];

/** Who sees the handover and prints labels on the customer side (`handover.view`, `label.print`). */
export const HANDOVER_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];

/** Who may download the label sheet: the customer side above and the lab staff at the counter. */
export const LABEL_ROLES: readonly RoleCode[] = [
  'CUSTOMER_ADMIN',
  'CUSTOMER_REQUESTER',
  'LAB_MAKER',
  'LAB_CHECKER',
];

/** States in which labels can still be printed (`getBookingLabels`). */
export const LABEL_STATES = ['HANDOVER_SET', 'SAMPLE_RECORDED', 'ON_HOLD'] as const;

export type LabelFormat = 'A4' | 'THERMAL_50x25';

export function labelFormatOf(value: unknown): LabelFormat {
  return value === 'THERMAL_50x25' ? 'THERMAL_50x25' : 'A4';
}

/**
 * The return page's state (board L1) from the order as the API reports it, and how many times the
 * page has already looked. `PENDING` is "confirming" while the page keeps looking, then "timed
 * out"; the page never decides that money was taken, only the order's status does.
 */
export type ReturnState = 'confirming' | 'paid' | 'failed' | 'not-completed' | 'timed-out';

/** How many times the return page looks again, every `RETURN_POLL_MS`, before it says "timed out". */
export const RETURN_POLL_LIMIT = 15;
export const RETURN_POLL_MS = 2000;

/**
 * `cameBack` is set only by the test checkout's "Go back without paying" (`?back=1`): the order is
 * still PENDING, and board L1 calls that "Not completed". It changes the wording only, never what
 * counts as paid: a capture still shows "Paid".
 */
export function returnState(
  status: PaymentOrder['status'],
  tries: number,
  cameBack = false,
): ReturnState {
  switch (status) {
    case 'CAPTURED':
    case 'REFUNDED_PARTIAL':
    case 'REFUNDED_FULL':
      return 'paid';
    case 'FAILED':
      return 'failed';
    case 'EXPIRED':
      return 'timed-out';
    case 'CREATED':
      return 'not-completed';
    case 'PENDING':
      if (cameBack) return 'not-completed';
      return tries >= RETURN_POLL_LIMIT ? 'timed-out' : 'confirming';
  }
}

/** The `?tries=` of the return page: a small whole number, anything else is 0. */
export function triesOf(value: unknown): number {
  const raw = typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : 0;
  return Math.min(raw, RETURN_POLL_LIMIT);
}

/** What went wrong when a payment could not start, for the pay page's message. */
export type PayNotice =
  'signed-out' | 'forbidden' | 'not-payable' | 'unavailable' | 'busy' | 'failed';

export function payNotice(problem: Problem): PayNotice {
  if (problem.status === 401) return 'signed-out';
  if (problem.status === 403) return 'forbidden';
  if (problem.status === 404) return 'not-payable';
  if (problem.status === 409) {
    return problem.code === 'REQUEST_IN_PROGRESS' ? 'busy' : 'not-payable';
  }
  if (problem.status === 503) return 'unavailable';
  return 'failed';
}

/**
 * Where the browser goes to pay for an order. The checkout object is the gateway adapter's and
 * opaque; the web app picks the component by the order's gateway. Only the fake gateway exists
 * (OQ-01): its checkout is this app's own test page. Any other gateway has no component yet.
 */
export function checkoutHref(checkout: PaymentCheckout): string | null {
  if (checkout.paymentOrder.gateway === 'FAKE') {
    return `/payments/checkout?orderRef=${checkout.paymentOrder.id}`;
  }
  return null;
}

/** A package short code as printed: `H2P8RT` reads `H2P-8RT` (board C6, L4). */
export function shortCodeLabel(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}
