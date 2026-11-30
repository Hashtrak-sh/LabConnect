import { Badge, formatDate, formatDateTime } from '@labconnect/ui';
import { type MessageKey, t } from '@/lib/i18n';
import type { CustomerReportView, LabReportVersion, TimelineEntry } from './report-data';
import { CUSTODY_EVENT_KEYS, groupCode, versionStage, type VersionStage } from './report-model';

const STAGE_KEYS: Record<VersionStage, MessageKey> = {
  draft: 'report.stageDraft',
  preparing: 'report.stagePreparing',
  'in-review': 'report.stageInReview',
  returned: 'report.stageReturned',
  released: 'report.stageReleased',
  superseded: 'report.stageSuperseded',
};

const STAGE_TONES: Record<VersionStage, 'neutral' | 'info' | 'warning' | 'success'> = {
  draft: 'neutral',
  preparing: 'info',
  'in-review': 'info',
  returned: 'warning',
  released: 'success',
  superseded: 'neutral',
};

export function StageBadge({ version }: { version: LabReportVersion }) {
  const stage = versionStage(version);
  return <Badge tone={STAGE_TONES[stage]}>{t(STAGE_KEYS[stage])}</Badge>;
}

/** One lab version: numbers, binding, conformity, and what the Checker said (F6, D3, M7). */
export function LabVersionSummary({
  version,
  lineNames,
}: {
  version: LabReportVersion;
  lineNames: Readonly<Record<string, string>>;
}) {
  const rows: [string, string][] = [
    [t('report.issueDate'), version.issueDate === null ? '—' : formatDate(version.issueDate)],
    [
      t('report.boundTo'),
      version.boundPackage === null
        ? '—'
        : t('report.packageOf', {
            seq: String(version.boundPackage.seqNo),
            total: String(version.boundPackage.total),
          }),
    ],
    [
      t('report.verificationCode'),
      version.verificationCode === null ? '—' : groupCode(version.verificationCode),
    ],
  ];
  if (version.submittedAt !== null) {
    rows.push([t('report.submittedAt'), formatDateTime(version.submittedAt)]);
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{t('report.versionNo', { n: String(version.versionNo) })}</h3>
        <StageBadge version={version} />
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-text-muted">{label}</dt>
            <dd className="font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      {version.parameterResults.length > 0 && (
        <ul className="text-sm">
          {version.parameterResults.map((result) => (
            <li key={result.bookingLineId}>
              {lineNames[result.bookingLineId] ?? '—'}:{' '}
              {t(`report.conformity_${result.conformity}` as MessageKey)}
            </li>
          ))}
        </ul>
      )}
      {version.reviewComments !== null && (
        <p className="rounded border border-border p-3 text-sm">
          <span className="font-semibold">{t('report.returnedWith')}</span> {version.reviewComments}
        </p>
      )}
    </div>
  );
}

/** The customer's released report (board M9): numbers, code, download, dispute window. */
export function CustomerReport({
  report,
  disputeWindowEndsAt,
}: {
  report: CustomerReportView;
  disputeWindowEndsAt: string | null;
}) {
  const current = report.versions.find((v) => v.id === report.currentReleasedVersionId);
  if (current === undefined) return null;
  const older = report.versions.filter((v) => v.id !== current.id);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{t('report.customerTitle')}</h2>
        <Badge tone="success">{t('report.stageReleased')}</Badge>
      </div>
      {disputeWindowEndsAt !== null && (
        <p className="text-sm">
          {t('report.disputeWindow', { time: formatDateTime(disputeWindowEndsAt) })}
        </p>
      )}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-3">
        <div>
          <dt className="text-sm text-text-muted">{t('report.reportNo')}</dt>
          <dd className="font-mono">{report.reportNo ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-sm text-text-muted">{t('report.ulrNo')}</dt>
          <dd className="font-mono">{report.ulrNo ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-sm text-text-muted">{t('report.verificationCode')}</dt>
          <dd className="font-mono">{groupCode(current.verificationCode)}</dd>
        </div>
      </dl>
      <p>
        <a
          className="inline-flex min-h-11 items-center font-semibold"
          href={`/report-versions/${current.id}/download`}
        >
          {t('report.download')}
        </a>
      </p>
      {older.length > 0 && (
        <ul className="text-sm text-text-muted">
          {older.map((version) => (
            <li key={version.id}>
              {t('report.supersededLine', {
                n: String(version.versionNo),
                date: formatDate(version.releasedAt),
              })}{' '}
              <a href={`/report-versions/${version.id}/download`}>{t('report.downloadOld')}</a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const STATUS_PREFIX = 'bookingStatus.';

/** The booking timeline (board C7): status changes and custody events, oldest first. */
export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  if (entries.length === 0) return <p className="text-text-muted">{t('report.timelineEmpty')}</p>;
  return (
    <ol className="flex flex-col gap-2">
      {entries.map((entry) => {
        const what =
          entry.kind === 'STATUS_CHANGE'
            ? t('report.timelineStatus', {
                status:
                  entry.toStatus === null
                    ? '—'
                    : t(`${STATUS_PREFIX}${entry.toStatus}` as MessageKey),
              })
            : entry.custodyEventType === null
              ? '—'
              : `${t(CUSTODY_EVENT_KEYS[entry.custodyEventType])}${
                  entry.packageSeqNo === null
                    ? ''
                    : ` · ${t('report.packageShort', { seq: String(entry.packageSeqNo) })}`
                }`;
        const who =
          entry.actorName ??
          (entry.actorRole === null ? null : t(`access.roles.${entry.actorRole}` as MessageKey));
        return (
          <li
            key={entry.id}
            className="flex flex-col border-b border-border pb-2 sm:flex-row sm:gap-4"
          >
            <time className="w-48 shrink-0 text-sm text-text-muted" dateTime={entry.occurredAt}>
              {formatDateTime(entry.occurredAt)}
            </time>
            <span>
              {what}
              {who === null ? '' : <span className="text-text-muted"> · {who}</span>}
              {entry.clockSkewFlag === true && (
                <span className="text-text-muted"> · {t('report.clockSkew')}</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
