import { Badge, formatDateTime } from '@labconnect/ui';
import { type MessageKey, t } from '@/lib/i18n';
import type { Intake } from './intake-data';
import { CHECKLIST } from './intake-model';

const TONES: Record<Intake['outcome'], 'neutral' | 'warning' | 'success' | 'danger'> = {
  ACCEPTED: 'success',
  ACCEPTED_WITH_DEVIATION: 'warning',
  AWAITING_CONSENT: 'warning',
  REPLACEMENT_REQUESTED: 'neutral',
  REJECTED: 'danger',
  CANCELLED: 'neutral',
};

/** One intake as both parties read it: what the lab found and what came of it. */
export function IntakeSummary({ intake }: { intake: Intake }) {
  const failed = CHECKLIST.filter((item) => !intake[item]).map((item) => t(`intake.${item}`));
  return (
    <section className="flex flex-col gap-2" aria-labelledby={`intake-${intake.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`intake-${intake.id}`} className="text-lg font-semibold">
          {t('intake.summaryTitle', { version: String(intake.versionNo) })}
        </h2>
        <Badge tone={TONES[intake.outcome]}>
          {t(`intake.outcome_${intake.outcome}` as MessageKey)}
        </Badge>
      </div>
      <p className="text-sm text-text-muted">
        {t('intake.receivedAt', { time: formatDateTime(intake.receivedAt) })}
      </p>
      <p>{t('intake.countLine', { count: String(intake.actualSampleCount) })}</p>
      <p>
        {failed.length === 0
          ? t('intake.checksOk')
          : t('intake.checksFailed', { checks: failed.join(', ') })}
      </p>
      {intake.outcome !== 'ACCEPTED' && (
        <p>{[intake.reason?.name, intake.deviationNotes].filter(Boolean).join(' · ')}</p>
      )}
      {intake.outcome === 'AWAITING_CONSENT' && intake.consentDueAt !== null && (
        <p>{t('intake.consentBy', { time: formatDateTime(intake.consentDueAt) })}</p>
      )}
      <p className="text-sm text-text-muted">
        {t('intake.photosCount', { count: String(intake.photoFileIds.length) })}
      </p>
    </section>
  );
}
