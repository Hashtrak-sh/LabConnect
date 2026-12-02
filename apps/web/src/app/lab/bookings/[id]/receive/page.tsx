import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { loadHoldReasons } from '@/features/intake/intake-data';
import { IN_TRANSIT, INTAKE_ROLES } from '@/features/intake/intake-model';
import { IntakeForm } from '@/features/intake/IntakeForms';
import { loadBooking } from '@/features/lab-desk/desk-data';
import { BookingStatusBadge } from '@/features/lab-desk/desk-view';
import { loadHandover } from '@/features/payment/pay-data';
import { t } from '@/lib/i18n';
import messages from '../../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('intake.receiveButton')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * The intake of one booking's sample (G-01 to G-04): the lab reads the slip, checks the sample,
 * adds a photo, and accepts it, asks the customer or rejects it. The API does the match.
 */
export default async function ReceivePage({ params }: { params: Promise<{ id: string }> }) {
  const access = await gate(INTAKE_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const read = isUuid(id) ? await loadBooking(access.token, id) : ({ kind: 'not-found' } as const);
  if (read.kind !== 'ok' || read.booking.viewerParty !== 'LAB') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={
            read.kind === 'unavailable' ? t('labDesk.detailErrorTitle') : t('intake.noticeNotFound')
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
  const { booking, etag } = read;
  const self = `/lab/bookings/${booking.id}`;
  const inTransit = IN_TRANSIT.includes(booking.status);
  const handover = inTransit ? await loadHandover(access.token, booking.id) : null;
  const undispatched = handover?.kind === 'ok' && handover.value.dispatch === null;
  const receiving = inTransit && !undispatched;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href={self}>{booking.bookingNo}</Link> › {t('intake.receiveButton')}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          {t('intake.receiveTitle', { bookingNo: booking.bookingNo })}
        </h1>
        <BookingStatusBadge status={booking.status} />
      </div>
      <p className="text-text-muted">
        {booking.customerDisplayName} · {booking.itemName}
      </p>
      {!receiving && (
        <Alert tone="info">{t(undispatched ? 'intake.notDispatched' : 'intake.notWaiting')}</Alert>
      )}
      {receiving && (
        <>
          <p>{t('intake.receiveIntro')}</p>
          <Card className="p-4">
            <IntakeForm
              text={messages.intake}
              bookingId={booking.id}
              etag={etag}
              initialKey={randomUUID()}
              reloadHref={`${self}/receive`}
              samples={booking.samples.map(({ id: sampleId, sampleRef }) => ({
                id: sampleId,
                sampleRef,
              }))}
              reasons={await loadHoldReasons()}
            />
          </Card>
        </>
      )}
    </div>
  );
}
