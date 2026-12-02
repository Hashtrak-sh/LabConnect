import { PDFDocument, type PDFFont, type PDFPage, StandardFonts } from 'pdf-lib';

/** What one slip shows (F-01): nothing about the customer or the tests. */
export interface SlipInput {
  bookingNo: string;
  sampleRef: string;
  seqNo: number;
  total: number;
  batchNo: string;
  labSiteName: string;
}

export type SlipFormat = 'A4' | 'THERMAL_50x25';

const MM = 72 / 25.4;
const A4 = { width: 595.28, height: 841.89 };
// A4 sticker sheet: 2 columns x 7 rows (2x7).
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

function drawSlip(
  page: PDFPage,
  slip: SlipInput,
  box: { x: number; y: number; width: number; height: number },
  fonts: { regular: PDFFont; bold: PDFFont },
): void {
  const pad = Math.min(box.height * 0.08, 8);
  const textX = box.x + 2 * pad;
  const textWidth = box.x + box.width - pad - textX;
  const scale = box.height / 110;
  const lines: { text: string; font: PDFFont; size: number }[] = [
    { text: slip.sampleRef, font: fonts.bold, size: 15 * scale },
    { text: `Booking ${slip.bookingNo}`, font: fonts.regular, size: 9 * scale },
    {
      text: `Sample ${String(slip.seqNo)} of ${String(slip.total)}`,
      font: fonts.regular,
      size: 9 * scale,
    },
    { text: `Batch ${slip.batchNo}`, font: fonts.bold, size: 9 * scale },
    { text: slip.labSiteName, font: fonts.regular, size: 7 * scale },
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
 * The slips of `getBookingSlips`: an A4 sheet of 2 x 7, or one 50 x 25 mm sticker per page.
 */
export async function renderSlipsPdf(
  slips: readonly SlipInput[],
  format: SlipFormat,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Slips ${slips[0]?.bookingNo ?? ''}`);
  doc.setProducer('LabConnect');
  doc.setCreator('LabConnect');
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };

  if (format === 'THERMAL_50x25') {
    for (const slip of slips) {
      const page = doc.addPage([50 * MM, 25 * MM]);
      drawSlip(page, slip, { x: 0, y: 0, width: 50 * MM, height: 25 * MM }, fonts);
    }
  } else {
    const perPage = SHEET.columns * SHEET.rows;
    const width = (A4.width - 2 * SHEET.marginX) / SHEET.columns;
    const height = (A4.height - 2 * SHEET.marginY) / SHEET.rows;
    for (let start = 0; start < slips.length; start += perPage) {
      const page = doc.addPage([A4.width, A4.height]);
      slips.slice(start, start + perPage).forEach((slip, index) => {
        const col = index % SHEET.columns;
        const row = Math.floor(index / SHEET.columns);
        drawSlip(
          page,
          slip,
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
