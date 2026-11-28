import { randomUUID } from 'node:crypto';
import { formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { BookingForm } from '@/features/booking-flow/BookingForm';
import { loadCustomerSites, loadPrices, loadSite } from '@/features/booking-flow/book-data';
import { BOOKER_ROLES } from '@/features/booking-flow/book-model';
import { loadOpenSlots } from '@/features/lab-desk/desk-data';
import { slotLabel } from '@/features/lab-desk/desk-view';
import { t } from '@/lib/i18n';
import messages from '../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('book.bookButton')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * Booking tests at one lab site (boards K1, K2, C3): the site's bookable tests with their
 * published prices, the item, sample and report details, and an open slot of the next two weeks.
 * A Customer Admin or Requester only; the API checks everything again on submit.
 */
export default async function BookPage({ params }: { params: Promise<{ siteId: string }> }) {
  const access = await gate(BOOKER_ROLES);
  if (!access.ok) return access.panel;
  const { siteId } = await params;
  const [site, prices] = isUuid(siteId)
    ? await Promise.all([loadSite(siteId), loadPrices(siteId)])
    : [null, null];
  if (site === null || prices === null || prices.length === 0) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel kind="empty" title={t('book.notBookable')} />
      </div>
    );
  }
  const [slots, sites] = await Promise.all([
    loadOpenSlots(siteId, new Date()),
    loadCustomerSites(access.token),
  ]);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 py-6">
      <h1 className="text-2xl font-semibold">{t('book.title', { lab: site.name })}</h1>
      <BookingForm
        text={messages.book}
        labSiteId={site.id}
        initialKey={randomUUID()}
        tests={prices.map((item) => {
          const method = item.scopeLine.method?.name ?? item.scopeLine.methodText;
          const test =
            method === null
              ? item.scopeLine.parameter.name
              : `${item.scopeLine.parameter.name} · ${method}`;
          return {
            scopeLineId: item.scopeLine.id,
            label: t('book.testLine', {
              test,
              price: formatMoney(item.price),
              days: item.tatDays,
            }),
          };
        })}
        slots={slots.map((slot) => ({
          id: slot.id,
          date: slot.date,
          label: slotLabel(slot) ?? slot.date,
        }))}
        sites={sites.map((customerSite) => ({ id: customerSite.id, name: customerSite.name }))}
      />
    </div>
  );
}
