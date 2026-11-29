import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';
import qrcode from 'qrcode-generator';

/** What one label shows (QR_AND_VERIFICATION.md section 2): nothing about the customer or the item. */
export interface LabelInput {
  qrPayload: string;
  bookingNo: string;
  seqNo: number;
  totalPackages: number;
  shortCode: string;
  labSiteName: string;
}

export type LabelFormat = 'A4' | 'THERMAL_50x25';

const MM = 72 / 25.4;
const A4 = { width: 595.28, height: 841.89 };
// A4 sticker sheet: 2 columns x 7 rows (QR_AND_VERIFICATION.md section 2, "e.g. 2x7").
const SHEET = { columns: 2, rows: 7, marginX: 18, marginY: 24 };

/** The standard PDF fonts encode WinAnsi only: anything else is replaced, never dropped silently. */
function printable(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '?');
}

function fitted(text: string, font: PDFFont, size: number, width: number): string {
  let out = printable(text);
  while (out.length > 1 && font.widthOfTextAtSize(out, size) > width) out = out.slice(0, -1);
  return out;
}

function drawQr(page: PDFPage, payload: string, x: number, y: number, size: number): void {
  const qr = qrcode(0, 'M');
  qr.addData(payload);
  qr.make();
  const count = qr.getModuleCount();
  const cell = size / count;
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

function drawLabel(
  page: PDFPage,
  label: LabelInput,
  box: { x: number; y: number; width: number; height: number },
  fonts: { regular: PDFFont; bold: PDFFont },
): void {
  const pad = Math.min(box.height * 0.08, 8);
  const qrSize = box.height - 2 * pad;
  drawQr(page, label.qrPayload, box.x + pad, box.y + pad, qrSize);
  const textX = box.x + 2 * pad + qrSize;
  const textWidth = box.x + box.width - pad - textX;
  const scale = box.height / 110;
  const lines: { text: string; font: PDFFont; size: number }[] = [
    { text: label.bookingNo, font: fonts.bold, size: 10 * scale },
    {
      text: `Package ${String(label.seqNo)}/${String(label.totalPackages)}`,
      font: fonts.regular,
      size: 9 * scale,
    },
    { text: label.shortCode, font: fonts.bold, size: 16 * scale },
    { text: label.labSiteName, font: fonts.regular, size: 7 * scale },
  ];
  let y = box.y + box.height - pad;
  for (const line of lines) {
    y -= line.size * 1.25;
    page.drawText(fitted(line.text, line.font, line.size, textWidth), {
      x: textX,
      y,
      size: line.size,
      font: line.font,
    });
  }
}

/**
 * The label sheet of `getBookingLabels`: an A4 sheet of 2 x 7 stickers, or one 50 x 25 mm thermal
 * label per page. Rendered on request (the worker-rendered, cached copy of the document waits for
 * file storage, I5-SHR-01).
 */
export async function renderLabelsPdf(
  labels: readonly LabelInput[],
  format: LabelFormat,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Labels ${labels[0]?.bookingNo ?? ''}`);
  doc.setProducer('LabConnect');
  doc.setCreator('LabConnect');
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };

  if (format === 'THERMAL_50x25') {
    for (const label of labels) {
      const page = doc.addPage([50 * MM, 25 * MM]);
      drawLabel(page, label, { x: 0, y: 0, width: 50 * MM, height: 25 * MM }, fonts);
    }
  } else {
    const perPage = SHEET.columns * SHEET.rows;
    const width = (A4.width - 2 * SHEET.marginX) / SHEET.columns;
    const height = (A4.height - 2 * SHEET.marginY) / SHEET.rows;
    for (let start = 0; start < labels.length; start += perPage) {
      const page = doc.addPage([A4.width, A4.height]);
      labels.slice(start, start + perPage).forEach((label, index) => {
        const col = index % SHEET.columns;
        const row = Math.floor(index / SHEET.columns);
        drawLabel(
          page,
          label,
          {
            x: SHEET.marginX + col * width,
            y: A4.height - SHEET.marginY - (row + 1) * height,
            width,
            height,
          },
          fonts,
        );
      });
    }
  }
  return doc.save();
}
