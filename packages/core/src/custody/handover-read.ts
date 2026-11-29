import { uuidv7, type Prisma } from '@labconnect/database';
import type { RoleCode } from '@labconnect/shared';
import { activeQrKey, bookingQrPayload, type QrMacSigner } from './qr.js';

/** A package label as the handover shows it: the current label version, never a voided one. */
export interface HandoverPackageView {
  id: string;
  seqNo: number;
  totalPackages: number;
  isTopUp: boolean;
  shortCode: string;
  labelVersion: number;
  status: 'ISSUED' | 'RECEIVED' | 'MISSING';
  qrPayload: string;
}

interface PackageRow {
  id: string;
  seq_no: number;
  total_packages: number;
  is_top_up: boolean;
  short_code: string;
  label_version: number;
  status: 'ISSUED' | 'RECEIVED' | 'MISSING';
  qr_payload: string;
}

/**
 * The booking's current package labels (`BookingHandoverPackage`): for each package number the
 * highest label version, voided labels left out (a reprint voids the earlier version, EC-26).
 * Run it in the caller's tenant context after the booking read has shown that the caller may see
 * the booking; row-level security limits it to the booking's two organisations.
 */
export async function listHandoverPackages(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<HandoverPackageView[]> {
  const rows = await tx.$queryRaw<PackageRow[]>`
    SELECT DISTINCT ON (seq_no, is_top_up)
           id::text AS id, seq_no, total_packages, is_top_up, short_code, label_version,
           status::text AS status, qr_payload
      FROM package
     WHERE booking_id = ${bookingId}::uuid AND status <> 'VOIDED'
     ORDER BY seq_no, is_top_up, label_version DESC`;
  return rows
    .sort((a, b) => Number(a.is_top_up) - Number(b.is_top_up) || a.seq_no - b.seq_no)
    .map((row) => ({
      id: row.id,
      seqNo: row.seq_no,
      totalPackages: row.total_packages,
      isTopUp: row.is_top_up,
      shortCode: row.short_code,
      labelVersion: row.label_version,
      status: row.status,
      qrPayload: row.qr_payload,
    }));
}

/**
 * The booking QR (`LC1.B...`), signed with the ACTIVE booking key. It is not stored: for one key it
 * is always the same, so it is computed on read.
 */
export async function bookingQrFor(
  tx: Prisma.TransactionClient,
  signer: QrMacSigner,
  bookingNo: string,
): Promise<string> {
  return bookingQrPayload(signer, await activeQrKey(tx, 'BOOKING'), bookingNo);
}

/**
 * Logs a print of the current labels (QR_AND_VERIFICATION.md section 2: every print is logged):
 * one `label_print` row per label and one `LABELS_PRINTED` custody event. Not a reprint: a reprint
 * voids a label and goes through `/packages/{id}/reprint-requests`. Run it in the caller's tenant
 * context, in the transaction that read the packages.
 */
export async function recordLabelPrint(
  tx: Prisma.TransactionClient,
  input: {
    booking: { id: string; customerOrgId: string; labOrgId: string; labSiteId: string };
    packages: readonly HandoverPackageView[];
    userId: string;
    role: RoleCode;
    party: 'CUSTOMER' | 'LAB';
    format: string;
    now: Date;
  },
): Promise<void> {
  const { booking } = input;
  for (const pkg of input.packages) {
    await tx.$executeRaw`
      INSERT INTO label_print
        (id, booking_id, customer_org_id, lab_org_id, package_id, label_version,
         printed_by_user_id, printed_by_party, is_reprint, created_by_user_id)
      VALUES (${uuidv7(input.now.getTime())}::uuid, ${booking.id}::uuid,
              ${booking.customerOrgId}::uuid, ${booking.labOrgId}::uuid, ${pkg.id}::uuid,
              ${pkg.labelVersion}, ${input.userId}::uuid, ${input.party}::party_type, false,
              ${input.userId}::uuid)`;
  }
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, event_type, actor_user_id, actor_role,
       lab_site_id, details, server_received_at, created_by_user_id)
    VALUES (${uuidv7(input.now.getTime())}::uuid, ${booking.id}::uuid,
            ${booking.customerOrgId}::uuid, ${booking.labOrgId}::uuid, 'LABELS_PRINTED',
            ${input.userId}::uuid, ${input.role}::role_code, ${booking.labSiteId}::uuid,
            ${JSON.stringify({ format: input.format, labels: input.packages.length })}::jsonb,
            ${input.now}, ${input.userId}::uuid)`;
}
