import type { Prisma } from '@labconnect/database';
import type { RoleCode } from '@labconnect/shared';
import type { TimelineEntry, TimelineParty } from '../booking/timeline.js';

/**
 * The custody events of a booking for its timeline (FR-LOG-08). The customer never sees scan
 * rejections, manual look-ups, report binding or the clock-skew flag; device ids, scan details and photos are
 * never part of the timeline. Call it after `getBookingDetail` has shown that the actor may read
 * the booking.
 */

// REPORT_BOUND is written when the Maker makes a draft: the customer sees a report only once it
// is released (the booking status says where the booking is, FR-RPT-04).
const LAB_ONLY = new Set(['SCAN_REJECTED', 'MANUAL_LOOKUP', 'REPORT_BOUND']);

interface EventRow {
  id: string;
  event_type: string;
  actor_role: RoleCode | null;
  actor_name: string | null;
  seq_no: number | null;
  clock_skew_flag: boolean;
  server_received_at: Date;
}

function partyOf(role: RoleCode | null): TimelineParty {
  if (role === null) return 'SYSTEM';
  if (role.startsWith('LAB_')) return 'LAB';
  if (role.startsWith('CUSTOMER_')) return 'CUSTOMER';
  return 'PLATFORM';
}

export async function listCustodyTimelineEntries(
  tx: Prisma.TransactionClient,
  bookingId: string,
  viewer: 'CUSTOMER' | 'LAB',
): Promise<TimelineEntry[]> {
  const rows = await tx.$queryRaw<EventRow[]>`
    SELECT e.id::text AS id, e.event_type::text AS event_type, e.actor_role::text AS actor_role,
           u.full_name AS actor_name, p.seq_no, e.clock_skew_flag, e.server_received_at
      FROM custody_event e
      LEFT JOIN app_user u ON u.id = e.actor_user_id
      LEFT JOIN package p ON p.id = e.package_id
     WHERE e.booking_id = ${bookingId}::uuid
     ORDER BY e.server_received_at, e.id`;
  return rows
    .filter((row) => viewer === 'LAB' || !LAB_ONLY.has(row.event_type))
    .map((row) => {
      const party = partyOf(row.actor_role);
      return {
        id: row.id,
        kind: 'CUSTODY_EVENT',
        occurredAt: row.server_received_at,
        transitionId: null,
        fromStatus: null,
        toStatus: null,
        custodyEventType: row.event_type,
        packageSeqNo: row.seq_no,
        actorParty: party,
        actorRole: row.actor_role,
        actorName: party === viewer ? row.actor_name : null,
        reason: null,
        clockSkewFlag: viewer === 'LAB' ? row.clock_skew_flag : null,
      };
    });
}
