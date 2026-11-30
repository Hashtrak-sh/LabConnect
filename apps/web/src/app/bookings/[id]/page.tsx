import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, formatDateTime, formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { hasAnyRole } from '@/features/access/roles';
import { EditRequestForm, WithdrawForm } from '@/features/booking-flow/ChangeForms';
import {
  BOOKER_ROLES,
  CUSTOMER_ROLES,
  editable,
  withdrawable,
} from '@/features/booking-flow/book-model';
import { isUuid } from '@/features/common/problem';
import { PAY_ROLES } from '@/features/payment/pay-model';
import { loadBooking } from '@/features/lab-desk/desk-data';
import {
  BookingStatusBadge,
  deadline,
  slotLabel,
  statusLabel,
} from '@/features/lab-desk/desk-view';
import { HoldDecisionForm } from '@/features/receipt/ReceiptForms';
import { type CustomerReportView, loadReport, loadTimeline } from '@/features/report/report-data';
import { CustomerReport, Timeline } from '@/features/report/report-view';
import { t } from '@/lib/i18n';
import messages from '../../../../messages/en.json';

/** States in which the customer has a released report. */
const RELEASED_STATES = new Set(['REPORT_RELEASED', 'DISPUTED', 'COMPLETED']);

export const metadata: Metadata = {
  title: `${t('book.listTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The customer's booking (boards K4, C7, M1): where it stands and what to do next, the tests and
 * the total, the slot and the timeline. While the lab has not decided, the owner or a Customer
 * Admin can edit or withdraw it (`?change=edit|withdraw`, one form at a time, no JavaScript
 * needed); a counter-offer links to its answer page (C4).
 */
export default async function BookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(CUSTOMER_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const query = await searchParams;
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
  const { booking, etag } = read;
  const self = `/bookings/${booking.id}`;
  // The owner or a Customer Admin may change it (contract: updateBooking, cancelBooking); a
  // colleague requester or Customer Finance only reads it.
  const booker =
    hasAnyRole(access.user, ['CUSTOMER_ADMIN']) ||
    (hasAnyRole(access.user, BOOKER_ROLES) && booking.requester.userId === access.user.id);
  const change = single(query.change);
  const text = messages.book;
  // The released report (board M9) and the full timeline (board C7, I5-LAB-05).
  const report = RELEASED_STATES.has(booking.status)
    ? ((await loadReport(access.token, booking.id)) as CustomerReportView | null)
    : null;
  const timeline = await loadTimeline(access.token, booking.id);

  let banner: string | null = null;
  if (single(query.submitted) === '1') banner = t('book.submitted');
  else if (single(query.edited) === '1') banner = t('book.edited');
  else if (single(query.withdrawn) === '1') banner = t('book.withdrawn');
  else if (single(query.hold) === 'proceed') banner = t('receipt.holdProceeded');
  else if (single(query.hold) === 'replace') banner = t('receipt.holdReplacing');

  let state: React.ReactNode;
  switch (booking.status) {
    case 'REQUESTED':
      state = (
        <Alert tone="info">
          {t('book.waitingLab', { time: deadline(booking.labDecisionDueAt) })}
        </Alert>
      );
      break;
    case 'COUNTERED':
      state = (
        <Alert tone="warning">
          <p>
            {t('book.counterWaiting', { time: deadline(booking.counterOffer?.expiresAt ?? null) })}
          </p>
          <Link href={`${self}/counter`}>{t('book.respond')}</Link>
        </Alert>
      );
      break;
    case 'ACCEPTED':
      state = (
        <Alert tone="warning">
          <p>{t('book.acceptedPay', { time: deadline(booking.paymentDueAt) })}</p>
          {hasAnyRole(access.user, PAY_ROLES) && (
            <Button asChild className="mt-2">
              <Link href={`${self}/pay`}>
                {t('pay.payAmount', { amount: formatMoney(booking.total) })}
              </Link>
            </Button>
          )}
        </Alert>
      );
      break;
    case 'ON_HOLD': {
      const hold = booking.holdCase;
      const open = hold !== null && hold.decision === null;
      state =
        hold !== null && hold.decision === 'REPLACE' ? (
          <Alert tone="info">
            <p>{t('receipt.holdReplaceWaiting')}</p>
            {booker && <Link href={`${self}/handover`}>{t('receipt.printNewLabel')}</Link>}
          </Alert>
        ) : (
          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-lg font-semibold">{t('receipt.holdHeading')}</h2>
            {hold !== null && (
              <>
                <Alert tone="warning">
                  {t('receipt.holdDecideBy', { time: formatDateTime(hold.dueAt) })}
                </Alert>
                <p>
                  {t('receipt.holdFound', {
                    reason: [hold.reason.name, hold.details].filter(Boolean).join(' · '),
                  })}
                </p>
              </>
            )}
            {open && booker && (
              <HoldDecisionForm
                text={messages.receipt}
                bookingId={booking.id}
                etag={etag}
                initialKey={randomUUID()}
                reloadHref={self}
              />
            )}
          </Card>
        );
      break;
    }
    case 'HANDOVER_SET':
    case 'SAMPLE_RECORDED':
      state = (
        <Alert tone={booking.status === 'HANDOVER_SET' ? 'warning' : 'info'}>
          {booking.status === 'HANDOVER_SET' && (
            <p>{t('book.actionDrop', { time: deadline(booking.dropDeadlineAt) })}</p>
          )}
          {hasAnyRole(access.user, BOOKER_ROLES) && (
            <Link href={`${self}/handover`}>{t('pay.openHandover')}</Link>
          )}
        </Alert>
      );
      break;
    case 'EXPIRED_UNPAID':
      state = (
        <Alert tone="info">
          <p className="font-semibold">{t('pay.expiredUnpaidTitle')}</p>
          <p>{t('pay.expiredUnpaidText', { time: deadline(booking.paymentDueAt) })}</p>
          <Link href={`/book/${booking.labSite.id}`}>{t('pay.bookAgain')}</Link>
        </Alert>
      );
      break;
    case 'NO_SHOW':
      state = (
        <Alert tone="danger">
          <p className="font-semibold">{t('pay.noShowTitle')}</p>
          <p>{t('pay.noShowText', { time: deadline(booking.dropDeadlineAt) })}</p>
          <p>{t('pay.supportNote')}</p>
          <Link href={`/book/${booking.labSite.id}`}>{t('pay.bookAgain')}</Link>
        </Alert>
      );
      break;
    case 'REJECTED':
      state = (
        <Alert tone="danger">
          {t('book.rejected', {
            reason: [booking.rejection?.reason.name, booking.rejection?.notes]
              .filter(Boolean)
              .join(' · '),
          })}
        </Alert>
      );
      break;
    case 'EXPIRED':
      state = <Alert tone="info">{t('book.expired')}</Alert>;
      break;
    case 'CANCELLED':
      state = (
        <Alert tone="info">
          {t('book.cancelled', {
            reason: [booking.cancellation?.reason.name, booking.cancellation?.notes]
              .filter(Boolean)
              .join(' · '),
          })}
        </Alert>
      );
      break;
    default:
      state = null;
  }

  let form: React.ReactNode = null;
  if (booker && change === 'edit' && editable(booking.status)) {
    form = (
      <EditRequestForm
        text={text}
        bookingId={booking.id}
        etag={etag}
        initialKey={randomUUID()}
        cancelHref={self}
        itemName={booking.itemName}
        batchNo={booking.batchNo ?? ''}
        packages={booking.declaredPackageCount}
        trfJson={JSON.stringify({
          schemaVersion: booking.trf.schemaVersion,
          form: booking.trf.form,
          conformityRequired: booking.trf.conformityRequired,
          decisionRule: booking.trf.decisionRule,
        })}
      />
    );
  } else if (booker && change === 'withdraw' && withdrawable(booking.status)) {
    form = (
      <WithdrawForm
        text={text}
        bookingId={booking.id}
        etag={etag}
        initialKey={randomUUID()}
        cancelHref={self}
      />
    );
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href="/bookings">{t('book.detailBack')}</Link> ›{' '}
        <span className="font-mono">{booking.bookingNo}</span>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono text-2xl font-semibold">{booking.bookingNo}</h1>
        <BookingStatusBadge status={booking.status} />
      </div>
      <p className="text-text-muted">
        {booking.itemName}
        {booking.batchNo === null ? '' : ` · ${booking.batchNo}`} · {booking.labSnapshot.siteName}
      </p>
      {banner !== null && <Alert tone="success">{banner}</Alert>}
      {state}
      {form !== null ? (
        <Card className="p-4">{form}</Card>
      ) : (
        booker &&
        (editable(booking.status) || withdrawable(booking.status)) && (
          <div className="flex flex-wrap gap-2">
            {editable(booking.status) && (
              <Button asChild variant="secondary">
                <Link href={`${self}?change=edit`}>{t('book.editAction')}</Link>
              </Button>
            )}
            {withdrawable(booking.status) && (
              <Button asChild variant="secondary">
                <Link href={`${self}?change=withdraw`}>{t('book.withdrawAction')}</Link>
              </Button>
            )}
          </div>
        )
      )}
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-lg font-semibold">{t('book.tests')}</h2>
        <table className="w-full text-sm">
          <tbody>
            {booking.lines.map((line) => (
              <tr key={line.id} className="border-b border-border">
                <th scope="row" className="py-1 text-left font-normal">
                  {line.snapshot.parameter.name}
                  {line.snapshot.method === null ? '' : ` · ${line.snapshot.method.name}`}
                </th>
                <td className="py-1 text-right">{formatMoney(line.unitPrice)}</td>
              </tr>
            ))}
            <tr>
              <th scope="row" className="py-1 text-left font-normal">
                {t('book.gst')}
              </th>
              <td className="py-1 text-right">{formatMoney(booking.gst)}</td>
            </tr>
            <tr>
              <th scope="row" className="py-1 text-left">
                {t('book.total')}
              </th>
              <td className="py-1 text-right font-semibold">{formatMoney(booking.total)}</td>
            </tr>
          </tbody>
        </table>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-text-muted">{t('book.lab')}</dt>
            <dd>{booking.labSnapshot.siteName}</dd>
          </div>
          <div>
            <dt className="text-sm text-text-muted">{t('book.slot')}</dt>
            <dd>{slotLabel(booking.slot) ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-sm text-text-muted">{t('book.packagesFact')}</dt>
            <dd>{booking.declaredPackageCount}</dd>
          </div>
        </dl>
      </Card>
      {report?.party === 'CUSTOMER' && report.currentReleasedVersionId !== null && (
        <Card className="p-4">
          <CustomerReport
            report={report}
            disputeWindowEndsAt={
              booking.status === 'REPORT_RELEASED' ? booking.disputeWindowEndsAt : null
            }
          />
        </Card>
      )}
      <Card className="flex flex-col gap-2 p-4">
        <h2 className="text-lg font-semibold">{t('book.timeline')}</h2>
        {timeline !== null ? (
          <Timeline entries={timeline} />
        ) : (
          <ol className="flex flex-col gap-1">
            {booking.statusHistory.map((change) => (
              <li key={`${change.transitionId}-${change.occurredAt}`} className="text-sm">
                <span className="font-medium">{statusLabel(change.toStatus)}</span>
                <span className="text-text-muted"> · {formatDateTime(change.occurredAt)}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
