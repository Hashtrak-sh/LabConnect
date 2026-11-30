import { PDFDocument, type PDFPage, rgb, StandardFonts } from 'pdf-lib';
import qrcode from 'qrcode-generator';

/**
 * The stamped copy of a report (FILES_AND_REPORTS.md section 3, ADR-014): the verification QR and
 * a small footer ("Verify at … · <code>") at the bottom right of page 1. A first page too small to
 * hold the stamp gets it on an appended final page instead. The original's bytes are never
 * changed: this returns a new document.
 */

export interface StampInput {
  /** `https://<public-host>/v/<verificationCode>`, what the QR encodes. */
  verifyUrl: string;
  verificationCode: string;
}

const QR_SIZE = 64;
const MARGIN = 18;
const FONT_SIZE = 7;
/** Below this, page 1 has no room for the stamp and a final page is added. */
const MIN_PAGE = 200;
const A4 = { width: 595.28, height: 841.89 };

function printable(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '?');
}

function drawQr(page: PDFPage, payload: string, x: number, y: number, size: number): void {
  const qr = qrcode(0, 'M');
  qr.addData(payload);
  qr.make();
  const count = qr.getModuleCount();
  const cell = size / count;
  // A white quiet zone, so the QR reads on a page with a coloured or printed background.
  page.drawRectangle({
    x: x - 4,
    y: y - 4,
    width: size + 8,
    height: size + 8,
    color: rgb(1, 1, 1),
  });
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (!qr.isDark(row, col)) continue;
      page.drawRectangle({
        x: x + col * cell,
        y: y + size - (row + 1) * cell,
        width: cell,
        height: cell,
        color: rgb(0, 0, 0),
      });
    }
  }
}

export async function stampReportPdf(original: Uint8Array, input: StampInput): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.getPageCount() > 0 ? doc.getPage(0) : undefined;
  const fits = first !== undefined && first.getWidth() >= MIN_PAGE && first.getHeight() >= MIN_PAGE;
  const page = fits ? first : doc.addPage([A4.width, A4.height]);

  const host = input.verifyUrl.replace(/^https?:\/\//, '').replace(/\/v\/[^/]*$/, '');
  // The standard fonts encode WinAnsi only, so the document's "·" is written as " - ".
  const footer = printable(`Verify at ${host}/v - ${input.verificationCode}`);
  const textWidth = font.widthOfTextAtSize(footer, FONT_SIZE);
  // The crop box, when it differs, is what a viewer shows: place the stamp inside it.
  const box = page.getCropBox();
  const right = box.x + box.width - MARGIN;
  const qrX = right - QR_SIZE;
  const qrY = box.y + MARGIN + FONT_SIZE + 4;
  drawQr(page, input.verifyUrl, qrX, qrY, QR_SIZE);
  page.drawRectangle({
    x: right - textWidth - 2,
    y: box.y + MARGIN - 2,
    width: textWidth + 4,
    height: FONT_SIZE + 3,
    color: rgb(1, 1, 1),
  });
  page.drawText(footer, {
    x: right - textWidth,
    y: box.y + MARGIN,
    size: FONT_SIZE,
    font,
    color: rgb(0, 0, 0),
  });
  return doc.save({ updateFieldAppearances: false });
}
