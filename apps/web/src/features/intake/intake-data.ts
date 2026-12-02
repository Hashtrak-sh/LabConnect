import type { components } from '@labconnect/api-contract';
import { api } from '@/lib/api';

export type Intake = components['schemas']['Intake'];
export interface TaxonomyNode {
  code: string;
  name: string;
}

/** The booking's intakes, newest first (`listBookingIntakes`), or `null` when they cannot be read. */
export async function loadIntakes(token: string, bookingId: string): Promise<Intake[] | null> {
  try {
    const { data } = await api(token).GET('/bookings/{id}/intakes', {
      params: { path: { id: bookingId } },
    });
    return data?.intakes ?? null;
  } catch {
    return null;
  }
}

/** The active hold reasons, or none. */
export async function loadHoldReasons(): Promise<TaxonomyNode[]> {
  try {
    const { data } = await api().GET('/public/taxonomies/{code}/nodes', {
      params: { path: { code: 'HOLD_REASON' } },
    });
    return (data?.data ?? []).map((node) => ({ code: node.code, name: node.name }));
  } catch {
    return [];
  }
}
