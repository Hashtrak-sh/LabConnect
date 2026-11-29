import { Alert, Button, Card, formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { CUSTOMER_ROLES } from '@/features/booking-flow/book-model';
import { isUuid } from '@/features/common/problem';
import { ReturnPoll } from '@/features/payment/PayForms';
import { loadReturnStatus } from '@/features/payment/pay-data';
import { RETURN_POLL_MS, returnState, triesOf } from '@/features/payment/pay-model';
import { t } from '@/lib/i18n';

export const metadata: Metadata = {
  title: `${t('pay.returnTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Where the browser lands after the checkout (board L1, return states). It reads the order from
 * the API (`getPaymentReturnStatus`) and nothing else: whatever the payment page appended to the
 * address is ignored, and this page never marks a booking paid. While the order is pending it
 * looks again every two seconds, then says "timed out" with "Check again".
 */
export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(CUSTOMER_ROLES);
  if (!access.ok) return access.panel;
  const query = await searchParams;
  const orderRef = single(query.orderRef);
  const tries = triesOf(single(query.tries));
  const read = isUuid(orderRef)
    ? await loadReturnStatus(access.token, orderRef)
    : ({ kind: 'not-found' } as const);
  if (read.kind !== 'ok') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={read.kind === 'unavailable' ? t('pay.returnError') : t('pay.returnNotFound')}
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
  const booking = `/bookings/${order.bookingId}`;
  const state = returnState(order.status, tries, single(query.back) === '1');

  let body: React.ReactNode;
  switch (state) {
    case 'confirming':
      body = (
        <>
          <ReturnPoll
            nextHref={`/payments/return?orderRef=${order.id}&tries=${String(tries + 1)}`}
            delayMs={RETURN_POLL_MS}
          />
          <Alert tone="info">
            <p className="font-semibold" role="status">
              {t('pay.confirmingTitle')}
            </p>
            <p>{t('pay.confirmingText')}</p>
          </Alert>
        </>
      );
      break;
    case 'paid':
      body = (
        <>
          <Alert tone="success">
            <p className="font-semibold">{t('pay.paidTitle')}</p>
            <p>{t('pay.paidText', { amount: formatMoney(order.amount) })}</p>
          </Alert>
          <Button asChild>
            <Link href={`${booking}/handover`}>{t('pay.openHandover')}</Link>
          </Button>
        </>
      );
      break;
    case 'failed':
      body = (
        <>
          <Alert tone="danger">
            <p className="font-semibold">{t('pay.failedTitle')}</p>
            <p>{t('pay.failedText')}</p>
          </Alert>
          <Button asChild>
            <Link href={`${booking}/pay`}>{t('pay.tryAgain')}</Link>
          </Button>
        </>
      );
      break;
    case 'not-completed':
      body = (
        <>
          <Alert tone="warning">
            <p className="font-semibold">{t('pay.notCompletedTitle')}</p>
            <p>{t('pay.notCompletedText')}</p>
          </Alert>
          <Button asChild>
            <Link href={`${booking}/pay`}>{t('pay.payNow')}</Link>
          </Button>
        </>
      );
      break;
    case 'timed-out':
      body = (
        <>
          <Alert tone="warning">
            <p className="font-semibold">{t('pay.timedOutTitle')}</p>
            <p>{t('pay.timedOutText')}</p>
          </Alert>
          <Button asChild>
            <Link href={`/payments/return?orderRef=${order.id}`}>{t('pay.checkAgain')}</Link>
          </Button>
        </>
      );
      break;
  }

  return (
    <div className="mx-auto flex max-w-lg flex-col gap-4 py-6">
      <h1 className="text-2xl font-semibold">{t('pay.returnTitle')}</h1>
      <Card className="flex flex-col gap-4 p-4">{body}</Card>
      <Link href={booking}>{t('pay.viewBooking')}</Link>
    </div>
  );
}
