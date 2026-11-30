import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, formatDate, formatMoney, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { hasAnyRole } from '@/features/access/roles';
import { isUuid } from '@/features/common/problem';
import {
  type BookingView,
  loadBooking,
  loadOpenSlots,
  loadRejectionReasons,
} from '@/features/lab-desk/desk-data';
import { DECIDER_ROLES, LAB_DESK_ROLES } from '@/features/lab-desk/desk-model';
import { AcceptForm, CounterForm, RejectForm } from '@/features/lab-desk/DecisionForms';
import { BookingStatusBadge, deadline, slotLabel } from '@/features/lab-desk/desk-view';
import { LABEL_STATES } from '@/features/payment/pay-model';
import { loadReceipts, loadTaxonomy, type ReceiptRecord } from '@/features/receipt/receipt-data';
import { CHECKER_ROLES, MAKER_ROLES } from '@/features/receipt/receipt-model';
import { ReceiptDecisionForm } from '@/features/receipt/ReceiptForms';
import { ReceiptSummary } from '@/features/receipt/receipt-view';
import {
  ETA_STATES,
  istToday,
  LINE_MOVES,
  LINE_STATES,
  TESTER_ROLES,
} from '@/features/testing/testing-model';
import { LineStatusForm, ReportDateForm, StartTestingForm } from '@/features/testing/TestingForms';
import { etagOf } from '@/features/common/problem';
import { loadReport, loadTimeline, type LabReportView } from '@/features/report/report-data';
import { hasOpenVersion } from '@/features/report/report-model';
import { StageBadge, Timeline } from '@/features/report/report-view';
import { t } from '@/lib/i18n';
import messages from '../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('labDesk.inboxTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/** States with a report to work on or show (I5-LAB-05). */
const REPORT_STATES = new Set([
  'UNDER_TEST',
  'REPORT_IN_REVIEW',
  'REPORT_RELEASED',
  'DISPUTED',
  'COMPLETED',
]);

/** States with a receipt record to show (I5-LAB-02). */
const RECEIPT_STATES = new Set([
  'SAMPLE_RECORDED',
  'ON_HOLD',
  'RECEIVED',
  'UNDER_TEST',
  'REPORT_IN_REVIEW',
  'REPORT_RELEASED',
  'DISPUTED',
  'COMPLETED',
  'CANCELLED',
]);

const LINE_STATUS_LABEL = {
  NOT_STARTED: 'testing.statusNotStarted',
  IN_PROGRESS: 'testing.statusInProgress',
  DONE: 'testing.statusDone',
  CANCELLED: 'testing.statusCancelled',
} as const;

const TESTING_DONE = {
  started: 'testing.started',
  eta: 'testing.etaChanged',
  line: 'testing.lineChanged',
} as const;

const RECEIPT_DONE = {
  recorded: 'receipt.recorded',
  approved: 'receipt.approved',
  held: 'receipt.held',
  rejected: 'receipt.rejected',
} as const;

const DECIDED = {
  accepted: 'labDesk.decidedAccepted',
  rejected: 'labDesk.decidedRejected',
  countered: 'labDesk.decidedCountered',
} as const;

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function Facts({ booking }: { booking: BookingView }) {
  const rows: [string, string][] = [
    [t('labDesk.item'), booking.itemName],
    [t('labDesk.batch'), booking.batchNo ?? '—'],
    [t('labDesk.packages'), String(booking.declaredPackageCount)],
    [t('labDesk.slot'), slotLabel(booking.slot) ?? t('labDesk.noSlot')],
    [t('labDesk.preferredDate'), formatDate(booking.preferredDropDate)],
    [t('labDesk.total'), formatMoney(booking.total)],
  ];
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-text-muted">{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Lines({ booking }: { booking: BookingView }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-text-muted">
            <th scope="col" className="px-3 py-2">
              {t('labDesk.colTest')}
            </th>
            <th scope="col" className="px-3 py-2">
              {t('labDesk.colMethod')}
            </th>
            <th scope="col" className="px-3 py-2">
              {t('labDesk.colSample')}
            </th>
            <th scope="col" className="px-3 py-2">
              {t('testing.colStatus')}
            </th>
          </tr>
        </thead>
        <tbody>
          {booking.lines.map((line) => (
            <tr key={line.id} className="border-b border-border">
              <td className="px-3 py-2">{line.snapshot.parameter.name}</td>
              <td className="px-3 py-2">
                {line.snapshot.method?.name ?? line.snapshot.methodText ?? '—'}
              </td>
              <td className="px-3 py-2">
                {line.requiredSampleQty ?? line.snapshot.sampleQty} {line.snapshot.sampleUnit.name}
              </td>
              <td className="px-3 py-2">
                {t(LINE_STATUS_LABEL[line.status])}
                {line.cancelledReason === null ? '' : ` · ${line.cancelledReason}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The lab's view of one booking (boards F5, K9). While it is REQUESTED a Checker of the site
 * decides here: accept, decline with a reason, or propose another slot and/or more sample.
 * One form at a time (`?decide=`), so the page works without JavaScript. A Maker sees the
 * booking read-only. The API decides who may act; this only hides what would be refused.
 */
export default async function LabBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(LAB_DESK_ROLES);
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
              : t('labDesk.noticeNotFound')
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
  const decider = hasAnyRole(access.user, DECIDER_ROLES);
  const decidable = booking.status === 'REQUESTED' && decider;
  const decide = single(query.decide);
  const decided = single(query.decided);
  const receiptDone = single(query.receipt);
  const receipts: ReceiptRecord[] = RECEIPT_STATES.has(booking.status)
    ? ((await loadReceipts(access.token, booking.id)) ?? [])
    : [];
  const pending = receipts.find((record) => record.decision === null);
  const conditionNames: Record<string, string> =
    receipts.length === 0
      ? {}
      : Object.fromEntries(
          (await loadTaxonomy('SAMPLE_CONDITION')).map((node) => [node.code, node.name]),
        );
  const maker = hasAnyRole(access.user, MAKER_ROLES);
  const checker = hasAnyRole(access.user, CHECKER_ROLES);
  const receivable =
    booking.status === 'HANDOVER_SET' ||
    (booking.status === 'ON_HOLD' && booking.holdCase?.decision === 'REPLACE');
  const receiptDecision = single(query.receiptDecision);
  const tester = hasAnyRole(access.user, TESTER_ROLES);
  const testingDone = single(query.testing);
  const today = istToday(new Date());
  const etaOpen = (ETA_STATES as readonly string[]).includes(booking.status);
  const linesOpen = (LINE_STATES as readonly string[]).includes(booking.status);
  const holdReasons =
    pending !== undefined && checker && receiptDecision === 'hold'
      ? await loadTaxonomy('HOLD_REASON')
      : [];
  const self = `/lab/bookings/${booking.id}`;
  const text = messages.labDesk;
  // The report (I5-LAB-05) once the sample is under test; the timeline always.
  const report = REPORT_STATES.has(booking.status)
    ? ((await loadReport(access.token, booking.id)) as LabReportView | null)
    : null;
  const latest = report?.party === 'LAB' ? report.versions[0] : undefined;
  const timeline = await loadTimeline(access.token, booking.id);

  let form: React.ReactNode = null;
  if (decidable && decide === 'accept') {
    form = (
      <AcceptForm
        text={text}
        bookingId={booking.id}
        etag={etag}
        initialKey={randomUUID()}
        cancelHref={self}
        title={t('labDesk.acceptTitle', { bookingNo: booking.bookingNo })}
        effect={t('labDesk.acceptEffect', {
          customer: booking.customerDisplayName,
          total: formatMoney(booking.total),
        })}
      />
    );
  } else if (decidable && decide === 'reject') {
    const reasons = await loadRejectionReasons();
    form = (
      <RejectForm
        text={text}
        bookingId={booking.id}
        etag={etag}
        initialKey={randomUUID()}
        cancelHref={self}
        reasons={reasons.map((reason) => ({ code: reason.code, name: reason.name }))}
      />
    );
  } else if (decidable && decide === 'counter') {
    const slots = await loadOpenSlots(booking.labSite.id, new Date());
    form = (
      <CounterForm
        text={text}
        bookingId={booking.id}
        etag={etag}
        initialKey={randomUUID()}
        cancelHref={self}
        currentSlotId={booking.slot?.id ?? null}
        currentSlotLabel={slotLabel(booking.slot)}
        slots={slots.map((slot) => ({ id: slot.id, label: slotLabel(slot) ?? slot.id }))}
        lines={booking.lines.map((line) => ({
          lineId: line.id,
          testName: line.snapshot.parameter.name,
          unitCode: line.snapshot.sampleUnit.code,
          unitName: line.snapshot.sampleUnit.name,
          current: line.requiredSampleQty ?? line.snapshot.sampleQty,
        }))}
      />
    );
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href="/lab/inbox">{t('labDesk.detailBack')}</Link> ›{' '}
        <span className="font-mono">{booking.bookingNo}</span>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono text-2xl font-semibold">{booking.bookingNo}</h1>
        <BookingStatusBadge status={booking.status} />
      </div>
      <p className="text-text-muted">{booking.customerDisplayName}</p>
      {decided !== undefined && Object.hasOwn(DECIDED, decided) && (
        <Alert tone="success">{t(DECIDED[decided as keyof typeof DECIDED])}</Alert>
      )}
      {testingDone !== undefined && Object.hasOwn(TESTING_DONE, testingDone) && (
        <Alert tone="success">{t(TESTING_DONE[testingDone as keyof typeof TESTING_DONE])}</Alert>
      )}
      {receiptDone !== undefined && Object.hasOwn(RECEIPT_DONE, receiptDone) && (
        <Alert tone="success">{t(RECEIPT_DONE[receiptDone as keyof typeof RECEIPT_DONE])}</Alert>
      )}
      {receivable && maker && (
        <div>
          <Button asChild>
            <Link href={`${self}/receive`}>{t('receipt.receiveButton')}</Link>
          </Button>
        </div>
      )}
      {booking.status === 'ON_HOLD' && booking.holdCase?.decision === 'REPLACE' && (
        <Alert tone="info">{t('receipt.replacementAwaited')}</Alert>
      )}
      {booking.status === 'REQUESTED' && (
        <Alert tone="info">
          {t('labDesk.detailRequested', { time: deadline(booking.labDecisionDueAt) })}
        </Alert>
      )}
      {booking.status === 'COUNTERED' && booking.counterOffer !== null && (
        <Alert tone="info">
          {t('labDesk.counterOpen', { time: deadline(booking.counterOffer.expiresAt) })}
        </Alert>
      )}
      {(LABEL_STATES as readonly string[]).includes(booking.status) && (
        <Alert tone="info">
          {booking.status === 'HANDOVER_SET' && (
            <p>{t('labDesk.expectingDrop', { time: deadline(booking.dropDeadlineAt) })}</p>
          )}
          <p className="flex flex-wrap gap-3">
            <span>{t('labDesk.printLabels')}</span>
            <a href={`/bookings/${booking.id}/labels.pdf?format=THERMAL_50x25`} download>
              {t('pay.formatThermal')}
            </a>
            <a href={`/bookings/${booking.id}/labels.pdf?format=A4`} download>
              {t('pay.formatA4')}
            </a>
          </p>
        </Alert>
      )}
      <Card className="flex flex-col gap-4 p-4">
        <Facts booking={booking} />
        <h2 className="text-lg font-semibold">{t('labDesk.tests')}</h2>
        <Lines booking={booking} />
      </Card>
      {pending !== undefined && (
        <Card className="flex flex-col gap-4 p-4">
          <ReceiptSummary record={pending} conditionNames={conditionNames} />
          {checker ? (
            <>
              <h3 className="font-semibold">{t('receipt.decisionTitle')}</h3>
              <ReceiptDecisionForm
                text={messages.receipt}
                bookingId={booking.id}
                recordId={pending.id}
                etag={etagOf(pending.lockVersion)}
                initialKey={randomUUID()}
                decision={
                  receiptDecision === 'hold' || receiptDecision === 'reject'
                    ? receiptDecision
                    : 'approve'
                }
                holdReasons={holdReasons}
                cancelHref={self}
              />
              {receiptDecision !== 'hold' && receiptDecision !== 'reject' && (
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="secondary">
                    <Link href={`${self}?receiptDecision=hold`}>{t('receipt.holdOpen')}</Link>
                  </Button>
                  <Button asChild variant="secondary">
                    <Link href={`${self}?receiptDecision=reject`}>{t('receipt.rejectOpen')}</Link>
                  </Button>
                </div>
              )}
            </>
          ) : (
            <Alert tone="info">{t('receipt.awaitingChecker')}</Alert>
          )}
        </Card>
      )}
      {tester && booking.status === 'RECEIVED' && (
        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-lg font-semibold">{t('testing.startTitle')}</h2>
          <StartTestingForm
            text={messages.testing}
            bookingId={booking.id}
            etag={etag}
            initialKey={randomUUID()}
            reloadHref={self}
            minDate={today}
          />
        </Card>
      )}
      {etaOpen && booking.expectedReportDate !== null && (
        <Card className="flex flex-col gap-3 p-4">
          <p>{t('testing.etaLine', { date: formatDate(booking.expectedReportDate) })}</p>
          {tester &&
            (single(query.testingForm) === 'eta' ? (
              <ReportDateForm
                text={messages.testing}
                bookingId={booking.id}
                etag={etag}
                initialKey={randomUUID()}
                reloadHref={self}
                minDate={today}
                current={booking.expectedReportDate}
              />
            ) : (
              <div>
                <Button asChild variant="secondary">
                  <Link href={`${self}?testingForm=eta`}>{t('testing.etaChange')}</Link>
                </Button>
              </div>
            ))}
        </Card>
      )}
      {tester && linesOpen && booking.lines.some((line) => LINE_MOVES[line.status].length > 0) && (
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-lg font-semibold">{t('testing.linesTitle')}</h2>
          {booking.lines
            .filter((line) => LINE_MOVES[line.status].length > 0)
            .map((line) => (
              <LineStatusForm
                key={line.id}
                text={messages.testing}
                bookingId={booking.id}
                etag={etag}
                initialKey={randomUUID()}
                reloadHref={self}
                lineId={line.id}
                testName={line.snapshot.parameter.name}
                moves={LINE_MOVES[line.status]}
              />
            ))}
        </Card>
      )}
      {report?.party === 'LAB' && (
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{t('report.cardTitle')}</h2>
            {latest !== undefined && <StageBadge version={latest} />}
          </div>
          <p className="text-sm text-text-muted">
            {latest === undefined
              ? t('report.noVersions')
              : t('report.versionCount', { n: String(report.versions.length) })}
          </p>
          <div>
            <Button
              asChild
              variant={
                hasOpenVersion(report.versions) || booking.status === 'UNDER_TEST'
                  ? 'primary'
                  : 'secondary'
              }
            >
              <Link href={`${self}/report`}>{t('report.openReport')}</Link>
            </Button>
          </div>
        </Card>
      )}
      {receipts
        .filter((record) => record.decision !== null)
        .map((record) => (
          <Card key={record.id} className="p-4">
            <ReceiptSummary record={record} conditionNames={conditionNames} />
          </Card>
        ))}
      {timeline !== null && (
        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-lg font-semibold">{t('report.timelineTitle')}</h2>
          <Timeline entries={timeline} />
        </Card>
      )}
      {booking.status === 'REQUESTED' && !decider && (
        <Alert tone="info">{t('labDesk.onlyChecker')}</Alert>
      )}
      {decidable && (
        <Card className="flex flex-col gap-4 p-4">
          {form ?? (
            <>
              <h2 className="text-lg font-semibold">{t('labDesk.decideTitle')}</h2>
              <div className="flex flex-wrap gap-2">
                <Button asChild>
                  <Link href={`${self}?decide=accept`}>{t('labDesk.accept')}</Link>
                </Button>
                <Button asChild variant="secondary">
                  <Link href={`${self}?decide=counter`}>{t('labDesk.counter')}</Link>
                </Button>
                <Button asChild variant="secondary">
                  <Link href={`${self}?decide=reject`}>{t('labDesk.reject')}</Link>
                </Button>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
