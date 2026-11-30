import { Badge, formatDateTime } from '@labconnect/ui';
import { t } from '@/lib/i18n';
import type { ReceiptRecord } from './receipt-data';

/**
 * One receipt record as the lab reads it (board D2): the packages with their scan time, the
 * counter checks, the discrepancy and the photo count, and the decision once made.
 */
export function ReceiptSummary({
  record,
  conditionNames = {},
}: {
  record: ReceiptRecord;
  /** SAMPLE_CONDITION code to name; a code without a name is shown as it is. */
  conditionNames?: Readonly<Record<string, string>>;
}) {
  const conditionOf = (code: string) => conditionNames[code] ?? code;
  const failed = [
    !record.itemMatches && t('receipt.itemMatches'),
    !record.batchMatches && t('receipt.batchMatches'),
    !record.quantitySufficient && t('receipt.quantitySufficient'),
    !record.sealIntact && t('receipt.sealIntact'),
  ].filter((value): value is string => typeof value === 'string');
  return (
    <section className="flex flex-col gap-3" aria-labelledby={`receipt-${record.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`receipt-${record.id}`} className="text-lg font-semibold">
          {t('receipt.receiptTitle', { version: String(record.versionNo) })}
        </h2>
        {record.decision === 'APPROVED' && (
          <Badge tone="success">
            {t('receipt.decisionApproved', { sampleId: record.labSampleId ?? '' })}
          </Badge>
        )}
        {record.decision === 'HOLD_CONFIRMED' && (
          <Badge tone="warning">
            {t('receipt.decisionHeld', { sampleId: record.labSampleId ?? '' })}
          </Badge>
        )}
        {record.decision === 'REJECTED_UNFIT' && (
          <Badge tone="danger">{t('receipt.decisionRejected')}</Badge>
        )}
      </div>
      <p className="text-sm text-text-muted">
        {t('receipt.recordedBy', { time: formatDateTime(record.submittedAt) })}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[20rem] border-collapse text-sm">
          <caption className="sr-only">
            {t('receipt.packagesTitle', {
              count: String(record.packages.length),
              expected: String(record.declaredPackageCount),
            })}
          </caption>
          <thead>
            <tr className="border-b border-border text-left text-text-muted">
              <th scope="col" className="px-3 py-2">
                {t('receipt.colPackage')}
              </th>
              <th scope="col" className="px-3 py-2">
                {t('receipt.colScanned')}
              </th>
              <th scope="col" className="px-3 py-2">
                {t('receipt.condition')}
              </th>
            </tr>
          </thead>
          <tbody>
            {record.packages.map((item) => (
              <tr key={item.packageId} className="border-b border-border">
                <td className="px-3 py-2">
                  {item.seqNo} · v{item.labelVersion}
                </td>
                <td className="px-3 py-2">{formatDateTime(item.scannedAt)}</td>
                <td className="px-3 py-2">{conditionOf(item.condition ?? record.condition)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        {t('receipt.packagesTitle', {
          count: String(record.actualPackageCount),
          expected: String(record.declaredPackageCount),
        })}
      </p>
      <p>
        {failed.length === 0
          ? t('receipt.checksOk')
          : t('receipt.checkFailed', { checks: failed.join(', ') })}
      </p>
      <p>
        {record.discrepancyFlag
          ? `${t('receipt.discrepancy')}: ${record.discrepancyNotes ?? ''}`
          : t('receipt.noDiscrepancy')}
      </p>
      {record.photoFileIds.length > 0 && (
        <p>{t('receipt.photosCount', { count: String(record.photoFileIds.length) })}</p>
      )}
      {record.holdCase !== null && (
        <p>
          {t('receipt.holdCaseLine', {
            reason: record.holdCase.reason.name,
            time: formatDateTime(record.holdCase.dueAt),
          })}
        </p>
      )}
    </section>
  );
}
