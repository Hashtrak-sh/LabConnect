import type { components } from '@labconnect/api-contract';
import { api } from '@/lib/api';

export type ReceiptRecord = components['schemas']['ReceiptRecord'];
export interface TaxonomyNode {
  code: string;
  name: string;
}

/**
 * The booking's receipt records, newest version first (`listBookingReceipts`), for the lab's
 * Maker and Checker. `null` when they cannot be read (the page then shows no receipt section).
 */
export async function loadReceipts(
  token: string,
  bookingId: string,
): Promise<ReceiptRecord[] | null> {
  try {
    const { data } = await api(token).GET('/bookings/{id}/receipts', {
      params: { path: { id: bookingId } },
    });
    return data?.records ?? null;
  } catch {
    return null;
  }
}

/** The active codes of a public taxonomy (sample conditions, hold reasons), or none. */
export async function loadTaxonomy(
  code: 'SAMPLE_CONDITION' | 'HOLD_REASON',
): Promise<TaxonomyNode[]> {
  try {
    const { data } = await api().GET('/public/taxonomies/{code}/nodes', {
      params: { path: { code } },
    });
    return (data?.data ?? []).map((node) => ({ code: node.code, name: node.name }));
  } catch {
    return [];
  }
}
