import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { FakeCheckoutForm } from '@/features/payment/PayForms';
import { loadReturnStatus } from '@/features/payment/pay-data';
import { PAY_ROLES } from '@/features/payment/pay-model';
import { t } from '@/lib/i18n';
import messages from '../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('pay.checkoutTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * The checkout of the fake gateway (OQ-01): it stands in for the payment provider's hosted page,
 * which board L1 leaves undrawn on purpose. It says plainly that it is a test page and shows no
 * provider, card or bank. Its buttons end the order through `setFakePaymentOutcome`, which the
 * API answers with 404 unless the fake gateway runs, so this page cannot pay for real anywhere.
 */
export default async function FakeCheckoutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(PAY_ROLES);
  if (!access.ok) return access.panel;
  const raw = (await searchParams).orderRef;
  const orderRef = Array.isArray(raw) ? raw[0] : raw;
  const read = isUuid(orderRef)
    ? await loadReturnStatus(access.token, orderRef)
    : ({ kind: 'not-found' } as const);
  if (read.kind !== 'ok' || read.value.gateway !== 'FAKE') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={read.kind === 'ok' ? t('pay.checkoutUnavailable') : t('pay.checkoutNotFound')}
          action={
            <Button asChild variant="secondary">
              <Link href="/bookings">{t('book.detailBack')}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const order = read.value;
  const amount = formatMoney(order.amount);
  return (
    <div className="mx-auto flex max-w-lg flex-col gap-4 py-6">
      <h1 className="text-2xl font-semibold">{t('pay.checkoutTitle')}</h1>
      <Alert tone="info">{t('pay.checkoutNote')}</Alert>
      <Card className="flex flex-col gap-4 p-4">
        <div className="flex justify-between text-lg font-semibold">
          <span>{t('pay.checkoutAmount')}</span>
          <span className="tabular-nums">{amount}</span>
        </div>
        {order.status === 'PENDING' ? (
          <FakeCheckoutForm
            text={messages.pay}
            orderRef={order.id}
            amountLabel={amount}
            initialKey={randomUUID()}
          />
        ) : (
          <>
            <Alert tone="info">{t('pay.checkoutFinished')}</Alert>
            <Button asChild variant="secondary">
              <Link href={`/payments/return?orderRef=${order.id}`}>{t('pay.returnTitle')}</Link>
            </Button>
          </>
        )}
      </Card>
    </div>
  );
}
