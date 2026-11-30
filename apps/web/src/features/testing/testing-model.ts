import type { RoleCode } from '@/features/access/roles';
import type { Problem } from '@/features/common/problem';

// Testing (I5-LAB-03, board M4): start testing, the expected report date, and the status of each
// test. The API decides every rule; this decides what to offer and which refusal message fits.

/** Who runs testing (`testing.start`): the lab's Maker. */
export const TESTER_ROLES: readonly RoleCode[] = ['LAB_MAKER'];

export type LineStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

/** The moves a test may make (BOOKING_STATE_MACHINE.md section 4). */
export const LINE_MOVES: Readonly<
  Record<LineStatus, readonly Exclude<LineStatus, 'NOT_STARTED'>[]>
> = {
  NOT_STARTED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['DONE', 'CANCELLED'],
  DONE: [],
  CANCELLED: [],
};

/** The booking states in which tests change status. */
export const LINE_STATES = ['ON_HOLD', 'RECEIVED', 'UNDER_TEST'] as const;
/** The booking states in which the expected report date may change. */
export const ETA_STATES = ['UNDER_TEST', 'REPORT_IN_REVIEW'] as const;

/** Today in IST, `YYYY-MM-DD`: the earliest expected report date the API accepts. */
export function istToday(now: Date): string {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export type TestingNotice =
  | 'changed'
  | 'state'
  | 'past'
  | 'invalid'
  | 'reason'
  | 'forbidden'
  | 'not-found'
  | 'busy'
  | 'signed-out'
  | 'failed';

export function testingNotice(problem: Problem): TestingNotice {
  switch (problem.code) {
    case 'CONCURRENT_MODIFICATION':
      return 'changed';
    case 'INVALID_STATE_TRANSITION':
      return 'state';
    case 'VALIDATION_FAILED':
      return 'invalid';
    case 'FORBIDDEN':
      return 'forbidden';
    case 'NOT_FOUND':
      return 'not-found';
    case 'REQUEST_IN_PROGRESS':
      return 'busy';
    case 'UNAUTHENTICATED':
      return 'signed-out';
    default:
      return 'failed';
  }
}
