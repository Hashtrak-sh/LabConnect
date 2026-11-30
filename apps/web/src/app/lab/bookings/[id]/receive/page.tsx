import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { loadBooking } from '@/features/lab-desk/desk-data';
import { BookingStatusBadge } from '@/features/lab-desk/desk-view';
import { clearScansAction } from '@/features/receipt/receipt-actions';
import { loadTaxonomy } from '@/features/receipt/receipt-data';
import { CART_COOKIE, MAKER_ROLES, readCart } from '@/features/receipt/receipt-model';
import { ReceiptForm, ScanPanel } from '@/features/receipt/ReceiptForms';
import { t } from '@/lib/i18n';
import messages from '../../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('receipt.receiveButton')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The lab counter for one booking (boards D1, M2, M3): the Maker scans the package QR codes (or
 * types the package codes), checks the sample, adds photos and submits the receipt for a Checker.
 * The scans are kept in this browser between page loads; the API checks each one again on submit.
 * It opens from the booking, so the site is the booking's: a scan of another booking at this site
 * moves to that booking.
 */
export default async function ReceivePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(MAKER_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const query = await searchParams;
  const read = isUuid(id) ? await loadBooking(access.token, id) : ({ kind: 'not-found' } as const);
  if (read.kind !== 'ok' || read.booking.viewerParty !== 'LAB') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={
            read.kind === 'unavailable'
              ? t('labDesk.detailErrorTitle')
              : t('receipt.noticeNotFound')
          }
          action={
            <Button asChild variant="secondary">
              <Link href="/lab/inbox">{t('labDesk.detailBack')}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const { booking } = read;
  const self = `/lab/bookings/${booking.id}`;
  const waitingForReplacement =
    booking.status === 'ON_HOLD' && booking.holdCase?.decision === 'REPLACE';
  const receiving = booking.status === 'HANDOVER_SET' || waitingForReplacement;
  const jar = await cookies();
  const stored = readCart(jar.get(CART_COOKIE)?.value);
  const cart = stored !== null && stored.bookingId === booking.id ? stored : null;
  const scanned = single(query.scanned);
  const conditions = receiving && cart !== null ? await loadTaxonomy('SAMPLE_CONDITION') : [];
  const text = messages.receipt;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href={self}>{booking.bookingNo}</Link> › {t('receipt.receiveButton')}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          {t('receipt.receiveTitle', { bookingNo: booking.bookingNo })}
        </h1>
        <BookingStatusBadge status={booking.status} />
      </div>
      <p className="text-text-muted">
        {booking.customerDisplayName} · {booking.itemName}
        {booking.batchNo === null ? '' : ` · ${booking.batchNo}`}
      </p>
      {!receiving && <Alert tone="info">{t('receipt.scanNotWaiting')}</Alert>}
      {receiving && (
        <>
          <p>{t('receipt.receiveIntro')}</p>
          {waitingForReplacement && <Alert tone="info">{t('receipt.replacementAwaited')}</Alert>}
          {scanned !== undefined && (
            <Alert tone="success" role="status">
              {scanned === 'booking'
                ? t('receipt.scannedBooking')
                : t('receipt.scannedPackage', { seq: scanned })}
            </Alert>
          )}
          <Card className="p-4">
            <ScanPanel
              text={text}
              bookingId={booking.id}
              siteId={booking.labSite.id}
              initialKey={randomUUID()}
            />
          </Card>
          <Card className="flex flex-col gap-2 p-4">
            <h2 className="text-lg font-semibold">
              {t('receipt.packagesTitle', {
                count: String(cart?.packages.length ?? 0),
                expected: String(booking.declaredPackageCount),
              })}
            </h2>
            {cart === null || cart.packages.length === 0 ? (
              <p className="text-text-muted">{t('receipt.noPackagesYet')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {cart.packages.map((item) => (
                  <li key={item.packageId}>
                    {t('receipt.packageRow', {
                      seq: String(item.seqNo),
                      total: String(item.total),
                    })}
                    {item.topUp ? ` · ${t('receipt.packageTopUp')}` : ''}
                    {item.manual ? ` · ${t('receipt.packageManual')}` : ''}
                  </li>
                ))}
              </ul>
            )}
            {cart !== null && (
              <form action={clearScansAction}>
                <input type="hidden" name="bookingId" value={booking.id} />
                <Button type="submit" variant="link">
                  {t('receipt.startAgain')}
                </Button>
              </form>
            )}
          </Card>
          {cart !== null && cart.packages.length > 0 && (
            <Card className="p-4">
              <ReceiptForm
                text={text}
                bookingId={booking.id}
                initialKey={randomUUID()}
                conditions={conditions}
                packageCount={cart.packages.length}
                reloadHref={`${self}/receive`}
              />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
