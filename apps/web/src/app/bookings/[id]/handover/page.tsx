import { Alert, Button, Card, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { deadline, slotLabel } from '@/features/lab-desk/desk-view';
import { QrImage, ReceivingHours } from '@/features/payment/handover-view';
import { loadHandover } from '@/features/payment/pay-data';
import { HANDOVER_ROLES, LABEL_STATES, shortCodeLabel } from '@/features/payment/pay-model';
import { t } from '@/lib/i18n';

export const metadata: Metadata = {
  title: `${t('pay.handoverTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * The handover of a paid booking (board C6): where and by when to drop the sample, the packages
 * with their codes, the booking QR for the counter, the lab's address, hours and desk. Self-drop
 * only: there is no pickup (CD-10). The QR payloads carry ids and a signature only.
 */
export default async function HandoverPage({ params }: { params: Promise<{ id: string }> }) {
  const access = await gate(HANDOVER_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const read = isUuid(id) ? await loadHandover(access.token, id) : ({ kind: 'not-found' } as const);
  const self = `/bookings/${id}`;
  if (read.kind !== 'ok') {
    const notYet = read.kind === 'not-yet';
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={
            notYet
              ? t('pay.handoverNotYet')
              : read.kind === 'unavailable'
                ? t('pay.handoverError')
                : t('book.notFound')
          }
          action={
            <Button asChild variant="secondary">
              <Link href={isUuid(id) ? self : '/bookings'}>
                {isUuid(id) ? t('pay.backToBooking') : t('book.detailBack')}
              </Link>
            </Button>
          }
        />
      </div>
    );
  }
  const handover = read.value;
  const count = handover.packages.length;
  const printable = (LABEL_STATES as readonly string[]).includes(handover.status);
  const slot = slotLabel(handover.slot);
  const site = handover.labSite;
  const mapHref =
    site.location === null
      ? null
      : `https://www.openstreetmap.org/?mlat=${String(site.location.lat)}&mlon=${String(site.location.lng)}#map=17/${String(site.location.lat)}/${String(site.location.lng)}`;
  const address = [
    site.address.line1,
    site.address.line2,
    [...new Set([site.address.city, site.address.district].filter(Boolean))].join(', '),
    `${site.address.stateCode} ${site.address.pincode}`,
  ].filter((part): part is string => part !== null && part !== '');

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href="/bookings">{t('book.detailBack')}</Link> ›{' '}
        <Link href={self} className="font-mono">
          {handover.bookingNo}
        </Link>
      </nav>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('pay.handoverTitle')}</h1>
        {handover.status === 'HANDOVER_SET' && (
          <p className="font-medium text-success">{t('pay.handoverReady')}</p>
        )}
      </div>
      {handover.status === 'HANDOVER_SET' && (
        <Alert tone="warning">
          <p className="font-semibold">
            {count === 1
              ? t('pay.bringOneBy', { time: deadline(handover.dropDeadlineAt) })
              : t('pay.bringBy', { count, time: deadline(handover.dropDeadlineAt) })}
          </p>
          {slot !== null && <p>{t('pay.yourSlot', { slot })}</p>}
        </Alert>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <section className="flex min-w-0 flex-[2_1_28rem] flex-col gap-4">
          <Card className="flex flex-col gap-2 p-4">
            <h2 className="text-lg font-semibold">{t('pay.beforeYouGo')}</h2>
            <ol className="list-decimal space-y-1 pl-5">
              <li>{t('pay.stepLabels')}</li>
              <li>{t('pay.stepPack')}</li>
              <li>{t('pay.stepCounter')}</li>
            </ol>
            {handover.submissionInstructions !== null && (
              <div className="mt-2">
                <h3 className="font-medium">{t('pay.labInstructions')}</h3>
                <p className="whitespace-pre-line text-sm">{handover.submissionInstructions}</p>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <ul className="flex flex-col gap-2">
              {handover.packages.map((pkg) => (
                <li
                  key={pkg.id}
                  className="flex items-center justify-between gap-3 border-b border-border pb-2 last:border-0"
                >
                  <span>{t('pay.packageOf', { seq: pkg.seqNo, total: pkg.totalPackages })}</span>
                  <span className="font-mono text-lg font-semibold tracking-wider">
                    {shortCodeLabel(pkg.shortCode)}
                  </span>
                </li>
              ))}
            </ul>
            {printable && (
              <Button asChild>
                <Link href={`${self}/labels`}>{t('pay.printLabels')}</Link>
              </Button>
            )}
            <p className="text-sm text-text-muted">{t('pay.labelsNote')}</p>
          </Card>
        </section>

        <aside className="flex flex-[1_1_18rem] flex-col gap-4">
          <Card className="flex flex-col items-center gap-2 p-4 text-center">
            <h2 className="text-lg font-semibold">{t('pay.bookingQrTitle')}</h2>
            <QrImage
              payload={handover.bookingQrPayload}
              label={t('pay.bookingQrLabel', { bookingNo: handover.bookingNo })}
              className="size-48"
            />
            <span className="font-mono">{handover.bookingNo}</span>
          </Card>
          <Card className="flex flex-col gap-2 p-4 text-sm">
            <h2 className="text-base font-semibold">{site.name}</h2>
            <address className="not-italic">
              {address.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </address>
            {mapHref !== null && (
              <a href={mapHref} target="_blank" rel="noopener noreferrer">
                {t('pay.openInMaps')}
              </a>
            )}
            <h3 className="mt-2 font-medium">{t('pay.receivingHours')}</h3>
            <ReceivingHours hours={handover.receivingHours} />
            {handover.labContact !== null && (
              <>
                <h3 className="mt-2 font-medium">{t('pay.desk')}</h3>
                {handover.labContact.name !== null && <p>{handover.labContact.name}</p>}
                {handover.labContact.phone !== null && (
                  <a href={`tel:${handover.labContact.phone.replaceAll(' ', '')}`}>
                    {handover.labContact.phone} · {t('pay.callDesk')}
                  </a>
                )}
                {handover.labContact.email !== null && (
                  <a href={`mailto:${handover.labContact.email}`}>{handover.labContact.email}</a>
                )}
              </>
            )}
          </Card>
        </aside>
      </div>
      <Link href={self}>{t('pay.viewBooking')}</Link>
    </div>
  );
}
