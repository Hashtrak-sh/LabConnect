import { randomUUID } from 'node:crypto';
import { Alert, Button, Card, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { hasAnyRole } from '@/features/access/roles';
import { etagOf, isUuid } from '@/features/common/problem';
import { loadBooking } from '@/features/lab-desk/desk-data';
import { LAB_DESK_ROLES } from '@/features/lab-desk/desk-model';
import { BookingStatusBadge } from '@/features/lab-desk/desk-view';
import { type LabReportView, loadPackages, loadReport } from '@/features/report/report-data';
import {
  canDraft,
  lastReturn,
  REPORT_CHECKER_ROLES,
  REPORT_MAKER_ROLES,
  versionStage,
} from '@/features/report/report-model';
import { DraftForm, PublishForm, ReturnForm, SubmitForm } from '@/features/report/ReportForms';
import { LabVersionSummary } from '@/features/report/report-view';
import { istToday } from '@/features/testing/testing-model';
import { t } from '@/lib/i18n';
import messages from '../../../../../../messages/en.json';

export const metadata: Metadata = {
  title: `${t('report.pageTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

const DONE = {
  drafted: 'report.doneDrafted',
  submitted: 'report.doneSubmitted',
  returned: 'report.doneReturned',
  published: 'report.donePublished',
} as const;

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The lab's report of one booking (boards F6, M5, M6, D3, M7). The Maker uploads the PDF, makes a
 * draft bound to a package and submits it; while the stamped copy is prepared the version shows as
 * "Preparing"; the Checker reads the stamped copy and returns it with comments or publishes it with
 * an authenticator code. Every version stays in the list. The API decides who may act; this only
 * hides what would be refused.
 */
export default async function LabReportPage({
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
  const report =
    read.kind === 'ok' ? ((await loadReport(access.token, id)) as LabReportView | null) : null;
  if (read.kind !== 'ok' || read.booking.viewerParty !== 'LAB' || report?.party !== 'LAB') {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={read.kind === 'unavailable' ? t('report.errorTitle') : t('report.noticeNotFound')}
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
  const maker = hasAnyRole(access.user, REPORT_MAKER_ROLES);
  const checker = hasAnyRole(access.user, REPORT_CHECKER_ROLES);
  const self = `/lab/bookings/${booking.id}/report`;
  const done = single(query.done);
  const returning = single(query.form) === 'return';
  const text = messages.report;
  const lineNames = Object.fromEntries(
    booking.lines.map((line) => [line.id, line.snapshot.parameter.name]),
  );
  const open = report.versions.find((v) => v.status === 'DRAFT' || v.status === 'IN_REVIEW');
  const returned = lastReturn(report.versions);
  const draftable = maker && canDraft(booking.status, report.versions);
  const packages = draftable
    ? (await loadPackages(access.token, booking.id)).filter((p) => p.status === 'RECEIVED')
    : [];

  return (
    <div id="main" className="mx-auto flex max-w-4xl flex-col gap-4 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href={`/lab/bookings/${booking.id}`}>{t('report.backToBooking')}</Link> ›{' '}
        <span className="font-mono">{booking.bookingNo}</span>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t('report.pageTitle')}</h1>
        <BookingStatusBadge status={booking.status} />
      </div>
      <p className="text-text-muted">
        {booking.itemName} · {booking.customerDisplayName}
      </p>
      {done !== undefined && Object.hasOwn(DONE, done) && (
        <Alert tone="success">{t(DONE[done as keyof typeof DONE])}</Alert>
      )}

      {draftable && (
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-lg font-semibold">{t('report.uploadTitle')}</h2>
          {returned !== null && (
            <Alert tone="warning">
              <p className="font-semibold">
                {t('report.lastReturn', { n: String(returned.versionNo) })}
              </p>
              <p>{returned.comments}</p>
            </Alert>
          )}
          {packages.length === 0 ? (
            <Alert tone="warning">{t('report.noPackages')}</Alert>
          ) : (
            <DraftForm
              text={text}
              bookingId={booking.id}
              initialKey={randomUUID()}
              reloadHref={self}
              lines={booking.lines
                .filter((line) => line.status !== 'CANCELLED')
                .map((line) => ({ id: line.id, name: line.snapshot.parameter.name }))}
              packages={packages.map((pkg) => ({
                id: pkg.id,
                label: t('report.packageOption', {
                  seq: String(pkg.seqNo),
                  total: String(pkg.totalPackages),
                  code: pkg.shortCode,
                }),
              }))}
              reportNo={report.reportNo}
              ulrNo={report.ulrNo}
              today={istToday(new Date())}
            />
          )}
        </Card>
      )}
      {!draftable && booking.status === 'UNDER_TEST' && open === undefined && !maker && (
        <Alert tone="info">{t('report.awaitingMaker')}</Alert>
      )}

      {open !== undefined && (
        <Card className="flex flex-col gap-4 p-4">
          <LabVersionSummary version={open} lineNames={lineNames} />
          <p>
            <a
              className="inline-flex min-h-11 items-center font-semibold"
              href={`/report-versions/${open.id}/download`}
            >
              {open.stampedSha256 === null ? t('report.openOriginal') : t('report.openStamped')}
            </a>
          </p>
          {open.status === 'DRAFT' &&
            (maker ? (
              <SubmitForm
                text={text}
                bookingId={booking.id}
                versionId={open.id}
                etag={etagOf(open.lockVersion)}
                initialKey={randomUUID()}
                reloadHref={self}
              />
            ) : (
              <Alert tone="info">{t('report.draftWithMaker')}</Alert>
            ))}
          {versionStage(open) === 'preparing' && (
            <Alert tone="info">
              <p className="font-semibold">{t('report.preparingTitle')}</p>
              <p>{t('report.preparingBody')}</p>
              <Link href={self}>{text.reload}</Link>
            </Alert>
          )}
          {open.status === 'IN_REVIEW' && !checker && (
            <Alert tone="info">{t('report.awaitingChecker')}</Alert>
          )}
          {open.status === 'IN_REVIEW' && checker && (
            <div className="flex flex-col gap-4">
              {open.makerUserId === access.user.id ? (
                <Alert tone="warning">{t('report.ownRecord')}</Alert>
              ) : returning ? (
                <ReturnForm
                  text={text}
                  bookingId={booking.id}
                  versionId={open.id}
                  etag={etagOf(open.lockVersion)}
                  initialKey={randomUUID()}
                  reloadHref={self}
                  cancelHref={self}
                />
              ) : (
                <>
                  {versionStage(open) === 'in-review' && (
                    <>
                      <h3 className="font-semibold">{t('report.publishTitle')}</h3>
                      <PublishForm
                        text={text}
                        bookingId={booking.id}
                        versionId={open.id}
                        etag={etagOf(open.lockVersion)}
                        initialKey={randomUUID()}
                        reloadHref={self}
                        reportNo={report.reportNo ?? ''}
                      />
                    </>
                  )}
                  <div>
                    <Button asChild variant="secondary">
                      <Link href={`${self}?form=return`}>{t('report.returnOpen')}</Link>
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      )}

      {report.versions
        .filter((version) => version.id !== open?.id)
        .map((version) => (
          <Card key={version.id} className="flex flex-col gap-3 p-4">
            <LabVersionSummary version={version} lineNames={lineNames} />
            <p>
              <a
                className="inline-flex min-h-11 items-center"
                href={`/report-versions/${version.id}/download`}
              >
                {version.stampedSha256 === null
                  ? t('report.openOriginal')
                  : t('report.openStamped')}
              </a>
            </p>
          </Card>
        ))}
      {report.versions.length === 0 && !draftable && (
        <p className="text-text-muted">{t('report.noVersions')}</p>
      )}
    </div>
  );
}
