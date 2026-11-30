import { Prisma, uuidv7 } from '@labconnect/database';
import type { TransitionId } from '@labconnect/shared';
import { bookingAggregate } from '../booking/default-effects.js';
import { BookingError } from '../booking/errors.js';
import { differentFromMakerGuard } from '../booking/guards.js';
import type { TransitionRegistry } from '../booking/registry.js';
import { addMinutes } from '../booking/status-columns.js';
import type { EffectContext, TransitionContext } from '../booking/types.js';
import type { CurrentActor } from '../identity/actor.js';
import { configParsers } from '../platform/config-parameters.js';
import { replacementHoldCaseId } from './scan.js';

/**
 * Receipt at the lab counter (BOOKING_STATE_MACHINE.md T-13 to T-17 and T-28, I5-LAB-01): the
 * custody module's guards and effects on the booking engine, and the receipt reads.
 *
 * - T-13 `SubmitReceipt` / T-17 `SubmitReplacementReceipt` (Maker): a new `receipt_record` with
 *   its packages, photos and a `RECEIPT_SUBMITTED` custody event; `RECEIPT_APPROVAL_REMINDER`.
 * - T-14 `ApproveReceipt` (Checker ≠ Maker): `APPROVED` with the lab sample id; the packages are
 *   RECEIVED; `retain_until` (BR-049); `RECEIPT_APPROVED`.
 * - T-15 `ConfirmDiscrepancy` (Checker ≠ Maker): `HOLD_CONFIRMED`; a `hold_case` due in 24 h
 *   (BR-046); `RECEIPT_ON_HOLD`. The `HOLD_DECISION_DUE` timer is a default effect.
 * - T-28 `RejectSample` (Checker ≠ Maker): `REJECTED_UNFIT`; `SAMPLE_REJECTED`. The engine writes
 *   the cancellation columns and the lab-decision rules release the slot. The refund (BR-076)
 *   waits for the refunds work, as T-12's does.
 * - T-16 `CustomerProceed`: the hold case is decided `PROCEED`, the held packages are RECEIVED
 *   under the held record's lab sample id, `retain_until` counts from the decision.
 *
 * A decided record is frozen by the database (C-52) and its checker can never be its maker (C-01);
 * the guards give the catalogued errors before anything is written.
 */

export const HOLD_DECISION_MINUTES_KEY = 'handover.hold_decision_minutes';
export const APPROVAL_SLA_DAYS_KEY = 'lab.approval_sla_business_days';
/** EC-50's tolerance, also for a receipt time a little ahead of the server clock. */
const FUTURE_TOLERANCE_MS = 15 * 60 * 1000;

export interface ReceiptPackageInput {
  packageId: string;
  scanEventId: string;
  condition?: string;
  notes?: string;
}

/** The Maker's receipt (`ReceiptSubmit`), with the record id the caller chose. */
export interface ReceiptSubmitInput {
  receiptRecordId: string;
  receivedAt: Date;
  actualPackageCount: number;
  condition: string;
  itemMatches: boolean;
  batchMatches: boolean;
  quantitySufficient: boolean;
  sealIntact: boolean;
  observedBatchNo: string | null;
  discrepancyFlag: boolean;
  discrepancyNotes: string | null;
  packages: readonly ReceiptPackageInput[];
  photoFileIds: readonly string[];
}

/** The input of T-14, T-15 and T-28: which record, and the version the Checker read. */
export interface ReceiptDecisionInput {
  receiptRecordId: string;
  expectedRecordVersion: number;
}

const invalid = (path: string, message: string, detail = 'Some fields are missing or not valid.') =>
  new BookingError('VALIDATION_FAILED', {
    detail,
    errors: [{ path, code: 'INVALID_VALUE', message }],
  });

function inputOf(context: TransitionContext, key: string): unknown {
  const value = context.command.input?.[key];
  if (value === undefined) throw new Error(`${context.transition.id} needs input.${key}.`);
  return value;
}

/** The node id of an active code of a taxonomy, or `null`. */
export async function activeNodeId(
  tx: Prisma.TransactionClient,
  taxonomy: 'SAMPLE_CONDITION' | 'HOLD_REASON' | 'CANCELLATION_REASON',
  code: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT n.id::text AS id
      FROM md_node n JOIN md_taxonomy t ON t.id = n.taxonomy_id
     WHERE t.code = ${taxonomy} AND n.code = ${code} AND n.status = 'ACTIVE'`);
  return rows[0]?.id ?? null;
}

// --------------------------------------------------------------------------- T-13, T-17

interface PackageCheckRow {
  id: string;
  booking_id: string;
  status: string;
  in_receipt: boolean;
}

interface ScanCheckRow {
  id: string;
  booking_id: string;
  package_id: string | null;
  event_type: string;
  lab_site_id: string | null;
  server_received_at: Date;
}

async function checkSubmission(context: TransitionContext): Promise<void> {
  const { tx, booking, now } = context;
  const receipt = inputOf(context, 'receipt') as ReceiptSubmitInput;

  const pending = await tx.receiptRecord.count({
    where: { bookingId: booking.id, decision: null },
  });
  if (pending > 0) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'A receipt of this booking is already waiting for a decision.',
      meta: { currentState: booking.status },
    });
  }
  if (context.transition.id === 'T-17' && (await replacementHoldCaseId(tx, booking.id)) === null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The customer has not chosen to replace the sample.',
      meta: { currentState: booking.status },
    });
  }

  if (receipt.receivedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
    throw invalid('receivedAt', 'The receipt time is in the future.');
  }
  if ((await activeNodeId(tx, 'SAMPLE_CONDITION', receipt.condition)) === null) {
    throw invalid('condition', 'An active sample condition code.');
  }
  for (const [index, item] of receipt.packages.entries()) {
    if (
      item.condition !== undefined &&
      (await activeNodeId(tx, 'SAMPLE_CONDITION', item.condition)) === null
    ) {
      throw invalid(`packages[${String(index)}].condition`, 'An active sample condition code.');
    }
  }
  if (
    receipt.discrepancyFlag &&
    (receipt.discrepancyNotes === null || receipt.photoFileIds.length === 0)
  ) {
    throw invalid('discrepancyNotes', 'A discrepancy needs notes and at least one photo.');
  }
  const ids = receipt.packages.map((item) => item.packageId);
  if (ids.length === 0) throw invalid('packages', 'At least one package.');
  if (new Set(ids).size !== ids.length) throw invalid('packages', 'A package is listed twice.');

  const packages = await tx.$queryRaw<PackageCheckRow[]>`
    SELECT p.id::text AS id, p.booking_id::text AS booking_id, p.status::text AS status,
           EXISTS (SELECT 1 FROM receipt_package r WHERE r.package_id = p.id) AS in_receipt
      FROM package p WHERE p.id = ANY(${ids}::uuid[])`;
  const scans = await tx.$queryRaw<ScanCheckRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, package_id::text AS package_id,
           event_type::text AS event_type, lab_site_id::text AS lab_site_id, server_received_at
      FROM custody_event WHERE id = ANY(${receipt.packages.map((p) => p.scanEventId)}::uuid[])`;

  let manualLookup = false;
  for (const [index, item] of receipt.packages.entries()) {
    const path = `packages[${String(index)}]`;
    const pkg = packages.find((row) => row.id === item.packageId);
    if (pkg === undefined || pkg.booking_id !== booking.id) {
      throw invalid(`${path}.packageId`, 'A package of this booking.');
    }
    if (pkg.status === 'VOIDED') {
      throw new BookingError('PACKAGE_VOIDED', {
        detail: 'A listed label was replaced by a newer one.',
        meta: { packageId: pkg.id },
      });
    }
    if (pkg.status === 'RECEIVED' || pkg.in_receipt) {
      throw new BookingError('PACKAGE_ALREADY_RECEIVED', {
        detail: 'A listed package is already in a receipt.',
        meta: { packageId: pkg.id },
      });
    }
    const scan = scans.find((row) => row.id === item.scanEventId);
    if (
      scan === undefined ||
      scan.booking_id !== booking.id ||
      scan.package_id !== pkg.id ||
      scan.lab_site_id !== booking.labSiteId ||
      (scan.event_type !== 'SCAN_ACCEPTED' && scan.event_type !== 'MANUAL_LOOKUP')
    ) {
      throw invalid(`${path}.scanEventId`, 'An accepted scan of this package at this site.');
    }
    if (scan.event_type === 'MANUAL_LOOKUP') manualLookup = true;
  }
  if (!receipt.discrepancyFlag) {
    // Without a discrepancy, every package still to be received is handed over: a missing one is
    // a discrepancy (BR-045), and an unlisted package would otherwise stay ISSUED for ever.
    const open = await tx.$queryRaw<{ id: string }[]>`
      SELECT p.id::text AS id FROM package p
       WHERE p.booking_id = ${booking.id}::uuid AND p.status = 'ISSUED'
         AND NOT EXISTS (SELECT 1 FROM receipt_package r WHERE r.package_id = p.id)`;
    if (open.some((row) => !ids.includes(row.id))) {
      throw invalid('packages', 'List every package handed over, or flag a discrepancy.');
    }
  }
  if (manualLookup && receipt.photoFileIds.length === 0) {
    throw invalid('photoFileIds', 'A package identified by its short code needs a photo.');
  }
  await checkPhotos(context, receipt.photoFileIds);
}

/**
 * Each photo is a `CLEAN` receipt photo uploaded by the booking's lab for this booking's customer
 * (FILE_NOT_CLEAN while it is not), and is in no other receipt.
 */
async function checkPhotos(context: TransitionContext, fileIds: readonly string[]): Promise<void> {
  if (fileIds.length === 0) return;
  const rows = await context.tx.$queryRaw<
    {
      id: string;
      purpose: string;
      scan_status: string;
      owner_org_id: string | null;
      customer_org_id: string | null;
      attached: boolean;
    }[]
  >`
    SELECT f.id::text AS id, f.purpose::text AS purpose, f.scan_status::text AS scan_status,
           f.owner_org_id::text AS owner_org_id, f.customer_org_id::text AS customer_org_id,
           EXISTS (SELECT 1 FROM custody_event_photo p WHERE p.file_id = f.id) AS attached
      FROM file_object f WHERE f.id = ANY(${[...fileIds]}::uuid[])`;
  for (const [index, fileId] of fileIds.entries()) {
    const row = rows.find((file) => file.id === fileId);
    if (
      row === undefined ||
      row.purpose !== 'RECEIPT_PHOTO' ||
      row.owner_org_id !== context.booking.labOrgId ||
      row.customer_org_id !== context.booking.customerOrgId ||
      row.attached
    ) {
      throw invalid(`photoFileIds[${String(index)}]`, 'A receipt photo uploaded for this booking.');
    }
    if (row.scan_status !== 'CLEAN') {
      throw new BookingError('FILE_NOT_CLEAN', {
        detail: 'A photo has not passed its checks yet. Try again in a moment.',
        meta: { fileId },
      });
    }
  }
}

async function recordReceipt(context: EffectContext): Promise<void> {
  const { tx, updated: booking, now, command } = context;
  const receipt = inputOf(context, 'receipt') as ReceiptSubmitInput;
  const actor = command.actor;
  if (actor.kind !== 'USER') throw new Error('A receipt is submitted by a Maker.');

  const versions = await tx.receiptRecord.aggregate({
    where: { bookingId: booking.id },
    _max: { versionNo: true },
  });
  const conditionNodeId = await activeNodeId(tx, 'SAMPLE_CONDITION', receipt.condition);
  if (conditionNodeId === null) throw new Error('The condition was checked by the guard.');
  const keys = {
    bookingId: booking.id,
    customerOrgId: booking.customerOrgId,
    labOrgId: booking.labOrgId,
  };
  await tx.receiptRecord.create({
    data: {
      id: receipt.receiptRecordId,
      ...keys,
      versionNo: (versions._max.versionNo ?? 0) + 1,
      receivedAt: receipt.receivedAt,
      declaredPackageCount: booking.declaredPackageCount,
      actualPackageCount: receipt.actualPackageCount,
      conditionNodeId,
      itemMatches: receipt.itemMatches,
      batchMatches: receipt.batchMatches,
      quantitySufficient: receipt.quantitySufficient,
      sealIntact: receipt.sealIntact,
      observedBatchNo: receipt.observedBatchNo,
      discrepancyFlag: receipt.discrepancyFlag,
      discrepancyNotes: receipt.discrepancyNotes,
      makerUserId: actor.userId,
      submittedAt: now,
      createdByUserId: actor.userId,
    },
  });

  const scans = await tx.custodyEvent.findMany({
    where: { id: { in: receipt.packages.map((item) => item.scanEventId) } },
    select: { id: true, serverReceivedAt: true },
  });
  for (const item of receipt.packages) {
    const nodeId =
      item.condition === undefined
        ? null
        : await activeNodeId(tx, 'SAMPLE_CONDITION', item.condition);
    await tx.receiptPackage.create({
      data: {
        id: uuidv7(now.getTime()),
        ...keys,
        receiptRecordId: receipt.receiptRecordId,
        packageId: item.packageId,
        scanEventId: item.scanEventId,
        scannedAt: scans.find((scan) => scan.id === item.scanEventId)?.serverReceivedAt ?? now,
        conditionNodeId: nodeId,
        notes: item.notes ?? null,
        createdByUserId: actor.userId,
      },
    });
  }

  const eventId = await custodyEvent(context, 'RECEIPT_SUBMITTED', 'LAB_MAKER', {
    receiptRecordId: receipt.receiptRecordId,
  });
  if (receipt.photoFileIds.length > 0) {
    const files = await tx.fileObject.findMany({
      where: { id: { in: [...receipt.photoFileIds] } },
      select: { id: true, sha256: true },
    });
    for (const file of files) {
      if (file.sha256 === null) throw new Error('A clean photo has a digest.');
      await tx.custodyEventPhoto.create({
        data: {
          id: uuidv7(now.getTime()),
          customerOrgId: booking.customerOrgId,
          labOrgId: booking.labOrgId,
          custodyEventId: eventId,
          fileId: file.id,
          sha256: file.sha256,
          createdByUserId: actor.userId,
        },
      });
    }
  }

  if (context.transition.id === 'T-17') {
    // The replacement is recorded: the hold case that asked for it is over.
    await tx.holdCase.updateMany({
      where: { bookingId: booking.id, customerDecision: 'REPLACE', status: 'DECIDED' },
      data: { status: 'CLOSED', lockVersion: { increment: 1 } },
    });
  }

  // BR-048: the Checker's approval SLA. Plain days until the lab calendar has business days.
  const days = await context.services.config.get(
    tx,
    APPROVAL_SLA_DAYS_KEY,
    configParsers.positiveInteger,
  );
  await context.services.timers.schedule(tx, {
    type: 'RECEIPT_APPROVAL_REMINDER',
    aggregate: bookingAggregate(booking.id),
    dueAt: addMinutes(now, days * 24 * 60),
  });
}

// --------------------------------------------------------------------------- T-14, T-15, T-28

interface PendingRecordRow {
  id: string;
  booking_id: string;
  maker_user_id: string;
  decision: string | null;
  lock_version: number;
}

async function pendingRecordOf(context: TransitionContext): Promise<PendingRecordRow> {
  const { receiptRecordId, expectedRecordVersion } = inputOf(
    context,
    'decision',
  ) as ReceiptDecisionInput;
  const rows = await context.tx.$queryRaw<PendingRecordRow[]>`
    SELECT id::text AS id, booking_id::text AS booking_id, maker_user_id::text AS maker_user_id,
           decision::text AS decision, lock_version
      FROM receipt_record WHERE id = ${receiptRecordId}::uuid FOR UPDATE`;
  const record = rows[0];
  if (record === undefined || record.booking_id !== context.booking.id) {
    throw new BookingError('NOT_FOUND', { detail: 'No such receipt record.' });
  }
  if (record.decision !== null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'This receipt record is already decided.',
      meta: { currentState: context.booking.status },
    });
  }
  if (record.lock_version !== expectedRecordVersion) {
    throw new BookingError('CONCURRENT_MODIFICATION', {
      detail: 'The receipt record changed since it was read.',
    });
  }
  return record;
}

const DECISIONS = {
  'T-14': { decision: 'APPROVED', event: 'RECEIPT_APPROVED' },
  'T-15': { decision: 'HOLD_CONFIRMED', event: 'RECEIPT_ON_HOLD' },
  'T-28': { decision: 'REJECTED_UNFIT', event: 'SAMPLE_REJECTED' },
} as const;

async function decideRecord(context: EffectContext): Promise<void> {
  const { tx, now, command, updated: booking } = context;
  const id = context.transition.id as 'T-14' | 'T-15' | 'T-28';
  const { receiptRecordId } = inputOf(context, 'decision') as ReceiptDecisionInput;
  const actor = command.actor;
  if (actor.kind !== 'USER') throw new Error('A receipt is decided by a Checker.');
  const labSampleId = id === 'T-28' ? null : (inputOf(context, 'labSampleId') as string);
  const notes = (command.input?.decisionNotes as string | undefined) ?? command.reason ?? null;

  await tx.receiptRecord.update({
    where: { id: receiptRecordId },
    data: {
      decision: DECISIONS[id].decision,
      checkerUserId: actor.userId,
      decidedAt: now,
      decisionNotes: notes,
      labSampleId,
      lockVersion: { increment: 1 },
    },
  });

  if (id === 'T-14') {
    await receivePackages(context, receiptRecordId, labSampleId ?? '');
    // A package never handed over (the Checker approved a receipt with a discrepancy) is MISSING.
    await tx.$executeRaw`
      UPDATE package p SET status = 'MISSING', lock_version = p.lock_version + 1
       WHERE p.booking_id = ${booking.id}::uuid AND p.status = 'ISSUED'
         AND NOT EXISTS (SELECT 1 FROM receipt_package r WHERE r.package_id = p.id)`;
  }
  if (id === 'T-15') {
    const minutes = await context.services.config.get(
      tx,
      HOLD_DECISION_MINUTES_KEY,
      configParsers.positiveInteger,
    );
    await tx.holdCase.create({
      data: {
        id: uuidv7(now.getTime()),
        bookingId: booking.id,
        customerOrgId: booking.customerOrgId,
        labOrgId: booking.labOrgId,
        receiptRecordId,
        reasonNodeId: inputOf(context, 'holdReasonNodeId') as string,
        details: (command.input?.holdDetails as string | undefined) ?? null,
        dueAt: addMinutes(now, minutes),
        status: 'OPEN',
        createdByUserId: actor.userId,
      },
    });
  }
  await custodyEvent(context, DECISIONS[id].event, 'LAB_CHECKER', { receiptRecordId });
}

/** The record's packages become RECEIVED under the lab sample id (T-14, T-16). */
async function receivePackages(
  context: EffectContext,
  receiptRecordId: string,
  labSampleId: string,
): Promise<void> {
  const record = await context.tx.receiptRecord.findUniqueOrThrow({
    where: { id: receiptRecordId },
    select: { receivedAt: true, receiptPackages: { select: { packageId: true } } },
  });
  await context.tx.package.updateMany({
    where: { id: { in: record.receiptPackages.map((p) => p.packageId) }, status: 'ISSUED' },
    data: {
      status: 'RECEIVED',
      receivedAt: record.receivedAt,
      labSampleId,
      lockVersion: { increment: 1 },
    },
  });
}

// --------------------------------------------------------------------------- T-16

interface OpenHoldRow {
  id: string;
  receipt_record_id: string;
  lab_sample_id: string | null;
  decision: string | null;
}

async function openHoldCase(context: TransitionContext): Promise<OpenHoldRow> {
  const rows = await context.tx.$queryRaw<OpenHoldRow[]>`
    SELECT h.id::text AS id, h.receipt_record_id::text AS receipt_record_id,
           r.lab_sample_id, r.decision::text AS decision
      FROM hold_case h JOIN receipt_record r ON r.id = h.receipt_record_id
     WHERE h.booking_id = ${context.booking.id}::uuid AND h.status IN ('OPEN', 'ESCALATED')
     FOR UPDATE OF h`;
  const hold = rows[0];
  if (hold === undefined || hold.decision !== 'HOLD_CONFIRMED' || hold.lab_sample_id === null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The hold of this booking is already decided.',
      meta: { currentState: context.booking.status },
    });
  }
  return hold;
}

// --------------------------------------------------------------------------- shared

async function custodyEvent(
  context: EffectContext,
  type: string,
  role: 'LAB_MAKER' | 'LAB_CHECKER' | 'CUSTOMER_ADMIN' | 'CUSTOMER_REQUESTER',
  details: Record<string, unknown>,
): Promise<string> {
  const { tx, updated: booking, now, command } = context;
  const userId = command.actor.kind === 'USER' ? command.actor.userId : null;
  const id = uuidv7(now.getTime());
  await tx.$executeRaw`
    INSERT INTO custody_event
      (id, booking_id, customer_org_id, lab_org_id, event_type, actor_user_id, actor_role,
       lab_site_id, server_received_at, details, created_by_user_id)
    VALUES (${id}::uuid, ${booking.id}::uuid, ${booking.customerOrgId}::uuid,
            ${booking.labOrgId}::uuid, ${type}::custody_event_type, ${userId}::uuid,
            ${role}::role_code, ${booking.labSiteId}::uuid, ${now},
            ${JSON.stringify(details)}::jsonb, ${userId}::uuid)`;
  return id;
}

/**
 * BR-049: `retain_until` is the receipt (or, after a hold, the customer's decision) plus the
 * site's retention days. The rule may be per discipline; until a booking's disciplines are
 * matched, the longest rule of the site applies. No rule: left unset.
 */
async function retainUntil(context: TransitionContext): Promise<Date | undefined> {
  const rows = await context.tx.$queryRaw<{ days: number | null }[]>`
    SELECT max(retention_days)::int AS days FROM retention_rule
     WHERE lab_site_id = ${context.booking.labSiteId}::uuid`;
  const days = rows[0]?.days ?? null;
  if (days === null) return undefined;
  const ist = new Date(context.now.getTime() + 330 * 60 * 1000);
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  return new Date(day + days * 24 * 60 * 60 * 1000);
}

export function registerReceiptRules(registry: TransitionRegistry): TransitionRegistry {
  const submit: readonly TransitionId[] = ['T-13', 'T-17'];
  const decide: readonly TransitionId[] = ['T-14', 'T-15', 'T-28'];

  registry.addGuard(submit, { name: 'custody.receipt-submission', run: checkSubmission });
  registry.addEffect(submit, { name: 'custody.record-receipt', run: recordReceipt });

  registry.addGuard(decide, {
    name: 'custody.receipt-undecided',
    async run(context) {
      await pendingRecordOf(context);
    },
  });
  registry.addGuard(
    decide,
    differentFromMakerGuard('custody.checker-not-maker', async (context) => {
      const record = await pendingRecordOf(context);
      return record.maker_user_id;
    }),
  );
  registry.addEffect(decide, { name: 'custody.decide-receipt', run: decideRecord });

  registry.addGuard('T-16', {
    name: 'custody.hold-open',
    async run(context) {
      await openHoldCase(context);
    },
  });
  registry.addEffect('T-16', {
    name: 'custody.hold-proceed',
    async run(context) {
      const hold = await openHoldCase(context);
      const actor = context.command.actor;
      await context.tx.holdCase.update({
        where: { id: hold.id },
        data: {
          customerDecision: 'PROCEED',
          decidedByUserId: actor.kind === 'USER' ? actor.userId : null,
          decidedAt: context.now,
          status: 'DECIDED',
          lockVersion: { increment: 1 },
        },
      });
      await receivePackages(context, hold.receipt_record_id, hold.lab_sample_id ?? '');
    },
  });

  registry.addColumns(['T-14', 'T-16'], {
    name: 'custody.retain-until',
    async build(context) {
      const until = await retainUntil(context);
      return until === undefined ? {} : { retainUntil: until };
    },
  });
  return registry;
}

// --------------------------------------------------------------------------- reads

export interface ReceiptRecordView {
  id: string;
  bookingId: string;
  versionNo: number;
  receivedAt: Date;
  declaredPackageCount: number;
  actualPackageCount: number;
  condition: string;
  itemMatches: boolean;
  batchMatches: boolean;
  quantitySufficient: boolean;
  sealIntact: boolean;
  observedBatchNo: string | null;
  discrepancyFlag: boolean;
  discrepancyNotes: string | null;
  packages: {
    packageId: string;
    seqNo: number;
    labelVersion: number;
    scanEventId: string;
    scannedAt: Date;
    condition: string | null;
    notes: string | null;
  }[];
  photoFileIds: string[];
  makerUserId: string;
  submittedAt: Date;
  checkerUserId: string | null;
  decision: 'APPROVED' | 'HOLD_CONFIRMED' | 'REJECTED_UNFIT' | null;
  decisionNotes: string | null;
  decidedAt: Date | null;
  labSampleId: string | null;
  holdCase: {
    id: string;
    reason: { code: string; name: string };
    details: string | null;
    dueAt: Date;
  } | null;
  lockVersion: number;
}

const RECORD_INCLUDE = {
  conditionNode: { select: { code: true } },
  receiptPackages: {
    include: {
      package: { select: { seqNo: true, labelVersion: true } },
      conditionNode: { select: { code: true } },
    },
  },
  holdCases: {
    include: { reasonNode: { select: { code: true, name: true } } },
    orderBy: [{ createdAt: 'desc' as const }],
  },
} satisfies Prisma.ReceiptRecordInclude;

type RecordRow = Prisma.ReceiptRecordGetPayload<{ include: typeof RECORD_INCLUDE }>;

async function toView(tx: Prisma.TransactionClient, row: RecordRow): Promise<ReceiptRecordView> {
  const photos = await tx.$queryRaw<{ file_id: string }[]>`
    SELECT p.file_id::text AS file_id
      FROM custody_event_photo p JOIN custody_event e ON e.id = p.custody_event_id
     WHERE e.booking_id = ${row.bookingId}::uuid AND e.event_type = 'RECEIPT_SUBMITTED'
       AND e.details->>'receiptRecordId' = ${row.id}
     ORDER BY p.created_at, p.id`;
  const hold = row.holdCases[0];
  return {
    id: row.id,
    bookingId: row.bookingId,
    versionNo: row.versionNo,
    receivedAt: row.receivedAt,
    declaredPackageCount: row.declaredPackageCount,
    actualPackageCount: row.actualPackageCount,
    condition: row.conditionNode.code,
    itemMatches: row.itemMatches,
    batchMatches: row.batchMatches,
    quantitySufficient: row.quantitySufficient,
    sealIntact: row.sealIntact,
    observedBatchNo: row.observedBatchNo,
    discrepancyFlag: row.discrepancyFlag,
    discrepancyNotes: row.discrepancyNotes,
    packages: row.receiptPackages
      .map((item) => ({
        packageId: item.packageId,
        seqNo: item.package.seqNo,
        labelVersion: item.package.labelVersion,
        scanEventId: item.scanEventId,
        scannedAt: item.scannedAt,
        condition: item.conditionNode?.code ?? null,
        notes: item.notes,
      }))
      .sort((a, b) => a.seqNo - b.seqNo || a.labelVersion - b.labelVersion),
    photoFileIds: photos.map((photo) => photo.file_id),
    makerUserId: row.makerUserId,
    submittedAt: row.submittedAt,
    checkerUserId: row.checkerUserId,
    decision: row.decision,
    decisionNotes: row.decisionNotes,
    decidedAt: row.decidedAt,
    labSampleId: row.labSampleId,
    holdCase:
      hold === undefined
        ? null
        : { id: hold.id, reason: hold.reasonNode, details: hold.details, dueAt: hold.dueAt },
    lockVersion: row.lockVersion,
  };
}

/**
 * The receipt records of a booking, newest version first. Call it after the booking module has
 * shown that the actor may read the booking (`getBookingDetail`): RLS limits these rows to the
 * booking's two organisations, not to a lab member's sites.
 */
export async function listBookingReceipts(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<ReceiptRecordView[]> {
  const rows = await tx.receiptRecord.findMany({
    where: { bookingId },
    include: RECORD_INCLUDE,
    orderBy: { versionNo: 'desc' },
  });
  const views: ReceiptRecordView[] = [];
  for (const row of rows) views.push(await toView(tx, row));
  return views;
}

/** One receipt record by id, or `null`. Same visibility rule as `listBookingReceipts`. */
export async function getReceiptRecord(
  tx: Prisma.TransactionClient,
  receiptRecordId: string,
): Promise<ReceiptRecordView | null> {
  const row = await tx.receiptRecord.findUnique({
    where: { id: receiptRecordId },
    include: RECORD_INCLUDE,
  });
  return row === null ? null : toView(tx, row);
}

/**
 * The booking of a receipt record the lab member may act on: in the member's organisation (RLS)
 * and at one of their sites. `null` otherwise, which the caller answers with 404.
 */
export async function receiptBookingFor(
  tx: Prisma.TransactionClient,
  actor: Pick<CurrentActor, 'siteIds'>,
  receiptRecordId: string,
): Promise<{ bookingId: string } | null> {
  const rows = await tx.$queryRaw<{ booking_id: string; lab_site_id: string }[]>`
    SELECT r.booking_id::text AS booking_id, b.lab_site_id::text AS lab_site_id
      FROM receipt_record r JOIN booking b ON b.id = r.booking_id
     WHERE r.id = ${receiptRecordId}::uuid`;
  const row = rows[0];
  if (row === undefined || !actor.siteIds.includes(row.lab_site_id)) return null;
  return { bookingId: row.booking_id };
}
