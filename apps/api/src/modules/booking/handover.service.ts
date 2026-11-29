import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  type BookingDetail,
  bookingQrFor,
  type Clock,
  type CurrentActor,
  getBookingDetail,
  getBookingDetailForPlatform,
  labSiteDropInfo,
  labSitePublicContact,
  listHandoverPackages,
  type QrMacSigner,
  recordLabelPrint,
  TenantScope,
} from '@labconnect/core';
import type { RoleCode } from '@labconnect/shared';
import { DomainError } from '../../common/domain-error.js';
import { CLOCK } from '../platform/platform.providers.js';
import { QR_SIGNER } from './booking-engine.token.js';
import { toPublicSlotBody } from './booking-view.js';
import { type LabelFormat, renderLabelsPdf } from './labels-pdf.js';

type Schemas = components['schemas'];
export type BookingHandoverBody = Schemas['BookingHandover'];

/** States in which packages can still be dropped, so labels can still be printed (`getBookingLabels`). */
const PRINTABLE_STATES = new Set(['HANDOVER_SET', 'SAMPLE_RECORDED', 'ON_HOLD']);

/** The roles that print, widest first; the row of `label.print` (ROLES_AND_PERMISSIONS §2). */
const PRINT_ROLES: readonly RoleCode[] = [
  'CUSTOMER_ADMIN',
  'CUSTOMER_REQUESTER',
  'LAB_CHECKER',
  'LAB_MAKER',
];

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * The handover of a paid booking (I4-CUS-01): `getBookingHandover` (instructions, drop deadline,
 * booking QR and package QRs) and `getBookingLabels` (the label sheet, every print logged). The
 * booking is read in the caller's scope first (404 out of scope, 403 for a requester's colleague),
 * then the lab site's details are added as in `getBooking`.
 */
@Injectable()
export class HandoverService {
  constructor(
    private readonly scope: TenantScope,
    @Inject(QR_SIGNER) private readonly signer: QrMacSigner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handover(actor: CurrentActor, bookingId: string): Promise<BookingHandoverBody> {
    // PLATFORM_OPS holds `handover.view` for every booking (ROLES_AND_PERMISSIONS §2); a platform
    // membership has no tenant, so Ops read it in the system context, read-only. The guard has
    // already refused every other platform role.
    const { detail, packages } = actor.isPlatform
      ? await this.scope.runAsSystem(
          'handover: PLATFORM_OPS read of a booking handover',
          async (tx) => ({
            detail: await getBookingDetailForPlatform(tx, bookingId),
            packages: await listHandoverPackages(tx, bookingId),
          }),
        )
      : await this.scope.run(actor, async (tx) => ({
          detail: await getBookingDetail(tx, actor, bookingId),
          packages: await listHandoverPackages(tx, bookingId),
        }));
    const b = detail.common;
    if (packages.length === 0 || b.dropDeadlineAt === null) {
      throw new DomainError('INVALID_STATE_TRANSITION', {
        detail: 'The QR codes have not been issued yet.',
        meta: { currentState: b.status },
      });
    }
    const site = await this.scope.runAsSystem(
      'handover: lab site details and the booking QR for a party of a paid booking',
      async (tx) => ({
        drop: await labSiteDropInfo(tx, detail.refs.labSiteId),
        contact: await labSitePublicContact(tx, detail.refs.labSiteId),
        bookingQr: await bookingQrFor(tx, this.signer, b.bookingNo),
      }),
    );
    return {
      bookingId: b.id,
      bookingNo: b.bookingNo,
      status: b.status,
      labSite: b.labSite,
      receivingHours: site.drop.receivingHours,
      submissionInstructions: site.drop.submissionInstructions,
      labContact: site.contact,
      slot: b.slot === null ? null : toPublicSlotBody(b.slot),
      preferredDropDate: isoDate(b.preferredDropDate),
      dropDeadlineAt: b.dropDeadlineAt.toISOString(),
      bookingQrPayload: site.bookingQr,
      packages: packages.map((pkg) => ({
        id: pkg.id,
        seqNo: pkg.seqNo,
        totalPackages: pkg.totalPackages,
        isTopUp: pkg.isTopUp,
        shortCode: pkg.shortCode,
        labelVersion: pkg.labelVersion,
        status: pkg.status,
        qrPayload: pkg.qrPayload,
      })),
    };
  }

  /** `getBookingLabels`: the PDF of the current labels; the print is logged in the same transaction. */
  async labels(
    actor: CurrentActor,
    bookingId: string,
    format: LabelFormat,
  ): Promise<{ bookingNo: string; pdf: Uint8Array }> {
    const role = PRINT_ROLES.find((code) => actor.roles.includes(code));
    if (role === undefined || (actor.orgType !== 'CUSTOMER' && actor.orgType !== 'LAB')) {
      throw new DomainError('FORBIDDEN', { detail: 'Your role may not print labels.' });
    }
    const read = await this.scope.run(actor, async (tx) => {
      const detail: BookingDetail = await getBookingDetail(tx, actor, bookingId);
      if (!PRINTABLE_STATES.has(detail.common.status)) {
        throw new DomainError('INVALID_STATE_TRANSITION', {
          detail: 'There are no labels to print in this state.',
          meta: { currentState: detail.common.status },
        });
      }
      const packages = await listHandoverPackages(tx, bookingId);
      if (packages.length === 0) {
        throw new DomainError('INVALID_STATE_TRANSITION', {
          detail: 'There are no labels to print in this state.',
          meta: { currentState: detail.common.status },
        });
      }
      await recordLabelPrint(tx, {
        booking: {
          id: detail.common.id,
          customerOrgId: detail.refs.customerOrgId,
          labOrgId: detail.refs.labOrgId,
          labSiteId: detail.refs.labSiteId,
        },
        packages,
        userId: actor.userId,
        role,
        party: actor.orgType === 'LAB' ? 'LAB' : 'CUSTOMER',
        format,
        now: this.clock.now(),
      });
      return { detail, packages };
    });
    const { detail, packages } = read;
    const pdf = await renderLabelsPdf(
      packages.map((pkg) => ({
        qrPayload: pkg.qrPayload,
        bookingNo: detail.common.bookingNo,
        seqNo: pkg.seqNo,
        totalPackages: pkg.totalPackages,
        shortCode: pkg.shortCode,
        labSiteName: detail.common.labSite.name,
      })),
      format,
    );
    return { bookingNo: detail.common.bookingNo, pdf };
  }
}
