import { api } from '@/lib/api';
import type { BookingHandover, PaymentOrder } from './pay-model';

export type Read<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'not-found' | 'forbidden' | 'signed-out' | 'unavailable' | 'not-yet' };

function failure(status: number): Read<never> {
  if (status === 404 || status === 422) return { kind: 'not-found' };
  if (status === 403) return { kind: 'forbidden' };
  if (status === 401) return { kind: 'signed-out' };
  if (status === 409) return { kind: 'not-yet' };
  return { kind: 'unavailable' };
}

/** `getPaymentReturnStatus`: the order as it stands. Read-only: it never marks anything paid. */
export async function loadReturnStatus(
  token: string,
  orderId: string,
): Promise<Read<PaymentOrder>> {
  try {
    const { data, response } = await api(token).GET('/payments/return', {
      params: { query: { orderRef: orderId } },
    });
    return data === undefined ? failure(response.status) : { kind: 'ok', value: data };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** `getBookingHandover`: the drop instructions and QR codes; `not-yet` before the QR codes exist. */
export async function loadHandover(
  token: string,
  bookingId: string,
): Promise<Read<BookingHandover>> {
  try {
    const { data, response } = await api(token).GET('/bookings/{id}/handover', {
      params: { path: { id: bookingId } },
    });
    return data === undefined ? failure(response.status) : { kind: 'ok', value: data };
  } catch {
    return { kind: 'unavailable' };
  }
}
