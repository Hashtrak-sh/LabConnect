import { randomBytes } from 'node:crypto';
import { type ConformityResult, type Prisma, uuidv7 } from '@labconnect/database';
import type { BookingStatus, TransitionId } from '@labconnect/shared';
import { bookingAggregate } from '../booking/default-effects.js';
import { BookingError } from '../booking/errors.js';
import { differentFromMakerGuard } from '../booking/guards.js';
import type { TransitionRegistry } from '../booking/registry.js';
import { addMinutes } from '../booking/status-columns.js';
import type { EffectContext, TransitionContext } from '../booking/types.js';
import { type QrMacSigner, activeQrKey, crockfordBase32 } from '../custody/qr.js';
import { parseQrPayload, verifyQrSignature } from '../custody/qr-verify.js';
import { APPROVAL_SLA_DAYS_KEY } from '../custody/receipts.js';
import { AUDIT_ACTIONS, type AuditActor, type AuditService } from '../platform/audit.js';
import type { Clock } from '../platform/clock.js';
import { configParsers } from '../platform/config-parameters.js';

/**
 * Reports (I5-LAB-04, FILES_AND_REPORTS.md section 3, BOOKING_STATE_MACHINE.md T-19 to T-21):
 *
 * - `createReportVersion` (no transition): the Maker's DRAFT, bound to a RECEIVED package of the
 *   booking by its QR (BR-063, a `REPORT_BOUND` custody event), with the uploaded original.
 * - T-19 `SubmitReport` (the version's Maker): IN_REVIEW with a verification code and the
 *   signing key; the worker's stamp job then makes the stamped copy (ADR-014).
 * - T-20 `ReturnReport` (Checker ≠ Maker): RETURNED with the comments; a new DRAFT follows.
 * - T-21 `PublishReport` (Checker ≠ Maker, step-up checked by the route): RELEASED, once the
 *   stamped copy exists; a previously released version is SUPERSEDED.
 *
 * Not built yet (TASK_TRACKER, "Still to do after the journey"): amendments (a version after a
 * release), share links and break-glass. A version is created only while the booking is
 * UNDER_TEST, so an amendment is refused by the state check.
 */

export interface ParameterResultInput {
  bookingLineId: string;
  conformity: ConformityResult;
}

export interface ReportVersionCreateInput {
  fileId: string;
  reportNo?: string;
  ulrNo?: string | null;
  issueDate: string;
  bindPackagePayload: string;
  parameterResults?: readonly ParameterResultInput[];
  amendmentReason?: string;
}

export interface ReportDeps {
  clock: Clock;
  signer: QrMacSigner;
  audit: AuditService;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (path: string, message: string, detail = 'Some fields are missing or not valid.') =>
  new BookingError('VALIDATION_FAILED', {
    detail,
    errors: [{ path, code: 'INVALID_VALUE', message }],
  });

/** 80 random bits as 16 Crockford base32 characters (FILES_AND_REPORTS.md section 3, step 1). */
export function newVerificationCode(): string {
  return crockfordBase32(randomBytes(10));
}

// --------------------------------------------------------------------------- create

interface LockedBooking {
  id: string;
  status: BookingStatus;
  frozen_at: Date | null;
  customer_org_id: string;
  lab_org_id: string;
  lab_site_id: string;
}

/**
 * `createReportVersion`. Call it after the API has shown that the actor is a Maker of the
 * booking's site (`getBookingDetail` as the lab). Returns the new version's id.
 */
export async function createReportVersion(
  tx: Prisma.TransactionClient,
  deps: ReportDeps,
  input: {
    bookingId: string;
    actor: AuditActor;
    body: ReportVersionCreateInput;
    requestId?: string;
  },
): Promise<string> {
  const { body } = input;
  const now = deps.clock.now();
  const rows = await tx.$queryRaw<LockedBooking[]>`
    SELECT id::text AS id, status::text AS status, frozen_at,
           customer_org_id::text AS customer_org_id, lab_org_id::text AS lab_org_id,
           lab_site_id::text AS lab_site_id
      FROM booking WHERE id = ${input.bookingId}::uuid FOR UPDATE`;
  const booking = rows[0];
  if (booking === undefined) throw new BookingError('NOT_FOUND', { detail: 'No such booking.' });
  if (booking.status !== 'UNDER_TEST') {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'A report version is made while the sample is under test.',
      meta: { currentState: booking.status },
    });
  }
  if (booking.frozen_at !== null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The booking is frozen.',
      meta: { currentState: booking.status, frozen: true },
    });
  }
  if (body.amendmentReason !== undefined) {
    throw invalid('amendmentReason', 'Only an amendment of a released report has a reason.');
  }
  if (!DATE.test(body.issueDate) || Number.isNaN(Date.parse(`${body.issueDate}T00:00:00Z`))) {
    throw invalid('issueDate', 'A date, YYYY-MM-DD.');
  }

  const report = await tx.report.findUnique({ where: { bookingId: booking.id } });
  const open = await tx.reportVersion.count({
    where: { bookingId: booking.id, status: { in: ['DRAFT', 'IN_REVIEW'] } },
  });
  if (open > 0) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'A version of this report is already a draft or in review.',
      meta: { currentState: booking.status },
    });
  }

  const reportNo = body.reportNo?.trim() ?? report?.reportNo ?? null;
  if (reportNo === null || reportNo === '') throw invalid('reportNo', "The lab's report number.");
  const ulrNo = body.ulrNo === undefined ? (report?.ulrNo ?? null) : body.ulrNo?.trim() || null;
  const sameNo = await tx.report.findFirst({
    where: { labSiteId: booking.lab_site_id, reportNo, NOT: { bookingId: booking.id } },
    select: { id: true },
  });
  if (sameNo !== null) throw invalid('reportNo', 'This report number is already used at the site.');
  if (ulrNo !== null) {
    // The ULR is unique on the platform (BR-062). RLS shows this lab's reports only, so another
    // lab's ULR is caught by the unique index when the report row is written (`ulrTaken`).
    const sameUlr = await tx.report.findFirst({
      where: { ulrNo, NOT: { bookingId: booking.id } },
      select: { id: true },
    });
    if (sameUlr !== null) {
      throw new BookingError('ULR_NOT_UNIQUE', { detail: 'This ULR is already used.' });
    }
  }

  const file = await checkOriginal(tx, booking, body.fileId);
  const pkg = await checkBindPackage(tx, deps, booking.id, body.bindPackagePayload, now);
  const results = await checkParameters(tx, booking.id, body.parameterResults ?? []);

  const actorUserId = input.actor.userId;
  const keys = {
    bookingId: booking.id,
    customerOrgId: booking.customer_org_id,
    labOrgId: booking.lab_org_id,
  };
  let reportId: string;
  if (report === null) {
    reportId = uuidv7(now.getTime());
    await ulrTaken(
      tx.report.create({
        data: {
          id: reportId,
          ...keys,
          labSiteId: booking.lab_site_id,
          reportNo,
          ulrNo,
          createdByUserId: actorUserId,
        },
      }),
    );
  } else {
    reportId = report.id;
    if (report.reportNo !== reportNo || report.ulrNo !== ulrNo) {
      await ulrTaken(
        tx.report.update({
          where: { id: report.id },
          data: { reportNo, ulrNo, updatedAt: now, lockVersion: { increment: 1 } },
        }),
      );
    }
  }
  const versions = await tx.reportVersion.aggregate({
    where: { reportId },
    _max: { versionNo: true },
  });
  const versionId = uuidv7(now.getTime());
  const bindEventId = uuidv7(now.getTime());
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, package_id, event_type, actor_user_id,
       actor_role, lab_site_id, server_received_at, details, created_by_user_id)
    VALUES (${bindEventId}::uuid, ${booking.id}::uuid, ${booking.customer_org_id}::uuid,
            ${booking.lab_org_id}::uuid, ${pkg.id}::uuid, 'REPORT_BOUND', ${actorUserId}::uuid,
            'LAB_MAKER', ${booking.lab_site_id}::uuid, ${now},
            ${JSON.stringify({ reportVersionId: versionId })}::jsonb, ${actorUserId}::uuid)`;
  await tx.reportVersion.create({
    data: {
      id: versionId,
      ...keys,
      reportId,
      versionNo: (versions._max.versionNo ?? 0) + 1,
      status: 'DRAFT',
      issueDate: new Date(`${body.issueDate}T00:00:00Z`),
      originalFileId: file.id,
      originalSha256: file.sha256,
      boundPackageId: pkg.id,
      bindEventId,
      makerUserId: actorUserId,
      createdByUserId: actorUserId,
    },
  });
  for (const result of results) {
    await tx.reportParameterResult.create({
      data: {
        id: uuidv7(now.getTime()),
        ...keys,
        reportVersionId: versionId,
        bookingLineId: result.bookingLineId,
        conformity: result.conformity,
        createdByUserId: actorUserId,
      },
    });
  }
  await deps.audit.record(tx, {
    actor: input.actor,
    action: AUDIT_ACTIONS.REPORT_VERSION_CREATE,
    entityType: 'report_version',
    entityId: versionId,
    after: { bookingId: booking.id, versionNo: (versions._max.versionNo ?? 0) + 1 },
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  });
  return versionId;
}

/** A unique violation on `report.ulr_no` is `409 ULR_NOT_UNIQUE` (BR-062). */
async function ulrTaken<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const { code, meta } = error as { code?: unknown; meta?: unknown };
    if (code === 'P2002' && JSON.stringify(meta ?? {}).includes('ulr')) {
      throw new BookingError('ULR_NOT_UNIQUE', { detail: 'This ULR is already used.' });
    }
    throw error;
  }
}

/** A `CLEAN` report original uploaded by the lab for this booking, in no other version. */
async function checkOriginal(tx: Prisma.TransactionClient, booking: LockedBooking, fileId: string) {
  const row = await tx.fileObject.findUnique({
    where: { id: fileId },
    select: {
      id: true,
      purpose: true,
      scanStatus: true,
      sha256: true,
      ownerOrgId: true,
      customerOrgId: true,
    },
  });
  if (
    row === null ||
    row.purpose !== 'REPORT_ORIGINAL' ||
    row.ownerOrgId !== booking.lab_org_id ||
    row.customerOrgId !== booking.customer_org_id
  ) {
    throw invalid('fileId', 'A report PDF uploaded for this booking.');
  }
  const used = await tx.reportVersion.count({ where: { originalFileId: row.id } });
  if (used > 0) throw invalid('fileId', 'This file is already in another version.');
  if (row.scanStatus !== 'CLEAN' || row.sha256 === null) {
    throw new BookingError('FILE_NOT_CLEAN', {
      detail: 'The report has not passed its checks yet. Try again in a moment.',
      meta: { fileId },
    });
  }
  return { id: row.id, sha256: row.sha256 };
}

interface PackageRow {
  id: string;
  booking_id: string;
  status: string;
}

/** BR-063: the QR is genuine and names a RECEIVED package of this booking. */
async function checkBindPackage(
  tx: Prisma.TransactionClient,
  deps: Pick<ReportDeps, 'signer'>,
  bookingId: string,
  payload: string,
  now: Date,
): Promise<PackageRow> {
  const parsed = parseQrPayload(payload);
  if (parsed === null || parsed.kind !== 'PACKAGE') {
    throw invalid('bindPackagePayload', 'The QR of a package label.');
  }
  if (!(await verifyQrSignature(tx, deps.signer, parsed, now))) {
    throw new BookingError('QR_INVALID_SIGNATURE', { detail: 'This QR code is not genuine.' });
  }
  const rows = await tx.$queryRaw<PackageRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, status::text AS status
      FROM package WHERE qr_payload = ${payload.trim()}`;
  const pkg = rows[0];
  if (pkg === undefined || pkg.booking_id !== bookingId) {
    throw invalid('bindPackagePayload', 'A received package of this booking.');
  }
  if (pkg.status === 'VOIDED') {
    throw new BookingError('PACKAGE_VOIDED', {
      detail: 'This label was replaced by a newer one.',
      meta: { packageId: pkg.id },
    });
  }
  if (pkg.status !== 'RECEIVED') {
    throw invalid('bindPackagePayload', 'A received package of this booking.');
  }
  return pkg;
}

/** BR-061: each result names a different active line of the booking. */
async function checkParameters(
  tx: Prisma.TransactionClient,
  bookingId: string,
  results: readonly ParameterResultInput[],
): Promise<readonly ParameterResultInput[]> {
  const ids = results.map((result) => result.bookingLineId);
  if (new Set(ids).size !== ids.length) {
    throw invalid('parameterResults', 'A line is listed twice.');
  }
  if (ids.length === 0) return results;
  const lines = await tx.bookingLine.findMany({
    where: { id: { in: [...ids] }, bookingId },
    select: { id: true, status: true },
  });
  for (const id of ids) {
    const line = lines.find((row) => row.id === id);
    if (line === undefined || line.status === 'CANCELLED') {
      throw new BookingError('REPORT_PARAMETER_NOT_BOOKED', {
        detail: 'A result names a test that is not booked, or was cancelled.',
        meta: { bookingLineId: id },
      });
    }
  }
  return results;
}

// --------------------------------------------------------------------------- T-19, T-20, T-21

/** The input of T-19, T-20 and T-21: which version, and the version the caller read. */
export interface ReportVersionCommandInput {
  reportVersionId: string;
  expectedVersionLock: number;
}

interface VersionRow {
  id: string;
  booking_id: string;
  report_id: string;
  status: string;
  maker_user_id: string;
  lock_version: number;
  is_amendment: boolean;
  original_file_id: string | null;
  bound_package_id: string | null;
  stamped_file_id: string | null;
}

function commandOf(context: TransitionContext): ReportVersionCommandInput {
  const value = context.command.input?.version;
  if (value === undefined) throw new Error(`${context.transition.id} needs input.version.`);
  return value as ReportVersionCommandInput;
}

const EXPECTED_STATUS: Partial<Record<TransitionId, string>> = {
  'T-19': 'DRAFT',
  'T-20': 'IN_REVIEW',
  'T-21': 'IN_REVIEW',
};

async function versionOf(context: TransitionContext): Promise<VersionRow> {
  const { reportVersionId, expectedVersionLock } = commandOf(context);
  const rows = await context.tx.$queryRaw<VersionRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, report_id::text AS report_id,
           status::text AS status, maker_user_id::text AS maker_user_id, lock_version,
           is_amendment, original_file_id::text AS original_file_id,
           bound_package_id::text AS bound_package_id, stamped_file_id::text AS stamped_file_id
      FROM report_version WHERE id = ${reportVersionId}::uuid FOR UPDATE`;
  const version = rows[0];
  if (version === undefined || version.booking_id !== context.booking.id) {
    throw new BookingError('NOT_FOUND', { detail: 'No such report version.' });
  }
  if (version.status !== EXPECTED_STATUS[context.transition.id]) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: `The version is ${version.status}.`,
      meta: { currentState: context.booking.status, versionStatus: version.status },
    });
  }
  if (version.lock_version !== expectedVersionLock) {
    throw new BookingError('CONCURRENT_MODIFICATION', {
      detail: 'The report version changed since it was read.',
    });
  }
  return version;
}

/** T-19's guards: the Maker submits their own draft, and its references still hold. */
async function checkSubmission(context: TransitionContext): Promise<void> {
  const version = await versionOf(context);
  const actor = context.command.actor;
  if (actor.kind !== 'USER' || actor.userId !== version.maker_user_id) {
    throw new BookingError('FORBIDDEN', { detail: "Only the version's Maker submits it." });
  }
  const report = await context.tx.report.findUniqueOrThrow({
    where: { id: version.report_id },
    select: { reportNo: true },
  });
  if (report.reportNo === null) throw invalid('reportNo', "The lab's report number.");
  const file =
    version.original_file_id === null
      ? null
      : await context.tx.fileObject.findUnique({
          where: { id: version.original_file_id },
          select: { scanStatus: true },
        });
  if (file?.scanStatus !== 'CLEAN') {
    throw new BookingError('FILE_NOT_CLEAN', { detail: 'The report file is not available.' });
  }
  const pkg =
    version.bound_package_id === null
      ? null
      : await context.tx.package.findUnique({
          where: { id: version.bound_package_id },
          select: { status: true },
        });
  if (pkg?.status !== 'RECEIVED') {
    throw invalid('bindPackagePayload', 'The bound package is no longer a received package.');
  }
  const cancelled = await context.tx.$queryRaw<{ id: string }[]>`
    SELECT l.id::text AS id
      FROM report_parameter_result r JOIN booking_line l ON l.id = r.booking_line_id
     WHERE r.report_version_id = ${version.id}::uuid AND l.status = 'CANCELLED'`;
  if (cancelled.length > 0) {
    throw new BookingError('REPORT_PARAMETER_NOT_BOOKED', {
      detail: 'A result names a test that was cancelled since the draft was made.',
      meta: { bookingLineId: cancelled[0]?.id },
    });
  }
}

async function submitVersion(context: EffectContext): Promise<void> {
  const { tx, now, updated: booking } = context;
  const { reportVersionId } = commandOf(context);
  const key = await activeQrKey(tx, 'REPORT');
  await tx.reportVersion.update({
    where: { id: reportVersionId },
    data: {
      status: 'IN_REVIEW',
      submittedAt: now,
      verificationCode: newVerificationCode(),
      signingKeyId: key.keyId,
      updatedAt: now,
      lockVersion: { increment: 1 },
    },
  });
  // The Checker's approval SLA, as for a receipt (BR-048). Plain days until the lab calendar.
  const days = await context.services.config.get(
    tx,
    APPROVAL_SLA_DAYS_KEY,
    configParsers.positiveInteger,
  );
  await context.services.timers.schedule(tx, {
    type: 'REPORT_APPROVAL_REMINDER',
    aggregate: bookingAggregate(booking.id),
    dueAt: addMinutes(now, days * 24 * 60),
  });
}

async function returnVersion(context: EffectContext): Promise<void> {
  const { tx, now, command } = context;
  const { reportVersionId } = commandOf(context);
  if (command.actor.kind !== 'USER') throw new Error('A report is returned by a Checker.');
  // The comments are the lab's internal review: they go to the version only, never to the
  // status history, which the customer reads in the timeline.
  const comments = command.input?.comments as string | undefined;
  if (comments === undefined || comments.trim() === '') {
    throw invalid('comments', 'Why the report goes back to the Maker.');
  }
  await tx.reportVersion.update({
    where: { id: reportVersionId },
    data: {
      status: 'RETURNED',
      checkerUserId: command.actor.userId,
      decidedAt: now,
      reviewComments: comments.trim(),
      updatedAt: now,
      lockVersion: { increment: 1 },
    },
  });
}

async function publishVersion(context: EffectContext): Promise<void> {
  const { tx, now, command } = context;
  const { reportVersionId } = commandOf(context);
  const actor = command.actor;
  if (actor.kind !== 'USER') throw new Error('A report is published by a Checker.');
  const mfaAt = command.input?.checkerMfaAt;
  if (!(mfaAt instanceof Date)) throw new Error('T-21 needs input.checkerMfaAt (the step-up).');
  const version = await tx.reportVersion.findUniqueOrThrow({
    where: { id: reportVersionId },
    select: { reportId: true },
  });
  // The released version before this one, if any, is superseded first: one RELEASED per report.
  const previous = await tx.reportVersion.findFirst({
    where: { reportId: version.reportId, status: 'RELEASED' },
    select: { id: true },
  });
  if (previous !== null) {
    await tx.reportVersion.update({
      where: { id: previous.id },
      data: {
        status: 'SUPERSEDED',
        supersededByVersionId: reportVersionId,
        updatedAt: now,
        lockVersion: { increment: 1 },
      },
    });
  }
  await tx.reportVersion.update({
    where: { id: reportVersionId },
    data: {
      status: 'RELEASED',
      checkerUserId: actor.userId,
      checkerMfaAt: mfaAt,
      decidedAt: now,
      releasedAt: now,
      updatedAt: now,
      lockVersion: { increment: 1 },
    },
  });
  await tx.report.update({
    where: { id: version.reportId },
    data: {
      status: 'RELEASED',
      currentReleasedVersionId: reportVersionId,
      updatedAt: now,
      lockVersion: { increment: 1 },
    },
  });
  await context.services.audit.record(tx, {
    actor: {
      userId: actor.userId,
      role: actor.role,
      ...(actor.membershipId === undefined ? {} : { membershipId: actor.membershipId }),
    },
    action: AUDIT_ACTIONS.REPORT_PUBLISH,
    entityType: 'report_version',
    entityId: reportVersionId,
    before: { status: 'IN_REVIEW', supersedes: previous?.id ?? null },
    after: { status: 'RELEASED' },
    ...(command.requestContext?.requestId === undefined
      ? {}
      : { requestId: command.requestContext.requestId }),
  });
}

export function registerReportRules(registry: TransitionRegistry): TransitionRegistry {
  registry.addGuard('T-19', { name: 'reports.submission', run: checkSubmission });
  registry.addEffect('T-19', { name: 'reports.submit-version', run: submitVersion });

  const decide: readonly TransitionId[] = ['T-20', 'T-21'];
  registry.addGuard(decide, {
    name: 'reports.version-in-review',
    async run(context) {
      await versionOf(context);
    },
  });
  registry.addGuard(
    decide,
    differentFromMakerGuard('reports.checker-not-maker', async (context) => {
      const version = await versionOf(context);
      return version.maker_user_id;
    }),
  );
  registry.addGuard('T-21', {
    name: 'reports.stamped-copy-ready',
    async run(context) {
      const version = await versionOf(context);
      if (version.stamped_file_id === null) {
        throw new BookingError('INVALID_STATE_TRANSITION', {
          detail: 'The stamped copy is still being prepared. Try again in a moment.',
          meta: { currentState: context.booking.status, versionStatus: 'PREPARING' },
        });
      }
    },
  });
  registry.addEffect('T-20', { name: 'reports.return-version', run: returnVersion });
  registry.addEffect('T-21', { name: 'reports.publish-version', run: publishVersion });
  return registry;
}
