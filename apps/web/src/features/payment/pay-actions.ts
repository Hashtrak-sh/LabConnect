'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { actionGate } from '@/features/access/access';
import { formKey, isUuid, readProblem } from '@/features/common/problem';
import { api } from '@/lib/api';
import { checkoutHref, PAY_ROLES, payNotice, type PayNotice } from './pay-model';

export interface PayState {
  notice?: PayNotice;
  key: string;
}

/**
 * "Pay" on the pay page (board L1): `createPaymentOrder` with the form's idempotency key (a double
 * click is one attempt), then off to the order's checkout. The amount is never sent: the API
 * takes the booking total.
 */
export async function startPaymentAction(_previous: PayState, form: FormData): Promise<PayState> {
  const refused = (notice: PayNotice): PayState => ({ notice, key: randomUUID() });
  const gate = await actionGate(PAY_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const id = form.get('bookingId');
  if (!isUuid(id)) return refused('not-payable');
  const { data, response, error } = await api(gate.token).POST('/bookings/{id}/payments', {
    params: { path: { id }, header: { 'Idempotency-Key': formKey(form.get('key')) } },
  });
  if (data !== undefined) {
    const href = checkoutHref(data);
    if (href === null) return refused('unavailable');
    redirect(href);
  }
  return refused(payNotice(readProblem(response, error)));
}

export interface FakeCheckoutState {
  notice?: 'signed-out' | 'forbidden' | 'not-found' | 'finished' | 'failed';
  key: string;
}

/**
 * The test checkout page's buttons (fake gateway only, never in production): "Pay" and "Decline"
 * finish the order through `setFakePaymentOutcome`; "Go back without paying" just returns. Each
 * ends on the return page, which reads the result from the API.
 */
export async function fakeCheckoutAction(
  _previous: FakeCheckoutState,
  form: FormData,
): Promise<FakeCheckoutState> {
  const refused = (notice: NonNullable<FakeCheckoutState['notice']>): FakeCheckoutState => ({
    notice,
    key: randomUUID(),
  });
  const gate = await actionGate(PAY_ROLES);
  if (!gate.ok) return refused(gate.reason === 'unavailable' ? 'failed' : gate.reason);
  const orderId = form.get('orderRef');
  const outcome = form.get('outcome');
  if (!isUuid(orderId)) return refused('not-found');
  const back = `/payments/return?orderRef=${orderId}`;
  if (outcome === 'BACK') redirect(`${back}&back=1`);
  if (outcome !== 'CAPTURED' && outcome !== 'FAILED') return refused('failed');
  const { response } = await api(gate.token).POST('/payment-orders/{id}/fake-outcome', {
    params: { path: { id: orderId }, header: { 'Idempotency-Key': formKey(form.get('key')) } },
    body: { outcome },
  });
  if (response.ok) redirect(back);
  if (response.status === 401) return refused('signed-out');
  if (response.status === 403) return refused('forbidden');
  if (response.status === 404) return refused('not-found');
  if (response.status === 409) return refused('finished');
  return refused('failed');
}
