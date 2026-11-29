import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { loadBooking } from '@/features/lab-desk/desk-data';
import { deadline } from '@/features/lab-desk/desk-view';
import { PayButton } from '@/features/payment/PayForms';
import { PAY_ROLES } from '@/features/payment/pay-model';
import { t } from '@/lib/i18n';
import messages from '../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('pay.title')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * Pay for an accepted booking (board L1, the first state): what is owed, by when, and the button
 * that starts a payment. The amount shown is the booking total for reading; the API charges the
 * total it holds, never a figure from this page. Who may pay is the API's decision (a requester
 * only when the organisation allows it), so a refused role gets the API's answer as a message.
 */
export default async function PayPage({ params }: { params: Promise<{ id: string }> }) {
  const access = await gate(PAY_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const read = isUuid(id) ? await loadBooking(access.token, id) : ({ kind: 'not-found' } as const);
  if (read.kind !== 'ok' || read.booking.viewerParty !== 'CUSTOMER') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={read.kind === 'unavailable' ? t('book.detailErrorTitle') : t('book.notFound')}
          action={
            <Button asChild variant="secondary">
              <Link href="/bookings">{t('book.detailBack')}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const { booking } = read;
  const self = `/bookings/${booking.id}`;
  if (booking.status !== 'ACCEPTED') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind="empty"
          title={t('pay.notPayableTitle')}
          action={
            <Button asChild variant="secondary">
              <Link href={self}>{t('pay.backToBooking')}</Link>
            </Button>
          }
        >
          <p>{t('pay.notPayableText')}</p>
        </StatePanel>
      </div>
    );
  }
  const total = formatMoney(booking.total);
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href="/bookings">{t('book.detailBack')}</Link> ›{' '}
        <Link href={self} className="font-mono">
          {booking.bookingNo}
        </Link>
      </nav>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('pay.title')}</h1>
        <p className="text-sm text-text-muted">
          {booking.labSnapshot.siteName} · {booking.itemName}
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <section className="flex min-w-0 flex-[2_1_28rem] flex-col gap-3">
          <Card className="flex flex-col gap-2 p-4">
            <div className="flex justify-between">
              <span>{t('pay.tests', { count: booking.lines.length })}</span>
              <span className="tabular-nums">{formatMoney(booking.subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm text-text-muted">
              <span>{t('pay.gst')}</span>
              <span className="tabular-nums">{formatMoney(booking.gst)}</span>
            </div>
            <hr className="border-border" />
            <div className="flex justify-between text-lg font-semibold">
              <span>{t('pay.toPay')}</span>
              <span className="tabular-nums">{total}</span>
            </div>
          </Card>
          <Alert tone="warning">{t('pay.payBy', { time: deadline(booking.paymentDueAt) })}</Alert>
          <p>{t('pay.secureNote')}</p>
          <PayButton
            text={messages.pay}
            bookingId={booking.id}
            label={t('pay.payAmount', { amount: total })}
            initialKey={randomUUID()}
          />
        </section>
        <aside className="flex flex-[1_1_16rem] flex-col gap-2 rounded-md bg-surface-raised p-4 text-sm">
          <p>{t('pay.whoCanPay')}</p>
          <Link href={self}>{t('pay.backToBooking')}</Link>
        </aside>
      </div>
    </div>
  );
}
