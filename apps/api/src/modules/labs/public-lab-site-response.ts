import type { components } from '@labconnect/api-contract';
import { CURRENCY, paiseToJson } from '@labconnect/shared';
import type {
  PublicLinePriceView,
  PublicScopeLineItem,
  PublicScopePage,
  PublicSlotPage,
  PublicSiteAccreditation,
  PublicSiteProfile,
} from '@labconnect/core';

type Schemas = components['schemas'];
export type PublicLabSite = Schemas['PublicLabSite'];
type PublicAccreditation = Schemas['PublicAccreditation'];
export type PublicScopeLineList = Schemas['PublicScopeLineList'];
export type PublicSlotList = Schemas['PublicSlotList'];
type Money = Schemas['Money'];
type PublicScopeLine = Schemas['PublicScopeLine'];
type ScopeSiteType = PublicScopeLine['siteType'];

function accreditation(source: PublicSiteAccreditation): PublicAccreditation {
  return {
    certificateNo: source.certificateNo,
    accreditationBody: { code: source.bodyCode, name: source.bodyName },
    standard: { code: source.standardCode, name: source.standardName },
    labCategory: source.labCategory,
    validFrom: source.validFrom,
    validTo: source.validTo,
    status: source.status,
    statusAsOf: source.statusAsOf,
    verificationUrl: source.verificationUrl,
  };
}

/**
 * The directory's profile as the `getPublicLabSite` response (`PublicLabSite`). The profile type
 * carries only public fields, so this is a rename: nothing private can be dropped here because
 * the service never read it.
 */
export function toPublicLabSite(profile: PublicSiteProfile): PublicLabSite {
  return {
    id: profile.labSiteId,
    siteCode: profile.siteCode,
    name: profile.name,
    address: profile.address,
    location: profile.location,
    listingStatus: profile.listingStatus,
    rating: { average: profile.ratingAverage, count: profile.ratingCount },
    accreditations: profile.accreditations.map(accreditation),
    receivingHours: profile.receivingHours,
  };
}

const money = (paise: bigint): Money => ({ amountPaise: paiseToJson(paise), currency: CURRENCY });

function scopeLine(line: PublicScopeLineItem): PublicScopeLine {
  return {
    id: line.scopeLineId,
    certificateNo: line.certificateNo,
    discipline: line.discipline,
    group: line.group,
    product: line.product,
    parameter: line.parameter,
    method: line.method,
    methodText: line.methodText,
    rangeText: line.rangeText,
    // The column is the `scope_site_type` enum, which the contract mirrors (test/enums.test.ts).
    siteType: line.siteType as ScopeSiteType,
    temporarilyUnavailable: line.temporarilyUnavailable,
  };
}

function linePrice(price: PublicLinePriceView): Schemas['PublicLinePrice'] {
  return {
    price: money(price.pricePaise),
    samplePrep: money(price.samplePrepPaise),
    gstRateBp: price.gstRateBp,
    sampleQty: price.sampleQty,
    sampleUnit: price.sampleUnit,
    packagingInstructions: price.packagingInstructions,
    tatDays: price.tatDays,
    isAvailable: price.isAvailable,
  };
}

/** The directory's scope page as the `listPublicScopeLines` response. `limit` is the request's. */
export function toPublicScopeLineList(page: PublicScopePage, limit: number): PublicScopeLineList {
  return {
    data: page.lines.map((line) => ({
      scopeLine: scopeLine(line.scopeLine),
      price: line.price === null ? null : linePrice(line.price),
    })),
    page: { nextCursor: page.nextCursor, limit },
  };
}

/** The directory's slot page as the `listPublicSlots` response. No capacity figures exist to drop. */
export function toPublicSlotList(page: PublicSlotPage, limit: number): PublicSlotList {
  return {
    data: page.slots.map((slot) => ({
      id: slot.slotId,
      date: slot.date,
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
      discipline: slot.discipline,
    })),
    page: { nextCursor: page.nextCursor, limit },
  };
}
