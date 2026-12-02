import type { components } from '@labconnect/api-contract';
import { api } from '@/lib/api';
import type { BookingStatus, BookingSummary } from './book-model';

/** A priced test: its scope line and its price. */
export type PublicPriceItem = components['schemas']['PublicLinePrice'] & {
  scopeLine: components['schemas']['PublicScopeLine'];
};
export type PublicLabSite = components['schemas']['PublicLabSite'];
export type CustomerSite = components['schemas']['CustomerSite'];

/** The site's public profile, or `null` (unknown, or the API could not be reached). */
export async function loadSite(siteId: string): Promise<PublicLabSite | null> {
  try {
    const { data } = await api().GET('/public/lab-sites/{siteId}', {
      params: { path: { siteId } },
    });
    return data ?? null;
  } catch {
    return null;
  }
}

/** Every bookable price item of the site (BR-003), in the API's order; `null` when not bookable. */
export async function loadPrices(siteId: string): Promise<PublicPriceItem[] | null> {
  const items: PublicPriceItem[] = [];
  let cursor: string | null = null;
  try {
    for (let page = 0; page < 10; page += 1) {
      const query: { limit: number; cursor?: string } = { limit: 100 };
      if (cursor !== null) query.cursor = cursor;
      const result = await api().GET('/public/lab-sites/{siteId}/scope', {
        params: { path: { siteId }, query },
      });
      if (result.data === undefined) return page === 0 ? null : items;
      for (const line of result.data.data) {
        if (line.price?.isAvailable === true) {
          items.push({ ...line.price, scopeLine: line.scopeLine });
        }
      }
      cursor = result.data.page.nextCursor;
      if (cursor === null) break;
    }
    return items.length === 0 ? null : items;
  } catch {
    return null;
  }
}

/** The organisation's active sites, for "bill and report to" (FR-ONB-03). */
export async function loadCustomerSites(token: string): Promise<CustomerSite[]> {
  try {
    const { data } = await api(token).GET('/customer/sites', { params: { query: { limit: 100 } } });
    return (data?.data ?? []).filter((site) => site.status === 'ACTIVE');
  } catch {
    return [];
  }
}

/** One page of `listBookings`, newest first; `null` when the API refuses or cannot be reached. */
export async function loadBookings(
  token: string,
  options: { statuses?: readonly BookingStatus[]; cursor?: string | null; limit?: number } = {},
): Promise<{ data: BookingSummary[]; nextCursor: string | null } | null> {
  try {
    const { data } = await api(token).GET('/bookings', {
      params: {
        query: {
          ...(options.statuses === undefined ? {} : { status: [...options.statuses] }),
          ...(options.cursor === null || options.cursor === undefined
            ? {}
            : { cursor: options.cursor }),
          limit: options.limit ?? 25,
        },
      },
      querySerializer: { array: { style: 'form', explode: false } },
    });
    return data === undefined ? null : { data: data.data, nextCursor: data.page.nextCursor };
  } catch {
    return null;
  }
}
