import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { stampReportPdf } from './stamp-pdf.js';
import { newVerificationCode } from './versions.js';
import { verifyUrlOf } from './stamp-runner.js';

const input = {
  verifyUrl: 'https://app.labconnect.test/v/7GQ2X9KD4M1TRV8B',
  verificationCode: '7GQ2X9KD4M1TRV8B',
};

async function pdf(pages: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const size of pages) doc.addPage(size);
  return doc.save();
}

describe('stampReportPdf', () => {
  it('stamps page 1 of a copy and leaves the original bytes as they were', async () => {
    const original = await pdf([
      [595.28, 841.89],
      [595.28, 841.89],
    ]);
    const before = Buffer.from(original);
    const stamped = await stampReportPdf(original, input);
    expect(Buffer.from(original).equals(before)).toBe(true);
    expect(Buffer.from(stamped).equals(before)).toBe(false);
    expect((await PDFDocument.load(stamped)).getPageCount()).toBe(2);
  });

  it('adds a final page when page 1 is too small for the stamp', async () => {
    const stamped = await stampReportPdf(await pdf([[150, 150]]), input);
    expect((await PDFDocument.load(stamped)).getPageCount()).toBe(2);
  });
});

describe('verification codes and URLs', () => {
  it('makes 16 Crockford base32 characters, different each time', () => {
    const codes = new Set(Array.from({ length: 50 }, () => newVerificationCode()));
    expect(codes.size).toBe(50);
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
  });

  it('points the QR at /v/<code> of the web origin', () => {
    expect(verifyUrlOf('https://uat.example/', 'ABC')).toBe('https://uat.example/v/ABC');
  });
});
