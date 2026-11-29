import { Button, Card, formatDate, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { hasAnyRole } from '@/features/access/roles';
import { HANDOVER_ROLES, PAY_ROLES } from '@/features/payment/pay-model';
import { loadBookings } from '@/features/booking-flow/book-data';
import {
  ACTION_STATES,
  type BookingSummary,
  CUSTOMER_ROLES,
  nextAction,
} from '@/features/booking-flow/book-model';
import { BookingStatusBadge, deadline } from '@/features/lab-desk/desk-view';
import { t } from '@/lib/i18n';

export const metadata: Metadata = {
  title: `${t('book.listTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The step the customer owes on a booking, with its date, as board E1 words it. */
function actionText(booking: BookingSummary): string {
  switch (nextAction(booking.status)) {
    case 'respond':
      return t('book.actionRespond');
    case 'pay':
      return t('book.actionPay', { time: deadline(booking.paymentDueAt) });
    case 'decide-hold':
      return t('book.actionHold');
    case 'drop':
      return t('book.actionDrop', { time: deadline(booking.dropDeadlineAt) });
    default:
      return '';
  }
}

/** The booking's next date: the lab's decision, payment, drop or report, whichever applies. */
function nextDate(booking: BookingSummary): string {
  if (booking.status === 'REQUESTED') return deadline(booking.labDecisionDueAt);
  if (booking.status === 'ACCEPTED') return deadline(booking.paymentDueAt);
  if (booking.status === 'PAID' || booking.status === 'HANDOVER_SET')
    return deadline(booking.dropDeadlineAt);
  return booking.expectedReportDate === null ? '—' : formatDate(booking.expectedReportDate);
}

/**
 * "My bookings" (board E1): what needs the customer's action first, then every booking, newest
 * first, as the API pages them. A requester sees their own; admins and finance the organisation's.
 */
export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(CUSTOMER_ROLES);
  if (!access.ok) return access.panel;
  const cursor = single((await searchParams).cursor) ?? null;
  const [actions, all] = await Promise.all([
    cursor === null
      ? loadBookings(access.token, { statuses: ACTION_STATES, limit: 20 })
      : Promise.resolve(null),
    loadBookings(access.token, { cursor }),
  ]);
  if (all === null) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind="error"
          title={t('book.errorTitle')}
          action={
            <Button asChild variant="secondary">
              <Link href="/bookings">{t('book.reload')}</Link>
            </Button>
          }
        >
          <p>{t('book.errorText')}</p>
        </StatePanel>
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t('book.listTitle')}</h1>
          <p className="text-text-muted">{t('book.listIntro')}</p>
        </div>
        <Button asChild>
          <Link href="/search">{t('book.findLab')}</Link>
        </Button>
      </div>
      {actions !== null && actions.data.length > 0 && (
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="text-lg font-semibold">{t('book.needsAction')}</h2>
          <ul>
            {actions.data.map((booking) => (
              <li
                key={booking.id}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border py-2 last:border-0"
              >
                <span>
                  <span className="font-mono">{booking.bookingNo}</span> · {booking.itemName}
                </span>
                <Link
                  href={
                    booking.status === 'COUNTERED'
                      ? `/bookings/${booking.id}/counter`
                      : booking.status === 'ACCEPTED' && hasAnyRole(access.user, PAY_ROLES)
                        ? `/bookings/${booking.id}/pay`
                        : booking.status === 'HANDOVER_SET' &&
                            hasAnyRole(access.user, HANDOVER_ROLES)
                          ? `/bookings/${booking.id}/handover`
                          : `/bookings/${booking.id}`
                  }
                >
                  {actionText(booking)}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card className="flex flex-col gap-2 p-0">
        <h2 className="px-4 pt-4 text-lg font-semibold">{t('book.allBookings')}</h2>
        {all.data.length === 0 ? (
          <div className="p-4">
            <StatePanel kind="empty" title={t('book.empty')} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-text-muted">
                  <th scope="col" className="px-4 py-2">
                    {t('book.colBooking')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('book.colItem')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('book.colStatus')}
                  </th>
                  <th scope="col" className="px-4 py-2">
                    {t('book.colDue')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {all.data.map((booking) => (
                  <tr key={booking.id} className="border-b border-border">
                    <td className="px-4 py-2 font-mono">
                      <Link href={`/bookings/${booking.id}`}>{booking.bookingNo}</Link>
                    </td>
                    <td className="px-4 py-2">
                      {booking.itemName}{' '}
                      <span className="text-text-muted">· {booking.labSite.name}</span>
                    </td>
                    <td className="px-4 py-2">
                      <BookingStatusBadge status={booking.status} />
                    </td>
                    <td className="px-4 py-2">{nextDate(booking)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {all.nextCursor !== null && (
        <Link
          className="self-start"
          href={`/bookings?cursor=${encodeURIComponent(all.nextCursor)}`}
        >
          {t('book.more')}
        </Link>
      )}
    </div>
  );
}
