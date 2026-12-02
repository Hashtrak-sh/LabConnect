import { type IntakeOutcome, Prisma, uuidv7 } from '@labconnect/database';
import type { TransitionId } from '@labconnect/shared';
import { BookingError } from '../booking/errors.js';
import type { TransitionRegistry } from '../booking/registry.js';
import { addMinutes } from '../booking/status-columns.js';
import type { EffectContext, TransitionContext } from '../booking/types.js';
import { configParsers } from '../platform/config-parameters.js';
import { latestDispatch } from './dispatch.js';

/**
 * Intake at the lab (specification G-01 to G-04, E25, E28, E32 to E35): the custody module's
 * guards and effects on the booking engine.
 *
 * - T-13 to T-15 need the customer's dispatch (F-02, F-03) of the sample: by courier or in person,
 *   and a new one after a replacement (T-17).
 * - T-13 `AcceptIntake`: the three-way match holds (count, batch and every checklist item), so the
 *   samples are RECEIVED under their lab sample ids.
 * - T-14 `HoldIntake`: something deviates; the customer answers within `handover.hold_decision_minutes`.
 * - T-15 `RejectIntake`: the sample cannot be tested. The refund waits for the refunds work.
 * - T-16 `CustomerProceed`, T-17 `CustomerReplace` and a T-27 cancellation from ON_HOLD: the
 *   customer's answer to the open intake.
 *
 * What the lab recorded is frozen by the database (`trg_intake_frozen`); only the answer is added.
 */

export const HOLD_DECISION_MINUTES_KEY = 'handover.hold_decision_minutes';
/** Tolerance for a receipt time a little ahead of the server clock. */
const FUTURE_TOLERANCE_MS = 15 * 60 * 1000;

export interface IntakeInput {
  receivedAt: Date;
  slipRefSeen: string | null;
  observedBatchNo: string | null;
  actualSampleCount: number;
  sealIntact: boolean;
  quantitySufficient: boolean;
  containerCorrect: boolean;
  labelLegible: boolean;
  conditionOk: boolean;
  temperatureReading: string | null;
  /** Code of a `HOLD_REASON`; required unless the intake is accepted. */
  reason: string | null;
  deviationNotes: string | null;
  photoFileIds: readonly string[];
  /** The lab's own ids, by sample. A sample left out gets a generated one. */
  labSampleIds: readonly { sampleId: string; labSampleId: string }[];
  clientRequestId: string | null;
}

/** The transition each outcome the lab chooses applies. */
export const INTAKE_TRANSITIONS = {
  ACCEPTED: 'T-13',
  AWAITING_CONSENT: 'T-14',
  REJECTED: 'T-15',
} as const satisfies Partial<Record<IntakeOutcome, TransitionId>>;
export type RecordedOutcome = keyof typeof INTAKE_TRANSITIONS;

const outcomeOf = (id: TransitionId): RecordedOutcome => {
  const found = (Object.entries(INTAKE_TRANSITIONS) as [RecordedOutcome, TransitionId][]).find(
    ([, transition]) => transition === id,
  );
  if (found === undefined) throw new Error(`${id} records no intake.`);
  return found[0];
};

const invalid = (path: string, message: string, detail = 'Some fields are missing or not valid.') =>
  new BookingError('VALIDATION_FAILED', {
    detail,
    errors: [{ path, code: 'INVALID_VALUE', message }],
  });

function intakeOf(context: TransitionContext): IntakeInput {
  const value = context.command.input?.intake;
  if (value === undefined) throw new Error(`${context.transition.id} needs input.intake.`);
  return value as IntakeInput;
}

/** The node id of an active code of a taxonomy, or `null`. */
export async function activeNodeId(
  tx: Prisma.TransactionClient,
  taxonomy: 'HOLD_REASON' | 'CANCELLATION_REASON',
  code: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT n.id::text AS id
      FROM md_node n JOIN md_taxonomy t ON t.id = n.taxonomy_id
     WHERE t.code = ${taxonomy} AND n.code = ${code} AND n.status = 'ACTIVE'`);
  return rows[0]?.id ?? null;
}

const CHECKLIST = [
  'sealIntact',
  'quantitySufficient',
  'containerCorrect',
  'labelLegible',
  'conditionOk',
] as const;

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

async function checkIntake(context: TransitionContext): Promise<void> {
  const { tx, booking, now } = context;
  const intake = intakeOf(context);
  const outcome = outcomeOf(context.transition.id);

  if ((await latestDispatch(tx, booking.id)) === null) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The customer has not recorded the dispatch of the sample yet.',
      meta: { currentState: booking.status, dispatchRecorded: false },
    });
  }
  if (intake.receivedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
    throw invalid('receivedAt', 'The arrival time is in the future.');
  }
  if (intake.photoFileIds.length === 0) {
    throw invalid('photoFileIds', 'At least one photo of the sample (G-02).');
  }
  const samples = await tx.sample.findMany({
    where: { bookingId: booking.id },
    orderBy: { seqNo: 'asc' },
    select: { id: true, batchNo: true, sampleRef: true },
  });

  if (outcome === 'ACCEPTED') {
    // G-01: booking, slip and inspection agree; any mismatch blocks acceptance.
    const mismatches: { path: string; message: string }[] = [];
    if (intake.actualSampleCount !== samples.length) {
      mismatches.push({
        path: 'actualSampleCount',
        message: `The booking has ${String(samples.length)} samples.`,
      });
    }
    const observed = intake.observedBatchNo;
    if (observed === null || !samples.some((sample) => same(sample.batchNo, observed))) {
      mismatches.push({ path: 'observedBatchNo', message: 'Not the batch on the booking.' });
    }
    for (const item of CHECKLIST) {
      if (!intake[item]) mismatches.push({ path: item, message: 'Not confirmed.' });
    }
    if (mismatches.length > 0) {
      throw new BookingError('INTAKE_MISMATCH', {
        detail: 'The sample does not match the booking. Ask the customer, or reject it.',
        errors: mismatches.map((item) => ({ ...item, code: 'MISMATCH' })),
      });
    }
  } else {
    if (intake.deviationNotes === null || intake.deviationNotes.trim() === '') {
      throw invalid('deviationNotes', 'What is wrong with the sample.');
    }
    if (intake.reason === null || (await activeNodeId(tx, 'HOLD_REASON', intake.reason)) === null) {
      throw invalid('reason', 'An active reason code.');
    }
  }
  if (intake.slipRefSeen !== null) {
    const slip = intake.slipRefSeen;
    if (!same(slip, booking.bookingNo) && !samples.some((sample) => same(sample.sampleRef, slip))) {
      throw invalid('slipRefSeen', 'The slip names another booking (E28).');
    }
  }
  const ids = intake.labSampleIds.map((item) => item.sampleId.toLowerCase());
  if (new Set(ids).size !== ids.length) throw invalid('labSampleIds', 'A sample is listed twice.');
  const labIds = intake.labSampleIds.map((item) => item.labSampleId.trim().toLowerCase());
  if (new Set(labIds).size !== labIds.length) {
    throw invalid('labSampleIds', 'Two samples have the same id.');
  }
  for (const [index, item] of intake.labSampleIds.entries()) {
    if (!samples.some((sample) => sample.id === item.sampleId.toLowerCase())) {
      throw invalid(`labSampleIds[${String(index)}].sampleId`, 'A sample of this booking.');
    }
  }
  await checkPhotos(context, intake.photoFileIds);
}

/** Each photo is a `CLEAN` intake photo of this lab for this customer, and in no other intake. */
async function checkPhotos(context: TransitionContext, fileIds: readonly string[]): Promise<void> {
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
    const row = rows.find((file) => file.id === fileId.toLowerCase());
    if (
      row === undefined ||
      row.purpose !== 'INTAKE_PHOTO' ||
      row.owner_org_id !== context.booking.labOrgId ||
      row.customer_org_id !== context.booking.customerOrgId ||
      row.attached
    ) {
      throw invalid(`photoFileIds[${String(index)}]`, 'An intake photo uploaded for this booking.');
    }
    if (row.scan_status !== 'CLEAN') {
      throw new BookingError('FILE_NOT_CLEAN', {
        detail: 'A photo has not passed its checks yet. Try again in a moment.',
        meta: { fileId },
      });
    }
  }
}

const EVENT_OF: Record<RecordedOutcome, string> = {
  ACCEPTED: 'INTAKE_ACCEPTED',
  AWAITING_CONSENT: 'INTAKE_ON_HOLD',
  REJECTED: 'INTAKE_REJECTED',
};

async function recordIntake(context: EffectContext): Promise<void> {
  const { tx, updated: booking, now, command } = context;
  const intake = intakeOf(context);
  const outcome = outcomeOf(context.transition.id);
  const actor = command.actor;
  if (actor.kind !== 'USER') throw new Error('An intake is recorded by a lab user.');
  const intakeId = command.input?.intakeId as string;

  const last = await tx.intake.aggregate({
    where: { bookingId: booking.id },
    _max: { versionNo: true },
  });
  const reasonNodeId =
    intake.reason === null || outcome === 'ACCEPTED'
      ? null
      : await activeNodeId(tx, 'HOLD_REASON', intake.reason);
  let consentDueAt: Date | null = null;
  if (outcome === 'AWAITING_CONSENT') {
    const minutes = await context.services.config.get(
      tx,
      HOLD_DECISION_MINUTES_KEY,
      configParsers.positiveInteger,
    );
    consentDueAt = addMinutes(now, minutes);
  }
  await tx.intake.create({
    data: {
      id: intakeId,
      bookingId: booking.id,
      customerOrgId: booking.customerOrgId,
      labOrgId: booking.labOrgId,
      versionNo: (last._max.versionNo ?? 0) + 1,
      receivedAt: intake.receivedAt,
      receivedByUserId: actor.userId,
      slipRefSeen: intake.slipRefSeen,
      observedBatchNo: intake.observedBatchNo,
      actualSampleCount: intake.actualSampleCount,
      sealIntact: intake.sealIntact,
      quantitySufficient: intake.quantitySufficient,
      containerCorrect: intake.containerCorrect,
      labelLegible: intake.labelLegible,
      conditionOk: intake.conditionOk,
      temperatureReading: intake.temperatureReading,
      outcome,
      reasonNodeId,
      deviationNotes: intake.deviationNotes,
      consentDueAt,
      clientRequestId: intake.clientRequestId,
      // Kept for a T-16, which receives the samples under the ids the lab gave them.
      labSampleIds: intake.labSampleIds.map((item) => ({ ...item })),
      createdByUserId: actor.userId,
    },
  });

  const eventId = await custodyEvent(context, EVENT_OF[outcome], { intakeId });
  const files = await tx.fileObject.findMany({
    where: { id: { in: [...intake.photoFileIds] } },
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
  // It arrived: an open arrival flag ends (F-06).
  await tx.bookingFlag.updateMany({
    where: { bookingId: booking.id, flagType: 'NOT_ARRIVED', releasedAt: null },
    data: { releasedAt: now, releasedByUserId: actor.userId },
  });
  if (outcome === 'ACCEPTED') {
    await receiveSamples(context, intake.receivedAt, intake.labSampleIds);
  }
}

/**
 * The booking's samples become RECEIVED under their lab sample ids (G-04). An id the lab gave is
 * used as it is; otherwise it is the booking number's digits and the sample number, unique on the
 * platform. Every id is also a version in `sample_lab_id`.
 */
async function receiveSamples(
  context: EffectContext,
  receivedAt: Date,
  given: IntakeInput['labSampleIds'],
): Promise<void> {
  const { tx, updated: booking, now, command } = context;
  const userId = command.actor.kind === 'USER' ? command.actor.userId : null;
  if (userId === null) throw new Error('Samples are received in the name of a person.');
  const samples = await tx.sample.findMany({
    where: { bookingId: booking.id, status: 'EXPECTED' },
    orderBy: { seqNo: 'asc' },
    select: { id: true, seqNo: true },
  });
  // The person who received them, also when the customer's consent (T-16) completes the intake.
  const recordedBy = await tx.intake.findFirst({
    where: { bookingId: booking.id },
    orderBy: { versionNo: 'desc' },
    select: { receivedByUserId: true },
  });
  for (const sample of samples) {
    const labSampleId =
      given.find((item) => item.sampleId.toLowerCase() === sample.id)?.labSampleId ??
      `${booking.bookingNo.replace(/^LC-/, 'LS-')}-${String(sample.seqNo)}`;
    await tx.sample.update({
      where: { id: sample.id },
      data: { status: 'RECEIVED', receivedAt, labSampleId, lockVersion: { increment: 1 } },
    });
    const version = await tx.sampleLabId.aggregate({
      where: { sampleId: sample.id },
      _max: { versionNo: true },
    });
    await tx.sampleLabId.create({
      data: {
        id: uuidv7(now.getTime()),
        bookingId: booking.id,
        customerOrgId: booking.customerOrgId,
        labOrgId: booking.labOrgId,
        sampleId: sample.id,
        versionNo: (version._max.versionNo ?? 0) + 1,
        labSampleId,
        assignedByUserId: recordedBy?.receivedByUserId ?? userId,
        createdByUserId: userId,
      },
    });
  }
}

// --------------------------------------------------------------------------- the customer's answer

interface OpenIntake {
  id: string;
  received_at: Date;
  lab_sample_ids: IntakeInput['labSampleIds'] | null;
}

async function openIntake(context: TransitionContext): Promise<OpenIntake> {
  const rows = await context.tx.$queryRaw<OpenIntake[]>`
    SELECT id::text AS id, received_at, lab_sample_ids FROM intake
     WHERE booking_id = ${context.booking.id}::uuid
       AND outcome = 'AWAITING_CONSENT' AND consent_decision IS NULL
     FOR UPDATE`;
  const intake = rows[0];
  if (intake === undefined) {
    throw new BookingError('INVALID_STATE_TRANSITION', {
      detail: 'The deviation of this booking is already answered.',
      meta: { currentState: context.booking.status },
    });
  }
  return intake;
}

async function answer(
  context: EffectContext,
  intakeId: string,
  decision: 'PROCEED' | 'REPLACE' | 'CANCEL',
  outcome: IntakeOutcome,
): Promise<void> {
  const actor = context.command.actor;
  await context.tx.intake.update({
    where: { id: intakeId },
    data: {
      outcome,
      consentDecision: decision,
      consentByUserId: actor.kind === 'USER' ? actor.userId : null,
      consentAt: context.now,
      lockVersion: { increment: 1 },
    },
  });
  await custodyEvent(context, 'CONSENT_GIVEN', { intakeId, decision });
}

async function custodyEvent(
  context: EffectContext,
  type: string,
  details: Record<string, unknown>,
): Promise<string> {
  const { tx, updated: booking, now, command } = context;
  const actor = command.actor;
  const userId = actor.kind === 'USER' ? actor.userId : null;
  const role = actor.kind === 'USER' ? actor.role : null;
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
 * BR-049: `retain_until` is the intake (or, after a deviation, the customer's decision) plus the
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

export function registerIntakeRules(registry: TransitionRegistry): TransitionRegistry {
  const record: readonly TransitionId[] = ['T-13', 'T-14', 'T-15'];
  registry.addGuard(record, { name: 'custody.intake', run: checkIntake });
  registry.addEffect(record, { name: 'custody.record-intake', run: recordIntake });

  const answers: readonly TransitionId[] = ['T-16', 'T-17'];
  registry.addGuard(answers, {
    name: 'custody.intake-open',
    async run(context) {
      await openIntake(context);
    },
  });
  registry.addEffect('T-16', {
    name: 'custody.consent-proceed',
    async run(context) {
      const intake = await openIntake(context);
      await answer(context, intake.id, 'PROCEED', 'ACCEPTED_WITH_DEVIATION');
      await receiveSamples(context, intake.received_at, intake.lab_sample_ids ?? []);
    },
  });
  registry.addEffect('T-17', {
    name: 'custody.consent-replace',
    async run(context) {
      const intake = await openIntake(context);
      await answer(context, intake.id, 'REPLACE', 'REPLACEMENT_REQUESTED');
    },
  });
  registry.addEffect('T-27', {
    name: 'custody.consent-cancel',
    async run(context) {
      if (context.fromStatus !== 'ON_HOLD') return;
      const intake = await openIntake(context);
      await answer(context, intake.id, 'CANCEL', 'CANCELLED');
    },
  });
  registry.addColumns(['T-13', 'T-16'], {
    name: 'custody.retain-until',
    async build(context) {
      const until = await retainUntil(context);
      return until === undefined ? {} : { retainUntil: until };
    },
  });
  return registry;
}
