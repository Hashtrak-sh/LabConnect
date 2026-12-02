import { Button, Field, fieldProps, Input } from '@labconnect/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { readVerificationCode } from '@/features/verify/verify-model';
import { t } from '@/lib/i18n';

export const metadata: Metadata = {
  title: `${t('verify.title')} · ${t('app.name')}`,
  robots: { index: false, follow: false },
};

/** Type the code printed under the report's QR (board B3, "Type the code from the report"). */
export default async function VerifyFormPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).code;
  const typed = typeof raw === 'string' ? raw : undefined;
  const code = typed === undefined ? null : readVerificationCode(typed);
  if (code !== null) redirect(`/v/${code}`);
  const error = typed === undefined ? undefined : t('verify.codeInvalid');
  return (
    <div id="main" className="mx-auto flex max-w-lg flex-col gap-4 py-6">
      <h1 className="text-2xl font-semibold">{t('verify.title')}</h1>
      <form method="get" action="/v" className="flex flex-col gap-3">
        <Field
          id="verify-code"
          label={t('verify.codeLabel')}
          help={t('verify.codeHelp')}
          error={error}
          required
        >
          <Input
            {...fieldProps('verify-code', { required: true, help: t('verify.codeHelp'), error })}
            name="code"
            autoComplete="off"
            maxLength={40}
            defaultValue={typed ?? ''}
            required
          />
        </Field>
        <div>
          <Button type="submit">{t('verify.check')}</Button>
        </div>
      </form>
    </div>
  );
}
