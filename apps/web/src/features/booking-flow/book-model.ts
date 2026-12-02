import type { components } from '@labconnect/api-contract';
import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

// The customer's booking screens (I3-CUS-02, boards K1-K4, C3, C7, E1, M1): reading the booking
// form, and what the booking lists group. The API stays the authority on every call.

/** Who books and edits (`booking.create_edit`): the API narrows edits to the owner or an admin. */
export const BOOKER_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];
/** Who reads the organisation's bookings: any customer role (a requester sees their own). */
export const CUSTOMER_ROLES: readonly RoleCode[] = [
  'CUSTOMER_ADMIN',
  'CUSTOMER_REQUESTER',
  'CUSTOMER_FINANCE',
];

export type BookingCreateBody = components['schemas']['BookingCreate'];
export type BookingStatus = components['schemas']['BookingStatus'];
export type BookingSummary = components['schemas']['BookingSummary'];

/** The fields of the booking form, as typed (kept across a refusal). */
export interface BookingDraft {
  labSiteId: string;
  scopeLineIds: string[];
  itemName: string;
  grade: string;
  batchNo: string;
  quantityText: string;
  container: string;
  hazardClass: string;
  retentionPreference: string;
  sampleCount: string;
  specialInstructions: string;
  conformityRequired: boolean;
  decisionRule: string;
  slotId: string;
  customerSiteId: string;
}

export type DraftField =
  | 'scopeLineIds'
  | 'itemName'
  | 'batchNo'
  | 'quantityText'
  | 'sampleCount'
  | 'decisionRule'
  | 'slotId';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HAZARDS = ['NONE', 'FLAMMABLE', 'CORROSIVE', 'TOXIC', 'OTHER'] as const;
export const RETENTIONS = ['DISPOSE', 'RETURN', 'RETAIN'] as const;

/** The draft from a submitted form (`FormData`-like: `get` and `getAll`). */
export function readDraft(form: {
  get(name: string): unknown;
  getAll(name: string): unknown[];
}): BookingDraft {
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  return {
    labSiteId: text('labSiteId'),
    scopeLineIds: form
      .getAll('scopeLineId')
      .filter((value): value is string => typeof value === 'string' && UUID.test(value)),
    itemName: text('itemName'),
    grade: text('grade'),
    batchNo: text('batchNo'),
    quantityText: text('quantityText'),
    container: text('container'),
    hazardClass: text('hazardClass'),
    retentionPreference: text('retentionPreference'),
    sampleCount: text('sampleCount'),
    specialInstructions: text('specialInstructions'),
    conformityRequired: form.get('conformityRequired') === 'on',
    decisionRule: text('decisionRule'),
    slotId: text('slotId'),
    customerSiteId: text('customerSiteId'),
  };
}

/**
 * The `BookingCreate` body of a draft, or the fields to fix. The slot's date is the drop date
 * (`slotDates`, from the slots the page offered). The samples are of one item and batch.
 */
export function toCreateBody(
  draft: BookingDraft,
  slotDates: ReadonlyMap<string, string>,
): { ok: true; body: BookingCreateBody } | { ok: false; errors: DraftField[] } {
  const errors: DraftField[] = [];
  if (draft.scopeLineIds.length === 0) errors.push('scopeLineIds');
  if (draft.itemName === '' || draft.itemName.length > 200) errors.push('itemName');
  if (draft.batchNo === '' || draft.batchNo.length > 100) errors.push('batchNo');
  if (draft.quantityText === '' || draft.quantityText.length > 100) errors.push('quantityText');
  const count = Number(draft.sampleCount);
  if (!Number.isInteger(count) || count < 1 || count > 50) errors.push('sampleCount');
  if (draft.conformityRequired && draft.decisionRule === '') errors.push('decisionRule');
  const dropDate = slotDates.get(draft.slotId);
  if (dropDate === undefined) errors.push('slotId');
  if (errors.length > 0 || dropDate === undefined) return { ok: false, errors };
  const sample = {
    itemName: draft.itemName,
    ...(draft.grade === '' ? {} : { materialGrade: draft.grade }),
    batchNo: draft.batchNo,
    quantityText: draft.quantityText,
    ...(draft.container === '' ? {} : { container: draft.container }),
    hazardClass: HAZARDS.find((code) => code === draft.hazardClass) ?? 'NONE',
    retentionPreference: RETENTIONS.find((code) => code === draft.retentionPreference) ?? 'DISPOSE',
  } as const;
  return {
    ok: true,
    body: {
      labSiteId: draft.labSiteId,
      ...(UUID.test(draft.customerSiteId) ? { customerSiteId: draft.customerSiteId } : {}),
      slotId: draft.slotId,
      preferredDropDate: dropDate,
      lines: draft.scopeLineIds.map((scopeLineId) => ({ scopeLineId })),
      samples: Array.from({ length: count }, () => sample),
      conformityRequired: draft.conformityRequired,
      ...(draft.conformityRequired ? { decisionRule: draft.decisionRule } : {}),
      ...(draft.specialInstructions === ''
        ? {}
        : { specialInstructions: draft.specialInstructions }),
    },
  };
}

export type SubmitNotice =
  | 'signed-out'
  | 'forbidden'
  | 'site-not-bookable'
  | 'line-not-bookable'
  | 'slot-unavailable'
  | 'open-limit'
  | 'invalid'
  | 'rate-limited'
  | 'failed';

/** What a refused estimate or submission tells the customer (board K3). */
export function submitNotice(problem: Problem): SubmitNotice {
  if (problem.status === 401) return 'signed-out';
  if (problem.status === 403) return 'forbidden';
  if (problem.code === 'SITE_NOT_BOOKABLE') return 'site-not-bookable';
  if (problem.code === 'SCOPE_LINE_NOT_BOOKABLE') return 'line-not-bookable';
  if (problem.code === 'SLOT_UNAVAILABLE') return 'slot-unavailable';
  if (problem.code === 'OPEN_BOOKING_LIMIT') return 'open-limit';
  if (problem.status === 422) return 'invalid';
  if (problem.status === 429) return 'rate-limited';
  return 'failed';
}

/** The states in which the customer has something to do (board E1 "Needs your action"). */
export const ACTION_STATES: readonly BookingStatus[] = [
  'COUNTERED',
  'ACCEPTED',
  'ON_HOLD',
  'HANDOVER_SET',
];

/** The customer's next step on a booking, when there is one. */
export function nextAction(
  status: BookingStatus,
): 'respond' | 'pay' | 'decide-hold' | 'drop' | null {
  switch (status) {
    case 'COUNTERED':
      return 'respond';
    case 'ACCEPTED':
      return 'pay';
    case 'ON_HOLD':
      return 'decide-hold';
    case 'HANDOVER_SET':
      return 'drop';
    default:
      return null;
  }
}

/** Whether the customer may still change or withdraw the request (T-02, T-25). */
export function editable(status: BookingStatus): boolean {
  return status === 'REQUESTED';
}

export function withdrawable(status: BookingStatus): boolean {
  return status === 'REQUESTED' || status === 'COUNTERED' || status === 'ACCEPTED';
}
