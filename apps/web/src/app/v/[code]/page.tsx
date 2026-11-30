import type { components } from '@labconnect/api-contract';
import { Alert, Badge, Card, formatDate } from '@labconnect/ui';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { CompareCopy } from '@/features/verify/CompareCopy';
import { groupVerificationCode, readVerificationCode } from '@/features/verify/verify-model';
import { api } from '@/lib/api';
import { type MessageKey, t } from '@/lib/i18n';
import messages from '../../../../messages/en.json';

type Verification = components['schemas']['ReportVerification'];

export const metadata: Metadata = {
  title: `${t('verify.title')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/** "Name, City", without the city when the site's name already ends with it. */
function siteLine(site: { name: string; city: string }): string {
  if (site.city === '' || site.name.toLowerCase().endsWith(site.city.toLowerCase())) {
    return site.name;
  }
  return `${site.name}, ${site.city}`;
}

/**
 * The public verification page `/v/<code>` (board B3, QR_AND_VERIFICATION §5): no sign-in, never
 * indexed. Genuine (current or superseded), not found, or revoked, with the report's numbers, the
 * lab and the approving Checker only; never the customer, the item or the results. The visitor's
 * address is passed on (the last `X-Forwarded-For` entry, which the proxy sets) for the API's
 * hashed lookup record.
 */
export default async function VerifyPage({ params }: { params: Promise<{ code: string }> }) {
  // A malformed escape (/v/%E0%A4) is just not a code: "Not found", not an error page.
  let raw: string;
  try {
    raw = decodeURIComponent((await params).code);
  } catch {
    raw = '';
  }
  const code = readVerificationCode(raw);
  let outcome: { kind: 'ok'; body: Verification } | { kind: 'not-found' | 'limited' | 'error' };
  if (code === null) outcome = { kind: 'not-found' };
  else {
    const incoming = await headers();
    const forwarded = incoming.get('x-forwarded-for')?.split(',').at(-1)?.trim();
    const agent = incoming.get('user-agent');
    try {
      const { data, response } = await api().GET('/public/verify/{verificationCode}', {
        params: { path: { verificationCode: code } },
        // The visitor's address and browser, for the API's lookup record (hashed; family only).
        headers: {
          ...(forwarded === undefined || forwarded === '' ? {} : { 'X-Forwarded-For': forwarded }),
          ...(agent === null ? {} : { 'User-Agent': agent }),
        },
      });
      if (data !== undefined) outcome = { kind: 'ok', body: data };
      else if (response.status === 429) outcome = { kind: 'limited' };
      else if (response.status === 422) outcome = { kind: 'not-found' };
      else outcome = { kind: 'error' };
    } catch {
      outcome = { kind: 'error' };
    }
  }
  const result = outcome.kind === 'ok' ? outcome.body.result : 'NOT_FOUND';
  const report = outcome.kind === 'ok' ? outcome.body.report : null;
  const facts: [string, string][] =
    report === null
      ? []
      : [
          [t('verify.reportNo'), report.reportNo],
          [t('verify.ulr'), report.ulrNo ?? '—'],
          [t('verify.version'), `v${String(report.versionNo)}`],
          [t('verify.issueDate'), formatDate(report.issueDate)],
          [t('verify.lab'), siteLine(report.labSite)],
          [
            t('verify.certificate'),
            `${report.accreditation.certificateNo} · ${t(
              `verify.status_${report.accreditation.status}` as MessageKey,
            )}`,
          ],
          [
            t('verify.approvedBy'),
            [report.approvedBy.name, report.approvedBy.designation].filter(Boolean).join(', '),
          ],
        ];

  return (
    <div id="main" className="mx-auto flex max-w-2xl flex-col gap-4 py-6">
      <h1 className="text-2xl font-semibold">{t('verify.title')}</h1>
      {outcome.kind === 'limited' && <Alert tone="warning">{t('verify.limited')}</Alert>}
      {outcome.kind === 'error' && <Alert tone="danger">{t('verify.error')}</Alert>}
      {(outcome.kind === 'ok' || outcome.kind === 'not-found') && (
        <Card className="flex flex-col gap-3 p-4">
          {result === 'GENUINE_CURRENT' && (
            <>
              <div>
                <Badge tone="success">{t('verify.genuine')}</Badge>
              </div>
              <p>{t('verify.genuineBody')}</p>
            </>
          )}
          {result === 'GENUINE_SUPERSEDED' && report !== null && (
            <>
              <div>
                <Badge tone="warning">{t('verify.superseded')}</Badge>
              </div>
              <p>
                {t('verify.supersededBody', {
                  n: String(report.versionNo),
                  next: String(report.supersededBy?.versionNo ?? ''),
                  date:
                    report.supersededBy === null ? '' : formatDate(report.supersededBy.releasedAt),
                })}
              </p>
            </>
          )}
          {result === 'NOT_FOUND' && (
            <>
              <div>
                <Badge tone="danger">{t('verify.notFound')}</Badge>
              </div>
              <p>{t('verify.notFoundBody')}</p>
              <p>
                <Link className="inline-flex min-h-11 items-center" href="/v">
                  {t('verify.typeCode')}
                </Link>
              </p>
            </>
          )}
          {result === 'REVOKED' && (
            <>
              <div>
                <Badge tone="danger">{t('verify.revoked')}</Badge>
              </div>
              <p>{t('verify.revokedBody')}</p>
            </>
          )}
          {facts.length > 0 && (
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              {facts.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-sm text-text-muted">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {report !== null && <p className="text-sm text-text-muted">{t('verify.privacy')}</p>}
        </Card>
      )}
      {report !== null && (
        <Card className="p-4">
          <CompareCopy text={messages.verify} stampedSha256={report.stampedSha256} />
        </Card>
      )}
      {code !== null && (
        <p className="text-sm text-text-muted">
          {t('verify.codeLine', { code: groupVerificationCode(code) })}
        </p>
      )}
    </div>
  );
}
