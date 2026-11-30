import { uuidv7, type Prisma } from '@labconnect/database';
import { bookingAggregate } from '../booking/default-effects.js';
import type { TransitionRegistry } from '../booking/registry.js';
import { addMinutes } from '../booking/status-columns.js';
import { configParsers } from '../platform/config-parameters.js';
import { activeQrKey, packageQrPayload, type QrMacSigner, randomShortCode } from './qr.js';

/** BR-041: the grace after the drop deadline before NO_SHOW (T-12). */
export const NO_SHOW_GRACE_KEY = 'handover.no_show_grace_minutes';

/** A short code is 6 random characters; a clash is rare, so a few tries are plenty. */
const SHORT_CODE_TRIES = 8;

/**
 * BR-040: the drop deadline is the end of the chosen slot's date, in IST, plus the
 * lab-configured allowance. The allowance has no column yet (OQ-47), so it is 0 until the lab
 * settings land (I2-LAB-02). A booking without a slot uses its preferred drop date.
 */
export function dropDeadlineFor(dropDate: Date): Date {
  const day = dropDate.toISOString().slice(0, 10);
  // 23:59:59.999 IST (UTC+05:30) is 18:29:59.999 UTC on the same date.
  return new Date(`${day}T18:29:59.999Z`);
}

async function dropDateOf(
  tx: Prisma.TransactionClient,
  booking: { slotId: string | null; preferredDropDate: Date },
): Promise<Date> {
  if (booking.slotId === null) return booking.preferredDropDate;
  const rows = await tx.$queryRaw<{ slot_date: Date }[]>`
    SELECT slot_date FROM slot WHERE id = ${booking.slotId}::uuid`;
  return rows[0]?.slot_date ?? booking.preferredDropDate;
}

/**
 * T-11 `IssueHandover` (PAID to HANDOVER_SET, system), the custody module's part
 * (BOOKING_STATE_MACHINE.md section 3: "Booking QR and package QRs. Drop deadline. Timers"):
 *
 * - `drop_deadline_at` in the same UPDATE as the status (BR-040, `dropDeadlineFor`);
 * - one `package` per declared package (`seq_no` 1..N of N, label version 1, a unique 6-character
 *   short code, the signed package QR payload) and a `QR_ISSUED` custody event for each;
 * - `NO_SHOW_DUE` at the deadline plus the BR-041 grace, which fires T-12.
 *
 * The booking QR is not stored: it is deterministic for the signing key and is computed when the
 * handover is read. `DROP_REMINDER` and `DROP_DEADLINE` have no handler and are not scheduled
 * (OQ-96). T-11 runs as the system, in the transaction that confirmed the payment (T-09).
 */
export function registerHandoverRules(
  registry: TransitionRegistry,
  deps: { signer: QrMacSigner | undefined },
): TransitionRegistry {
  registry.addColumns('T-11', {
    name: 'custody.drop-deadline',
    async build(context) {
      return { dropDeadlineAt: dropDeadlineFor(await dropDateOf(context.tx, context.booking)) };
    },
  });

  registry.addEffect('T-11', {
    name: 'custody.issue-packages',
    async run(context) {
      const signer = deps.signer;
      if (!signer) throw new Error('No QR signer is configured, so T-11 cannot issue QR codes.');
      const { tx, updated: booking } = context;
      const deadline = booking.dropDeadlineAt;
      if (deadline === null) throw new Error('drop_deadline_at was not set by T-11.');
      const key = await activeQrKey(tx, 'PACKAGE');
      const total = booking.declaredPackageCount;

      for (let seqNo = 1; seqNo <= total; seqNo += 1) {
        const qrPayload = await packageQrPayload(signer, key, {
          bookingNo: booking.bookingNo,
          seqNo,
          totalPackages: total,
          labelVersion: 1,
        });
        const packageId = await insertPackage(tx, {
          bookingId: booking.id,
          customerOrgId: booking.customerOrgId,
          labOrgId: booking.labOrgId,
          seqNo,
          totalPackages: total,
          qrPayload,
          keyId: key.keyId,
          now: context.now,
        });
        await tx.$executeRaw`
          INSERT INTO custody_event
            (id, booking_id, customer_org_id, lab_org_id, package_id, event_type, lab_site_id,
             details, server_received_at)
          VALUES (${uuidv7(context.now.getTime())}::uuid, ${booking.id}::uuid,
                  ${booking.customerOrgId}::uuid, ${booking.labOrgId}::uuid, ${packageId}::uuid,
                  'QR_ISSUED', ${booking.labSiteId}::uuid,
                  ${JSON.stringify({ seqNo, totalPackages: total, labelVersion: 1 })}::jsonb,
                  ${context.now})`;
      }

      const grace = await context.services.config.get(
        tx,
        NO_SHOW_GRACE_KEY,
        configParsers.positiveInteger,
      );
      await context.services.timers.schedule(tx, {
        type: 'NO_SHOW_DUE',
        aggregate: bookingAggregate(booking.id),
        dueAt: addMinutes(deadline, grace),
      });
    },
  });
  return registry;
}

/** Inserts one package with a free short code (T-11, and the top-up of a hold replacement). Returns its id. */
export async function insertPackage(
  tx: Prisma.TransactionClient,
  input: {
    bookingId: string;
    customerOrgId: string;
    labOrgId: string;
    seqNo: number;
    totalPackages: number;
    qrPayload: string;
    keyId: string;
    now: Date;
    /** A top-up package issued after a hold (EC-34). */
    isTopUp?: boolean;
  },
): Promise<string> {
  for (let attempt = 0; attempt < SHORT_CODE_TRIES; attempt += 1) {
    const id = uuidv7(input.now.getTime());
    // ON CONFLICT keeps the transaction usable when a short code is already taken.
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO package
        (id, booking_id, customer_org_id, lab_org_id, seq_no, total_packages, short_code,
         label_version, qr_payload, signing_key_id, status, is_top_up)
      VALUES (${id}::uuid, ${input.bookingId}::uuid, ${input.customerOrgId}::uuid,
              ${input.labOrgId}::uuid, ${input.seqNo}, ${input.totalPackages},
              ${randomShortCode()}, 1, ${input.qrPayload}, ${input.keyId}, 'ISSUED',
              ${input.isTopUp ?? false})
      ON CONFLICT (short_code) DO NOTHING
      RETURNING id::text AS id`;
    const row = inserted[0];
    if (row) return row.id;
  }
  throw new Error('Could not find a free package short code.');
}
