import { Inject, Injectable } from '@nestjs/common';
import type { components } from '@labconnect/api-contract';
import {
  type BookingDetail,
  type Clock,
  type CurrentActor,
  getBookingDetail,
  getBookingDetailForPlatform,
  labSiteDropInfo,
  labSitePublicContact,
  latestDispatch,
  listBookingSamples,
  recordSlipPrint,
  TenantScope,
} from '@labconnect/core';
import type { RoleCode } from '@labconnect/shared';
import { DomainError } from '../../common/domain-error.js';
import { CLOCK } from '../platform/platform.providers.js';
import { toPublicSlotBody, toSampleBody } from './booking-view.js';
import { renderSlipsPdf, type SlipFormat } from './slips-pdf.js';

type Schemas = components['schemas'];
export type BookingHandoverBody = Schemas['BookingHandover'];

/** States in which the sample can still be sent, so its slips can still be printed (`getBookingSlips`). */
const PRINTABLE_STATES = new Set(['HANDOVER_SET', 'SHIPPED', 'ON_HOLD']);

/** The roles that print, widest first; the row of `handover.view` (ROLES_AND_PERMISSIONS §2). */
const PRINT_ROLES: readonly RoleCode[] = ['CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER', 'LAB_USER'];

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * The delivery of a paid booking (F-01, F-04): `getBookingHandover` (instructions, drop deadline,
 * samples and dispatch) and `getBookingSlips` (one slip per sample, every print logged). The
 * booking is read in the caller's scope first (404 out of scope, 403 for a requester's colleague),
 * then the lab site's details are added as in `getBooking`.
 */
@Injectable()
export class HandoverService {
  constructor(
    private readonly scope: TenantScope,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handover(actor: CurrentActor, bookingId: string): Promise<BookingHandoverBody> {
    // PLATFORM_OPS holds `handover.view` for every booking (ROLES_AND_PERMISSIONS §2); a platform
    // membership has no tenant, so Ops read it in the system context, read-only. The guard has
    // already refused every other platform role.
    const { detail, samples, dispatch } = actor.isPlatform
      ? await this.scope.runAsSystem(
          'handover: PLATFORM_OPS read of a booking handover',
          async (tx) => ({
            detail: await getBookingDetailForPlatform(tx, bookingId),
            samples: await listBookingSamples(tx, bookingId),
            dispatch: await latestDispatch(tx, bookingId),
          }),
        )
      : await this.scope.run(actor, async (tx) => ({
          detail: await getBookingDetail(tx, actor, bookingId),
          samples: await listBookingSamples(tx, bookingId),
          dispatch: await latestDispatch(tx, bookingId),
        }));
    const b = detail.common;
    if (b.dropDeadlineAt === null) {
      throw new DomainError('INVALID_STATE_TRANSITION', {
        detail: 'The booking is not paid yet.',
        meta: { currentState: b.status },
      });
    }
    const site = await this.scope.runAsSystem(
      'handover: lab site details for a party of a paid booking',
      async (tx) => ({
        drop: await labSiteDropInfo(tx, detail.refs.labSiteId),
        contact: await labSitePublicContact(tx, detail.refs.labSiteId),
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
      samples: samples.map(toSampleBody),
      dispatch:
        dispatch === null
          ? null
          : {
              ...dispatch,
              dispatchedAt: dispatch.dispatchedAt.toISOString(),
              createdAt: dispatch.createdAt.toISOString(),
            },
    };
  }

  /** `getBookingSlips`: the PDF of the slips; the print is logged in the same transaction. */
  async slips(
    actor: CurrentActor,
    bookingId: string,
    format: SlipFormat,
  ): Promise<{ bookingNo: string; pdf: Uint8Array }> {
    const role = PRINT_ROLES.find((code) => actor.roles.includes(code));
    if (role === undefined || (actor.orgType !== 'CUSTOMER' && actor.orgType !== 'LAB')) {
      throw new DomainError('FORBIDDEN', { detail: 'Your role may not print slips.' });
    }
    const read = await this.scope.run(actor, async (tx) => {
      const detail: BookingDetail = await getBookingDetail(tx, actor, bookingId);
      if (!PRINTABLE_STATES.has(detail.common.status)) {
        throw new DomainError('INVALID_STATE_TRANSITION', {
          detail: 'There are no slips to print in this state.',
          meta: { currentState: detail.common.status },
        });
      }
      const samples = await listBookingSamples(tx, bookingId);
      await recordSlipPrint(tx, {
        booking: {
          id: detail.common.id,
          customerOrgId: detail.refs.customerOrgId,
          labOrgId: detail.refs.labOrgId,
          labSiteId: detail.refs.labSiteId,
        },
        slips: samples.length,
        userId: actor.userId,
        role,
        format,
        now: this.clock.now(),
      });
      return { detail, samples };
    });
    const { detail, samples } = read;
    const pdf = await renderSlipsPdf(
      samples.map((sample) => ({
        sampleRef: sample.sampleRef,
        bookingNo: detail.common.bookingNo,
        batchNo: sample.batchNo,
        seqNo: sample.seqNo,
        total: samples.length,
        labSiteName: detail.common.labSite.name,
      })),
      format,
    );
    return { bookingNo: detail.common.bookingNo, pdf };
  }
}
