import { Alert, Button, Card, StatePanel } from '@labconnect/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { gate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { QrImage } from '@/features/payment/handover-view';
import { loadHandover } from '@/features/payment/pay-data';
import {
  HANDOVER_ROLES,
  LABEL_STATES,
  labelFormatOf,
  shortCodeLabel,
} from '@/features/payment/pay-model';
import { t } from '@/lib/i18n';

export const metadata: Metadata = {
  title: `${t('pay.labelsTitle')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/**
 * Print labels (board L4): a preview of each package label and the choice of format. The print
 * itself is the PDF the API renders (`getBookingLabels`): every print is logged there, and the
 * PDF has the exact page sizes (A4 sheet, 50 × 25 mm thermal), so the browser's print dialog is
 * not used and nothing can be printed without being recorded.
 */
export default async function LabelsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await gate(HANDOVER_ROLES);
  if (!access.ok) return access.panel;
  const { id } = await params;
  const raw = (await searchParams).format;
  const format = labelFormatOf(Array.isArray(raw) ? raw[0] : raw);
  const read = isUuid(id) ? await loadHandover(access.token, id) : ({ kind: 'not-found' } as const);
  const self = `/bookings/${id}`;
  if (read.kind !== 'ok' || !(LABEL_STATES as readonly string[]).includes(read.value.status)) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <StatePanel
          kind={read.kind === 'unavailable' ? 'error' : 'empty'}
          title={read.kind === 'unavailable' ? t('pay.handoverError') : t('pay.labelsNotAvailable')}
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
  const formats = [
    { value: 'A4', title: t('pay.formatA4'), note: t('pay.formatA4Note') },
    { value: 'THERMAL_50x25', title: t('pay.formatThermal'), note: t('pay.formatThermalNote') },
  ] as const;
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 py-6">
      <nav aria-label={t('lab.breadcrumb')} className="text-sm">
        <Link href="/bookings">{t('book.detailBack')}</Link> ›{' '}
        <Link href={self} className="font-mono">
          {handover.bookingNo}
        </Link>{' '}
        › <Link href={`${self}/handover`}>{t('pay.handoverTitle')}</Link>
      </nav>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('pay.labelsTitle')}</h1>
        <p className="text-text-muted">{t('pay.labelsIntro')}</p>
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <section className="flex min-w-0 flex-[2_1_28rem] flex-col gap-3" aria-labelledby="preview">
          <h2 id="preview" className="text-lg font-semibold">
            {t('pay.preview')}
          </h2>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {handover.packages.map((pkg) => (
              <li
                key={pkg.id}
                className="flex items-center gap-3 rounded-md border border-dashed border-border-strong p-3"
              >
                <QrImage
                  payload={pkg.qrPayload}
                  label={t('pay.packageQrLabel', { seq: pkg.seqNo, total: pkg.totalPackages })}
                  className="size-24 shrink-0"
                />
                <span className="flex flex-col text-sm">
                  <span className="font-mono font-semibold">{handover.bookingNo}</span>
                  <span>{t('pay.packageOf', { seq: pkg.seqNo, total: pkg.totalPackages })}</span>
                  <span className="font-mono text-lg font-semibold tracking-wider">
                    {shortCodeLabel(pkg.shortCode)}
                  </span>
                  <span className="text-text-muted">{handover.labSite.name}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
        <aside className="flex flex-[1_1_16rem] flex-col gap-3">
          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-lg font-semibold">{t('pay.format')}</h2>
            <ul className="flex flex-col gap-2">
              {formats.map((option) => (
                <li key={option.value}>
                  <Link
                    href={`${self}/labels?format=${option.value}`}
                    aria-current={format === option.value ? 'true' : undefined}
                    className={`block rounded-md border p-3 no-underline ${
                      format === option.value
                        ? 'border-brand-primary bg-brand-tint'
                        : 'border-border'
                    }`}
                  >
                    <span className="block font-medium text-text">{option.title}</span>
                    <span className="block text-sm text-text-muted">{option.note}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Button asChild>
              <a href={`${self}/labels.pdf?format=${format}`} download>
                {t('pay.downloadPdf')}
              </a>
            </Button>
            <p className="text-sm text-text-muted">{t('pay.printNote')}</p>
          </Card>
          <Alert tone="info">{t('pay.labelsNote')}</Alert>
        </aside>
      </div>
    </div>
  );
}
