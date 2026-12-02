import {
  type HazardClass,
  type Prisma,
  type RetentionPreference,
  uuidv7,
} from '@labconnect/database';
import type { RoleCode, SampleStatus } from '@labconnect/shared';

/** One sample as the customer describes it (C-01). */
export interface SampleInput {
  itemName: string;
  materialGrade: string | null;
  batchNo: string;
  quantityText: string;
  container: string | null;
  hazardClass: HazardClass;
  retentionPreference: RetentionPreference;
}

export interface BookingSampleView extends SampleInput {
  id: string;
  seqNo: number;
  /** Printed on the slip: `<booking number>-S<n>`. */
  sampleRef: string;
  labSampleId: string | null;
  condition: string | null;
  status: SampleStatus;
  receivedAt: Date | null;
}

/** Writes a request's samples, in order; the booking is REQUESTED (`trg_sample_guard`). */
export async function writeSamples(
  tx: Prisma.TransactionClient,
  booking: { id: string; bookingNo: string; customerOrgId: string; labOrgId: string },
  samples: readonly SampleInput[],
  userId: string,
): Promise<void> {
  await tx.sample.deleteMany({ where: { bookingId: booking.id } });
  await tx.sample.createMany({
    data: samples.map((sample, index) => ({
      id: uuidv7(),
      bookingId: booking.id,
      customerOrgId: booking.customerOrgId,
      labOrgId: booking.labOrgId,
      seqNo: index + 1,
      sampleRef: `${booking.bookingNo}-S${String(index + 1)}`,
      ...sample,
      createdByUserId: userId,
    })),
  });
}

/** The booking's samples in order. Call it after the booking read has shown the caller may see it. */
export async function listBookingSamples(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<BookingSampleView[]> {
  const rows = await tx.sample.findMany({ where: { bookingId }, orderBy: { seqNo: 'asc' } });
  return rows.map((row) => ({
    id: row.id,
    seqNo: row.seqNo,
    sampleRef: row.sampleRef,
    itemName: row.itemName,
    materialGrade: row.materialGrade,
    batchNo: row.batchNo,
    quantityText: row.quantityText,
    container: row.container,
    hazardClass: row.hazardClass,
    retentionPreference: row.retentionPreference,
    labSampleId: row.labSampleId,
    condition: row.condition,
    status: row.status,
    receivedAt: row.receivedAt,
  }));
}

/** Logs a print of the sample slips as a `SLIPS_PRINTED` custody event (G-05). */
export async function recordSlipPrint(
  tx: Prisma.TransactionClient,
  input: {
    booking: { id: string; customerOrgId: string; labOrgId: string; labSiteId: string };
    slips: number;
    userId: string;
    role: RoleCode;
    format: string;
    now: Date;
  },
): Promise<void> {
  const { booking } = input;
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, event_type, actor_user_id, actor_role,
       lab_site_id, details, server_received_at, created_by_user_id)
    VALUES (${uuidv7(input.now.getTime())}::uuid, ${booking.id}::uuid,
            ${booking.customerOrgId}::uuid, ${booking.labOrgId}::uuid, 'SLIPS_PRINTED',
            ${input.userId}::uuid, ${input.role}::role_code, ${booking.labSiteId}::uuid,
            ${JSON.stringify({ format: input.format, slips: input.slips })}::jsonb,
            ${input.now}, ${input.userId}::uuid)`;
}
