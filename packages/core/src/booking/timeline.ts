import type { Prisma } from '@labconnect/database';
import type { BookingStatus, RoleCode } from '@labconnect/shared';
import { BookingError } from './errors.js';

/**
 * `getBookingTimeline` (FR-LOG-08), the booking module's part: the status changes. The custody
 * module adds its events (`listCustodyTimelineEntries`) and the API merges the two, oldest first.
 * Redaction is per party (OQ-29): `actorName` only for an actor of the caller's own party.
 * Call it after `getBookingDetail` has shown that the actor may read the booking.
 */

export type TimelineParty = 'CUSTOMER' | 'LAB' | 'PLATFORM' | 'SYSTEM';

export interface TimelineEntry {
  id: string;
  kind: 'STATUS_CHANGE' | 'CUSTODY_EVENT';
  occurredAt: Date;
  transitionId: string | null;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus | null;
  custodyEventType: string | null;
  packageSeqNo: number | null;
  actorParty: TimelineParty;
  actorRole: RoleCode | null;
  actorName: string | null;
  reason: string | null;
  clockSkewFlag: boolean | null;
}

interface HistoryRow {
  id: string;
  transition_id: string;
  from_status: BookingStatus | null;
  to_status: BookingStatus;
  actor_role: RoleCode | null;
  actor_party: TimelineParty;
  actor_name: string | null;
  reason: string | null;
  occurred_at: Date;
}

export async function listBookingStatusEntries(
  tx: Prisma.TransactionClient,
  bookingId: string,
  viewer: 'CUSTOMER' | 'LAB',
): Promise<TimelineEntry[]> {
  const rows = await tx.$queryRaw<HistoryRow[]>`
    SELECT h.id::text AS id, h.transition_id, h.from_status::text AS from_status,
           h.to_status::text AS to_status, h.actor_role::text AS actor_role,
           h.actor_party::text AS actor_party, u.full_name AS actor_name, h.reason, h.occurred_at
      FROM booking_status_history h LEFT JOIN app_user u ON u.id = h.actor_user_id
     WHERE h.booking_id = ${bookingId}::uuid
     ORDER BY h.occurred_at, h.id`;
  return rows.map((row) => ({
    id: row.id,
    kind: 'STATUS_CHANGE',
    occurredAt: row.occurred_at,
    transitionId: row.transition_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    custodyEventType: null,
    packageSeqNo: null,
    actorParty: row.actor_party,
    actorRole: row.actor_role,
    actorName: row.actor_party === viewer ? row.actor_name : null,
    reason: row.reason,
    clockSkewFlag: null,
  }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One page of entries, oldest first, after the entry the cursor names. A booking has a few dozen
 * entries at most, so the merged list is paged in memory. The cursor carries the sort position
 * (time and id), so an entry is never repeated or skipped between pages.
 */
export function pageTimeline(
  entries: readonly TimelineEntry[],
  input: { cursor?: string; limit: number },
): { data: TimelineEntry[]; page: { nextCursor: string | null; limit: number } } {
  const sorted = [...entries].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id),
  );
  let start = 0;
  if (input.cursor !== undefined) {
    const after = decodeTimelineCursor(input.cursor);
    start = sorted.findIndex(
      (entry) =>
        entry.occurredAt.getTime() > after.t ||
        (entry.occurredAt.getTime() === after.t && entry.id.localeCompare(after.i) > 0),
    );
    if (start === -1) start = sorted.length;
  }
  const data = sorted.slice(start, start + input.limit);
  const last = data.at(-1);
  const more = start + input.limit < sorted.length;
  return {
    data,
    page: {
      nextCursor:
        more && last !== undefined
          ? Buffer.from(
              JSON.stringify({ t: last.occurredAt.getTime(), i: last.id }),
              'utf8',
            ).toString('base64url')
          : null,
      limit: input.limit,
    },
  };
}

function decodeTimelineCursor(raw: string): { t: number; i: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    parsed = undefined;
  }
  const value = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
    t?: unknown;
    i?: unknown;
  };
  if (typeof value.t === 'number' && Number.isFinite(value.t) && typeof value.i === 'string') {
    if (UUID.test(value.i)) return { t: value.t, i: value.i.toLowerCase() };
  }
  throw new BookingError('VALIDATION_FAILED', { detail: 'The cursor cannot be read.' });
}
