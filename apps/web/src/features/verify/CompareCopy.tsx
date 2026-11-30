'use client';

import { Alert } from '@labconnect/ui';
import { useState } from 'react';
import type messages from '../../../messages/en.json';
import { checkCompareFile, toHex } from './verify-model';

type VerifyText = typeof messages.verify;

/**
 * "Compare a copy" (board B3): the browser computes the PDF's SHA-256 with Web Crypto and compares
 * it with the issued copy's. The file never leaves the device.
 */
export function CompareCopy({ text, stampedSha256 }: { text: VerifyText; stampedSha256: string }) {
  const [outcome, setOutcome] = useState<{
    kind: 'match' | 'differs' | 'type' | 'size' | 'busy';
    name: string;
  } | null>(null);

  async function compare(file: File | undefined) {
    if (file === undefined) return;
    const check = checkCompareFile(file);
    if (check !== 'ok') {
      setOutcome({ kind: check, name: file.name });
      return;
    }
    setOutcome({ kind: 'busy', name: file.name });
    const digest = toHex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    setOutcome({ kind: digest === stampedSha256 ? 'match' : 'differs', name: file.name });
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{text.compareTitle}</h2>
      <p className="text-sm text-text-muted">{text.compareBody}</p>
      <label className="flex flex-col gap-1 text-sm">
        <span>{text.compareLabel}</span>
        <input
          type="file"
          accept="application/pdf,.pdf"
          className="min-h-11"
          onChange={(event) => void compare(event.target.files?.[0])}
        />
      </label>
      <div role="status">
        {outcome?.kind === 'busy' && <p className="text-sm">{text.compareBusy}</p>}
        {outcome?.kind === 'match' && (
          <Alert tone="success">{text.compareMatch.replace('{name}', outcome.name)}</Alert>
        )}
        {outcome?.kind === 'differs' && (
          <Alert tone="danger">{text.compareDiffers.replace('{name}', outcome.name)}</Alert>
        )}
        {outcome?.kind === 'type' && <Alert tone="warning">{text.compareType}</Alert>}
        {outcome?.kind === 'size' && <Alert tone="warning">{text.compareSize}</Alert>}
      </div>
    </div>
  );
}
