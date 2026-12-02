import type { HoldDecision, IntakeOutcome, Prisma } from '@labconnect/database';

/** An intake as both parties of the booking read it (`Intake`). */
export interface IntakeView {
  id: string;
  bookingId: string;
  versionNo: number;
  receivedAt: Date;
  receivedByUserId: string;
  slipRefSeen: string | null;
  observedBatchNo: string | null;
  actualSampleCount: number;
  sealIntact: boolean;
  quantitySufficient: boolean;
  containerCorrect: boolean;
  labelLegible: boolean;
  conditionOk: boolean;
  temperatureReading: string | null;
  outcome: IntakeOutcome;
  reason: { code: string; name: string } | null;
  deviationNotes: string | null;
  consentDueAt: Date | null;
  consentDecision: HoldDecision | null;
  consentAt: Date | null;
  escalatedAt: Date | null;
  photoFileIds: string[];
  createdAt: Date;
}

const INCLUDE = {
  reasonNode: { select: { code: true, name: true } },
} satisfies Prisma.IntakeInclude;
type Row = Prisma.IntakeGetPayload<{ include: typeof INCLUDE }>;

async function toView(tx: Prisma.TransactionClient, row: Row): Promise<IntakeView> {
  const photos = await tx.$queryRaw<{ file_id: string }[]>`
    SELECT p.file_id::text AS file_id
      FROM custody_event_photo p JOIN custody_event e ON e.id = p.custody_event_id
     WHERE e.booking_id = ${row.bookingId}::uuid AND e.details->>'intakeId' = ${row.id}
     ORDER BY p.created_at, p.id`;
  return {
    id: row.id,
    bookingId: row.bookingId,
    versionNo: row.versionNo,
    receivedAt: row.receivedAt,
    receivedByUserId: row.receivedByUserId,
    slipRefSeen: row.slipRefSeen,
    observedBatchNo: row.observedBatchNo,
    actualSampleCount: row.actualSampleCount,
    sealIntact: row.sealIntact,
    quantitySufficient: row.quantitySufficient,
    containerCorrect: row.containerCorrect,
    labelLegible: row.labelLegible,
    conditionOk: row.conditionOk,
    temperatureReading: row.temperatureReading,
    outcome: row.outcome,
    reason: row.reasonNode,
    deviationNotes: row.deviationNotes,
    consentDueAt: row.consentDueAt,
    consentDecision: row.consentDecision,
    consentAt: row.consentAt,
    escalatedAt: row.escalatedAt,
    photoFileIds: photos.map((photo) => photo.file_id),
    createdAt: row.createdAt,
  };
}

/**
 * The intakes of a booking, newest first. Call it after the booking module has shown that the
 * actor may read the booking (`getBookingDetail`): RLS limits these rows to the booking's two
 * organisations, not to a lab member's sites.
 */
export async function listBookingIntakes(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<IntakeView[]> {
  const rows = await tx.intake.findMany({
    where: { bookingId },
    include: INCLUDE,
    orderBy: { versionNo: 'desc' },
  });
  const views: IntakeView[] = [];
  for (const row of rows) views.push(await toView(tx, row));
  return views;
}

/** One intake by id, or `null`. Same visibility rule as `listBookingIntakes`. */
export async function getIntake(
  tx: Prisma.TransactionClient,
  intakeId: string,
): Promise<IntakeView | null> {
  const row = await tx.intake.findUnique({ where: { id: intakeId }, include: INCLUDE });
  return row === null ? null : toView(tx, row);
}

/** The intake a device already sent under `clientRequestId` (E31), or `null`. */
export async function intakeOfClientRequest(
  tx: Prisma.TransactionClient,
  bookingId: string,
  clientRequestId: string,
): Promise<IntakeView | null> {
  const row = await tx.intake.findFirst({
    where: { bookingId, clientRequestId },
    include: INCLUDE,
  });
  return row === null ? null : toView(tx, row);
}

/** The latest intake of a booking, or `null` (the booking detail's deviation). */
export async function latestBookingIntake(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<IntakeView | null> {
  const row = await tx.intake.findFirst({
    where: { bookingId },
    include: INCLUDE,
    orderBy: { versionNo: 'desc' },
  });
  return row === null ? null : toView(tx, row);
}
