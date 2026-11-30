import { createHash } from 'node:crypto';
import { type Prisma, uuidv7 } from '@labconnect/database';
import type { BookingStatus } from '@labconnect/shared';
import { getBookingDetail } from '../booking/detail.js';
import { BookingError } from '../booking/errors.js';
import type { CurrentActor } from '../identity/actor.js';
import type { Clock } from '../platform/clock.js';
import type { QrMacSigner } from './qr.js';
import { parseQrPayload, verifyQrSignature } from './qr-verify.js';

/**
 * `scanCustodyCode` (API_CONTRACTS §7.1, QR_AND_VERIFICATION.md section 3): a package or booking
 * QR, or a label's short code, read at the lab counter by a Maker. No booking transition.
 *
 * Every outcome that names a booking of the caller's lab writes one append-only custody event:
 * `SCAN_ACCEPTED` (a QR), `MANUAL_LOOKUP` (a short code: the receipt then needs a photo) or
 * `SCAN_REJECTED` with the reason. A code that names no booking the caller's organisation can
 * see (a bad signature, an unknown short code, another lab's booking) has no booking to record
 * the event against (`custody_event.booking_id` is required), so it writes none.
 *
 * A refused scan is not thrown here: the event must be committed, so the function returns the
 * error and the caller throws it after the commit.
 */

/** EC-50: a device clock more than 15 minutes off the server's is flagged, not refused. */
export const CLOCK_SKEW_MS = 15 * 60 * 1000;

/** The states a receipt can be recorded in: before the drop, or on hold for a replacement. */
const RECEIVING_STATES: readonly BookingStatus[] = ['HANDOVER_SET', 'ON_HOLD'];

export interface CustodyScanInput {
  siteId: string;
  deviceId: string;
  clientSeq: bigint;
  clientRecordedAt: Date;
  /** Exactly one of `payload` and `shortCode`. */
  payload?: string;
  shortCode?: string;
}

export interface CustodyScanView {
  scanEvent: {
    id: string;
    type: 'SCAN_ACCEPTED' | 'MANUAL_LOOKUP';
    serverReceivedAt: Date;
    clockSkewFlag: boolean;
  };
  booking: {
    id: string;
    bookingNo: string;
    status: BookingStatus;
    labSiteId: string;
    dropDeadlineAt: Date | null;
    lockVersion: number;
  };
  package: {
    id: string;
    seqNo: number;
    total: number;
    labelVersion: number;
    isTopUp: boolean;
    status: 'ISSUED' | 'RECEIVED' | 'MISSING' | 'VOIDED';
  } | null;
  trf: {
    trfVersionNo: number;
    itemName: string;
    batchNo: string | null;
    conformityRequired: boolean;
    decisionRule: string | null;
    lines: {
      id: string;
      lineNo: number;
      parameter: { code: string; name: string };
      method: { code: string; name: string } | null;
      sampleQty: number;
      sampleUnit: { code: string; name: string };
      status: string;
    }[];
  };
  expectedPackageCount: number;
  scannedPackages: number[];
}

export type CustodyScanOutcome =
  | { ok: true; view: CustodyScanView }
  | { ok: false; error: BookingError }
  /** A correctly signed QR of a booking the caller's organisation cannot see: the caller looks it up as the system. */
  | { ok: false; error: null; otherLabBookingNo: string };

interface BookingRow {
  id: string;
  booking_no: string;
  status: BookingStatus;
  lab_site_id: string;
  customer_org_id: string;
  lab_org_id: string;
}

interface PackageRow {
  id: string;
  booking_id: string;
  seq_no: number;
  total_packages: number;
  label_version: number;
  is_top_up: boolean;
  status: 'ISSUED' | 'RECEIVED' | 'MISSING' | 'VOIDED';
}

interface EventRow {
  id: string;
  booking_id: string;
  package_id: string | null;
  lab_site_id: string | null;
  event_type: string;
  client_recorded_at: Date | null;
  server_received_at: Date;
  clock_skew_flag: boolean;
  details: ScanDetails | null;
}

/** What the event keeps about the code: a digest, never the QR text or its MAC. */
interface ScanDetails {
  kind: 'QR' | 'SHORT_CODE';
  digest: string;
  error?: { code: string; detail: string; meta: Record<string, unknown> };
}

function digestOf(input: CustodyScanInput): ScanDetails {
  const kind = input.payload !== undefined ? 'QR' : 'SHORT_CODE';
  const text = (input.payload ?? input.shortCode ?? '').trim().toUpperCase();
  return { kind, digest: createHash('sha256').update(text).digest('hex') };
}

const notFound = (detail: string) => new BookingError('NOT_FOUND', { detail });

/**
 * Validates one scan and records its custody event in the caller's tenant transaction. The site
 * must be one of the caller's sites (404 otherwise, like an unknown site). Who may call it (a
 * `LAB_MAKER`) is the route's business; the custody event records the actor and the site.
 */
export async function scanCustodyCode(
  tx: Prisma.TransactionClient,
  deps: { signer: QrMacSigner; clock: Clock },
  actor: CurrentActor,
  input: CustodyScanInput,
): Promise<CustodyScanOutcome> {
  if (!actor.siteIds.includes(input.siteId)) {
    throw notFound('No such site among your sites.');
  }
  const now = deps.clock.now();
  const code = digestOf(input);

  // A device repeats a scan it is not sure was recorded: the recorded outcome, nothing new.
  const recorded = await findDeviceScan(tx, input);
  if (recorded !== null) return replay(tx, actor, input, code, recorded);

  const resolved = await resolveCode(tx, deps, input, now);
  if (resolved.kind === 'invalid') return { ok: false, error: resolved.error };
  if (resolved.kind === 'other-lab') {
    return { ok: false, error: null, otherLabBookingNo: resolved.bookingNo };
  }
  const { booking, pkg } = resolved;

  const refusal = await refusalFor(tx, booking, pkg, input.siteId);
  const skew = Math.abs(input.clientRecordedAt.getTime() - now.getTime()) > CLOCK_SKEW_MS;
  const type =
    refusal !== null ? 'SCAN_REJECTED' : code.kind === 'QR' ? 'SCAN_ACCEPTED' : 'MANUAL_LOOKUP';
  const details: ScanDetails =
    refusal === null
      ? code
      : {
          ...code,
          error: {
            code: refusal.code,
            detail: refusal.detail ?? '',
            meta: refusal.meta ?? {},
          },
        };

  const eventId = uuidv7(now.getTime());
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, package_id, event_type, actor_user_id,
       actor_role, lab_site_id, device_id, client_recorded_at, client_seq, server_received_at,
       clock_skew_flag, details, created_by_user_id)
    VALUES (${eventId}::uuid, ${booking.id}::uuid, ${booking.customer_org_id}::uuid,
            ${booking.lab_org_id}::uuid, ${pkg?.id ?? null}::uuid,
            ${type}::custody_event_type, ${actor.userId}::uuid, 'LAB_MAKER'::role_code,
            ${input.siteId}::uuid, ${input.deviceId}, ${input.clientRecordedAt},
            ${input.clientSeq}, ${now}, ${skew}, ${JSON.stringify(details)}::jsonb,
            ${actor.userId}::uuid)
    ON CONFLICT (device_id, client_seq)
      WHERE device_id IS NOT NULL AND client_seq IS NOT NULL DO NOTHING
    RETURNING id::text AS id`;
  if (inserted.length === 0) {
    // Another request recorded this device's scan between the look-up and the insert.
    const raced = await findDeviceScan(tx, input);
    if (raced === null) throw reusedPair();
    return replay(tx, actor, input, code, raced);
  }
  if (refusal !== null) return { ok: false, error: refusal };
  return {
    ok: true,
    view: await viewOf(tx, actor, booking.id, pkg?.id ?? null, {
      id: eventId,
      type: type as 'SCAN_ACCEPTED' | 'MANUAL_LOOKUP',
      serverReceivedAt: now,
      clockSkewFlag: skew,
    }),
  };
}

/**
 * The public name and address of the site a booking belongs to, for `QR_WRONG_SITE` when the
 * QR is another lab's (BR-043, EC-27). Run it as the system, after a correctly signed QR named
 * the booking; it reveals nothing else about the booking.
 */
export async function intendedSiteOfBooking(
  tx: Prisma.TransactionClient,
  bookingNo: string,
): Promise<{ name: string; addressLine: string; city: string } | null> {
  const rows = await tx.$queryRaw<{ name: string; address_line: string; city: string }[]>`
    SELECT s.name, concat_ws(', ', s.address->>'line1', s.address->>'line2') AS address_line,
           coalesce(s.address->>'city', '') AS city
      FROM booking b JOIN lab_site s ON s.id = b.lab_site_id
     WHERE b.booking_no = ${bookingNo}`;
  const row = rows[0];
  return row === undefined
    ? null
    : { name: row.name, addressLine: row.address_line, city: row.city };
}

/** `QR_WRONG_SITE` with the booking's site, as the contract's `CustodyIntendedSite`. */
export function wrongSiteError(intendedSite: {
  name: string;
  addressLine: string;
  city: string;
}): BookingError {
  return new BookingError('QR_WRONG_SITE', {
    detail: 'This sample belongs to another lab site.',
    meta: { intendedSite },
  });
}

// --------------------------------------------------------------------------- resolution

type Resolved =
  | { kind: 'found'; booking: BookingRow; pkg: PackageRow | null }
  | { kind: 'invalid'; error: BookingError }
  | { kind: 'other-lab'; bookingNo: string };

async function resolveCode(
  tx: Prisma.TransactionClient,
  deps: { signer: QrMacSigner },
  input: CustodyScanInput,
  now: Date,
): Promise<Resolved> {
  if (input.shortCode !== undefined) {
    const rows = await tx.$queryRaw<PackageRow[]>`
      SELECT id::text AS id, booking_id::text AS booking_id, seq_no, total_packages,
             label_version, is_top_up, status::text AS status
        FROM package WHERE short_code = ${input.shortCode.trim().toUpperCase()}`;
    const pkg = rows[0];
    if (pkg === undefined) throw notFound('No package has this short code.');
    const booking = await bookingBy(tx, { id: pkg.booking_id });
    if (booking === null) throw notFound('No package has this short code.');
    return { kind: 'found', booking, pkg };
  }

  const parsed = parseQrPayload(input.payload ?? '');
  if (parsed === null) {
    return {
      kind: 'invalid',
      error: new BookingError('VALIDATION_FAILED', {
        detail: 'The code is not a LabConnect QR code.',
        errors: [{ path: 'payload', code: 'INVALID_FORMAT', message: 'Not a LabConnect QR code.' }],
      }),
    };
  }
  if (!(await verifyQrSignature(tx, deps.signer, parsed, now))) {
    return {
      kind: 'invalid',
      error: new BookingError('QR_INVALID_SIGNATURE', {
        detail: 'The QR code could not be verified.',
      }),
    };
  }
  const booking = await bookingBy(tx, { bookingNo: parsed.bookingNo });
  if (booking === null) return { kind: 'other-lab', bookingNo: parsed.bookingNo };
  if (parsed.kind === 'BOOKING') return { kind: 'found', booking, pkg: null };
  const rows = await tx.$queryRaw<PackageRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, seq_no, total_packages,
           label_version, is_top_up, status::text AS status
      FROM package
     WHERE booking_id = ${booking.id}::uuid AND seq_no = ${parsed.seqNo}
       AND label_version = ${parsed.labelVersion}`;
  const pkg = rows[0];
  if (pkg === undefined) throw notFound('No such package of this booking.');
  return { kind: 'found', booking, pkg };
}

async function bookingBy(
  tx: Prisma.TransactionClient,
  key: { id: string } | { bookingNo: string },
): Promise<BookingRow | null> {
  const rows =
    'id' in key
      ? await tx.$queryRaw<BookingRow[]>`
          SELECT id::text AS id, booking_no, status::text AS status,
                 lab_site_id::text AS lab_site_id, customer_org_id::text AS customer_org_id,
                 lab_org_id::text AS lab_org_id
            FROM booking WHERE id = ${key.id}::uuid`
      : await tx.$queryRaw<BookingRow[]>`
          SELECT id::text AS id, booking_no, status::text AS status,
                 lab_site_id::text AS lab_site_id, customer_org_id::text AS customer_org_id,
                 lab_org_id::text AS lab_org_id
            FROM booking WHERE booking_no = ${key.bookingNo}`;
  return rows[0] ?? null;
}

/**
 * Why a scan of a booking the caller's lab can see is refused, in the contract's order: another
 * site (BR-043), a state that takes no receipt, a voided label, a package already received
 * (BR-044). `null` when the scan is accepted.
 */
async function refusalFor(
  tx: Prisma.TransactionClient,
  booking: BookingRow,
  pkg: PackageRow | null,
  siteId: string,
): Promise<BookingError | null> {
  if (booking.lab_site_id !== siteId) {
    const site = await tx.$queryRaw<{ name: string; address_line: string; city: string }[]>`
      SELECT name, concat_ws(', ', address->>'line1', address->>'line2') AS address_line,
             coalesce(address->>'city', '') AS city
        FROM lab_site WHERE id = ${booking.lab_site_id}::uuid`;
    const row = site[0];
    return wrongSiteError({
      name: row?.name ?? '',
      addressLine: row?.address_line ?? '',
      city: row?.city ?? '',
    });
  }
  if (!(await takesReceipt(tx, booking))) {
    return new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'This booking is not waiting for a sample.',
      meta: { currentState: booking.status },
    });
  }
  if (pkg?.status === 'VOIDED') {
    return new BookingError('PACKAGE_VOIDED', {
      detail: 'This label was replaced by a newer one.',
    });
  }
  // RECEIVED, or already in a receipt record (a held sample's packages, while the customer's
  // replacement is awaited): it cannot be received again (BR-044).
  if (pkg !== null && (pkg.status === 'RECEIVED' || (await inReceipt(tx, pkg.id)))) {
    return new BookingError('PACKAGE_ALREADY_RECEIVED', {
      detail: 'This package was already received.',
    });
  }
  return null;
}

async function inReceipt(tx: Prisma.TransactionClient, packageId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM receipt_package WHERE package_id = ${packageId}::uuid) AS found`;
  return rows[0]?.found === true;
}

/**
 * `HANDOVER_SET`, or `ON_HOLD` after the customer chose to replace the sample (the hold case is
 * decided `REPLACE` and no replacement receipt was submitted yet).
 */
export async function takesReceipt(
  tx: Prisma.TransactionClient,
  booking: { id: string; status: BookingStatus },
): Promise<boolean> {
  if (!RECEIVING_STATES.includes(booking.status)) return false;
  if (booking.status === 'HANDOVER_SET') return true;
  return (await replacementHoldCaseId(tx, booking.id)) !== null;
}

/** The hold case waiting for a replacement sample (decided `REPLACE`, not closed), or `null`. */
export async function replacementHoldCaseId(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM hold_case
     WHERE booking_id = ${bookingId}::uuid AND customer_decision = 'REPLACE'
       AND status = 'DECIDED'
     ORDER BY created_at DESC LIMIT 1`;
  return rows[0]?.id ?? null;
}

// --------------------------------------------------------------------------- repeats

async function findDeviceScan(
  tx: Prisma.TransactionClient,
  input: CustodyScanInput,
): Promise<EventRow | null> {
  const rows = await tx.$queryRaw<EventRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, package_id::text AS package_id,
           lab_site_id::text AS lab_site_id, event_type::text AS event_type,
           client_recorded_at, server_received_at, clock_skew_flag, details
      FROM custody_event
     WHERE device_id = ${input.deviceId} AND client_seq = ${input.clientSeq}`;
  return rows[0] ?? null;
}

const reusedPair = () =>
  new BookingError('IDEMPOTENCY_KEY_REUSED', {
    detail: 'This device already sent another scan with this sequence number.',
  });

async function replay(
  tx: Prisma.TransactionClient,
  actor: CurrentActor,
  input: CustodyScanInput,
  code: ScanDetails,
  event: EventRow,
): Promise<CustodyScanOutcome> {
  const same =
    event.details?.digest === code.digest &&
    event.details.kind === code.kind &&
    event.lab_site_id === input.siteId &&
    event.client_recorded_at?.getTime() === input.clientRecordedAt.getTime();
  if (!same) throw reusedPair();
  if (event.event_type === 'SCAN_REJECTED') {
    const recorded = event.details?.error;
    return {
      ok: false,
      error: new BookingError(
        (recorded?.code ?? 'VALIDATION_FAILED') as ConstructorParameters<typeof BookingError>[0],
        { detail: recorded?.detail ?? 'The scan was refused.', meta: recorded?.meta ?? {} },
      ),
    };
  }
  return {
    ok: true,
    view: await viewOf(tx, actor, event.booking_id, event.package_id, {
      id: event.id,
      type: event.event_type as 'SCAN_ACCEPTED' | 'MANUAL_LOOKUP',
      serverReceivedAt: event.server_received_at,
      clockSkewFlag: event.clock_skew_flag,
    }),
  };
}

// --------------------------------------------------------------------------- the answer

async function viewOf(
  tx: Prisma.TransactionClient,
  actor: CurrentActor,
  bookingId: string,
  packageId: string | null,
  scanEvent: CustodyScanView['scanEvent'],
): Promise<CustodyScanView> {
  const detail = await getBookingDetail(tx, actor, bookingId);
  const { common } = detail;
  const packages = await tx.$queryRaw<PackageRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, seq_no, total_packages,
           label_version, is_top_up, status::text AS status
      FROM package WHERE booking_id = ${bookingId}::uuid`;
  const pkg = packageId === null ? null : (packages.find((p) => p.id === packageId) ?? null);
  return {
    scanEvent,
    booking: {
      id: common.id,
      bookingNo: common.bookingNo,
      status: common.status,
      labSiteId: detail.refs.labSiteId,
      dropDeadlineAt: common.dropDeadlineAt,
      lockVersion: common.lockVersion,
    },
    package:
      pkg === null
        ? null
        : {
            id: pkg.id,
            seqNo: pkg.seq_no,
            total: pkg.total_packages,
            labelVersion: pkg.label_version,
            isTopUp: pkg.is_top_up,
            status: pkg.status,
          },
    trf: {
      trfVersionNo: common.trf.versionNo,
      itemName: common.itemName,
      batchNo: common.batchNo,
      conformityRequired: common.trf.conformityRequired,
      decisionRule: common.trf.decisionRule,
      lines: common.lines.map((line) => ({
        id: line.id,
        lineNo: line.lineNo,
        parameter: { code: line.snapshot.parameter.code, name: line.snapshot.parameter.name },
        method:
          line.snapshot.method === null
            ? null
            : { code: line.snapshot.method.code, name: line.snapshot.method.name },
        sampleQty: line.requiredSampleQty ?? line.snapshot.sampleQty,
        sampleUnit: { code: line.snapshot.sampleUnit.code, name: line.snapshot.sampleUnit.name },
        status: line.status,
      })),
    },
    expectedPackageCount: common.declaredPackageCount,
    scannedPackages: await identifiedPackages(tx, bookingId),
  };
}

/**
 * Sequence numbers of the booking's current packages that were identified at the counter (an
 * accepted scan or a manual lookup) and are not in any receipt record yet, ascending.
 */
async function identifiedPackages(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<number[]> {
  const rows = await tx.$queryRaw<{ seq_no: number }[]>`
    SELECT DISTINCT p.seq_no
      FROM package p
     WHERE p.booking_id = ${bookingId}::uuid AND p.status = 'ISSUED'
       AND EXISTS (SELECT 1 FROM custody_event e
                    WHERE e.package_id = p.id
                      AND e.event_type IN ('SCAN_ACCEPTED', 'MANUAL_LOOKUP'))
       AND NOT EXISTS (SELECT 1 FROM receipt_package r WHERE r.package_id = p.id)
     ORDER BY p.seq_no`;
  return rows.map((row) => row.seq_no);
}
