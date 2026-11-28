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
  manufacturingDate: string;
  sampleCondition: string;
  specialInstructions: string;
  declaredPackageCount: string;
  reportName: string;
  reportAddress: string;
  gstin: string;
  conformityRequired: boolean;
  decisionRule: string;
  slotId: string;
  customerSiteId: string;
}

export type DraftField =
  | 'scopeLineIds'
  | 'itemName'
  | 'batchNo'
  | 'manufacturingDate'
  | 'declaredPackageCount'
  | 'gstin'
  | 'decisionRule'
  | 'slotId';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function realDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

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
    manufacturingDate: text('manufacturingDate'),
    sampleCondition: text('sampleCondition'),
    specialInstructions: text('specialInstructions'),
    declaredPackageCount: text('declaredPackageCount'),
    reportName: text('reportName'),
    reportAddress: text('reportAddress'),
    gstin: text('gstin').toUpperCase(),
    conformityRequired: form.get('conformityRequired') === 'on',
    decisionRule: text('decisionRule'),
    slotId: text('slotId'),
    customerSiteId: text('customerSiteId'),
  };
}

/**
 * The `BookingCreate` body of a draft, or the fields to fix. The slot's date is the drop date
 * (`slotDates`, from the slots the page offered); the form version is `trf.v1`.
 */
export function toCreateBody(
  draft: BookingDraft,
  slotDates: ReadonlyMap<string, string>,
): { ok: true; body: BookingCreateBody } | { ok: false; errors: DraftField[] } {
  const errors: DraftField[] = [];
  if (draft.scopeLineIds.length === 0) errors.push('scopeLineIds');
  if (draft.itemName === '' || draft.itemName.length > 200) errors.push('itemName');
  if (draft.batchNo.length > 100) errors.push('batchNo');
  if (draft.manufacturingDate !== '' && !realDate(draft.manufacturingDate))
    errors.push('manufacturingDate');
  const packages = Number(draft.declaredPackageCount);
  if (!Number.isInteger(packages) || packages < 1 || packages > 50)
    errors.push('declaredPackageCount');
  if (draft.gstin !== '' && !GSTIN.test(draft.gstin)) errors.push('gstin');
  if (draft.conformityRequired && draft.decisionRule === '') errors.push('decisionRule');
  const dropDate = slotDates.get(draft.slotId);
  if (dropDate === undefined) errors.push('slotId');
  if (errors.length > 0 || dropDate === undefined) return { ok: false, errors };
  const optional = (value: string) => (value === '' ? undefined : value);
  const form = Object.fromEntries(
    Object.entries({
      itemName: draft.itemName,
      batchNo: optional(draft.batchNo),
      grade: optional(draft.grade),
      manufacturingDate: optional(draft.manufacturingDate),
      sampleCondition: optional(draft.sampleCondition),
      specialInstructions: optional(draft.specialInstructions),
      reportName: optional(draft.reportName),
      reportAddress: optional(draft.reportAddress),
      gstin: optional(draft.gstin),
    }).filter(([, value]) => value !== undefined),
  );
  return {
    ok: true,
    body: {
      labSiteId: draft.labSiteId,
      ...(UUID.test(draft.customerSiteId) ? { customerSiteId: draft.customerSiteId } : {}),
      slotId: draft.slotId,
      preferredDropDate: dropDate,
      declaredPackageCount: packages,
      lines: draft.scopeLineIds.map((scopeLineId) => ({ scopeLineId })),
      trf: {
        schemaVersion: 'trf.v1',
        form,
        conformityRequired: draft.conformityRequired,
        ...(draft.conformityRequired ? { decisionRule: draft.decisionRule } : {}),
      },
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
