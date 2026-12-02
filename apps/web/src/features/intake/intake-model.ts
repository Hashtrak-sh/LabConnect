import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

// Dispatch by the customer and intake at the lab. The API decides every rule; this decides what
// to show and which refusal message fits.

/** Who records an intake (`intake.record`): the lab's user. */
export const INTAKE_ROLES: readonly RoleCode[] = ['LAB_USER'];
/** Who records a dispatch and answers a deviation: the owner or a Customer Admin. */
export const SENDER_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER'];
/** States in which the sample is on its way: a dispatch or an intake can be recorded. */
export const IN_TRANSIT: readonly string[] = ['HANDOVER_SET', 'SHIPPED'];

/** The checklist of an intake (G-02). An accepted sample needs every item. */
export const CHECKLIST = [
  'sealIntact',
  'quantitySufficient',
  'containerCorrect',
  'labelLegible',
  'conditionOk',
] as const;
export type CheckItem = (typeof CHECKLIST)[number];

export const OUTCOMES = ['ACCEPTED', 'AWAITING_CONSENT', 'REJECTED'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export function readOutcome(value: unknown): Outcome | null {
  return OUTCOMES.find((outcome) => outcome === value) ?? null;
}

/** Why a dispatch, an intake or an answer was refused. */
export type IntakeNotice =
  | 'changed'
  | 'state'
  | 'mismatch'
  | 'photo-pending'
  | 'photo-needed'
  | 'invalid'
  | 'forbidden'
  | 'not-found'
  | 'busy'
  | 'rate-limited'
  | 'signed-out'
  | 'failed';

export function intakeNotice(problem: Problem): IntakeNotice {
  switch (problem.code) {
    case 'CONCURRENT_MODIFICATION':
      return 'changed';
    case 'INVALID_STATE_TRANSITION':
      return 'state';
    case 'INTAKE_MISMATCH':
      return 'mismatch';
    case 'FILE_NOT_CLEAN':
      return 'photo-pending';
    case 'VALIDATION_FAILED':
      return 'invalid';
    case 'FORBIDDEN':
      return 'forbidden';
    case 'NOT_FOUND':
      return 'not-found';
    case 'REQUEST_IN_PROGRESS':
      return 'busy';
    case 'RATE_LIMITED':
      return 'rate-limited';
    case 'UNAUTHENTICATED':
      return 'signed-out';
    default:
      return 'failed';
  }
}

/** The photo rule of the API (`INTAKE_PHOTO`): JPEG, PNG or HEIC, at most 10 MB. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/heic'] as const;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MAX_COUNT = 10;

export function checkPhoto(file: { type: string; size: number }): 'ok' | 'type' | 'size' {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size < 1 || file.size > PHOTO_MAX_BYTES) return 'size';
  return 'ok';
}
