import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, formatDate, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { deadline, slotLabel } from '@/features/lab-desk/desk-view';
import { ReceivingHours } from '@/features/payment/handover-view';
import { loadHandover } from '@/features/payment/pay-data';
import { HANDOVER_ROLES, SLIP_STATES } from '@/features/payment/pay-model';
import { IN_TRANSIT } from '@/features/intake/intake-model';
import { DispatchForm } from '@/features/intake/IntakeForms';
import { loadBooking } from '@/features/lab-desk/desk-data';
import { istToday } from '@/features/testing/testing-model';
import { t } from '@/lib/i18n';
import messages from '../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('pay.handoverTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * The delivery of a paid booking (F-01 to F-04): where and by when the sample is due, the samples
 * with their slips, and how it was sent. The customer brings it or uses their own courier.
 */
export default async function HandoverPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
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
  const { dispatch } = handover;
  const sent = (await searchParams).sent === '1';
  // The dispatch names the booking's version, which the handover does not carry.
  const booking = IN_TRANSIT.includes(handover.status) ? await loadBooking(access.token, id) : null;
  const printable = (SLIP_STATES as readonly string[]).includes(handover.status);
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
            {t('pay.bringBy', { time: deadline(handover.dropDeadlineAt) })}
          </p>
          {slot !== null && <p>{t('pay.yourSlot', { slot })}</p>}
        </Alert>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <section className="flex min-w-0 flex-[2_1_28rem] flex-col gap-4">
          <Card className="flex flex-col gap-2 p-4">
            <h2 className="text-lg font-semibold">{t('pay.beforeYouGo')}</h2>
            <ol className="list-decimal space-y-1 pl-5">
              <li>{t('pay.stepSlips')}</li>
              <li>{t('pay.stepPack')}</li>
              <li>{t('pay.stepSend')}</li>
            </ol>
            {handover.submissionInstructions !== null && (
              <div className="mt-2">
                <h3 className="font-medium">{t('pay.labInstructions')}</h3>
                <p className="whitespace-pre-line text-sm">{handover.submissionInstructions}</p>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-lg font-semibold">{t('pay.samplesTitle')}</h2>
            <ul className="flex flex-col gap-2">
              {handover.samples.map((sample) => (
                <li
                  key={sample.id}
                  className="flex items-center justify-between gap-3 border-b border-border pb-2 last:border-0"
                >
                  <span className="font-mono">{sample.sampleRef}</span>
                  <span>{t('intake.batchLine', { batch: sample.batchNo })}</span>
                </li>
              ))}
            </ul>
            {printable && (
              <p className="flex flex-wrap gap-3">
                <a href={`${self}/slips.pdf?format=A4`} download>
                  {t('pay.slipsA4')}
                </a>
                <a href={`${self}/slips.pdf?format=THERMAL_50x25`} download>
                  {t('pay.slipsThermal')}
                </a>
              </p>
            )}
            <p className="text-sm text-text-muted">{t('pay.slipsNote')}</p>
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-lg font-semibold">{t('intake.dispatchTitle')}</h2>
            {sent && <Alert tone="success">{t('intake.dispatchSent')}</Alert>}
            {dispatch !== null && (
              <p>
                {dispatch.mode === 'COURIER'
                  ? t('intake.dispatchLine', {
                      courier: dispatch.courierName ?? '',
                      awb: dispatch.awbNo ?? '',
                      date: formatDate(dispatch.expectedArrival),
                    })
                  : t('intake.dispatchInPerson', { date: formatDate(dispatch.expectedArrival) })}
              </p>
            )}
            {booking?.kind === 'ok' && (
              <DispatchForm
                text={messages.intake}
                bookingId={id}
                etag={booking.etag}
                initialKey={randomUUID()}
                reloadHref={`${self}/handover`}
                minDate={istToday(new Date())}
                correction={handover.status === 'SHIPPED'}
              />
            )}
          </Card>
        </section>

        <aside className="flex flex-[1_1_18rem] flex-col gap-4">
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
