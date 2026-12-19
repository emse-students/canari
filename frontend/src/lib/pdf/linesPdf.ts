import { registerAppFonts } from './appFonts';
import { downloadDecryptedFile } from '$lib/utils/fileDownload';
import { Log } from '$lib/utils/Log';

/** One printed line: `heading` lines are drawn bold, `gap` adds space before it. */
export interface PdfLine {
  text: string;
  heading?: boolean;
  gap?: boolean;
}

const MARGIN = 18;
const PAGE_H = 297;
const BODY_PT = 11;
const HEAD_PT = 14;

/**
 * Draws lines as vector text (A4, app fonts) and hands the file to the OS through the shared download
 * path (jsPDF's own save is a no-op in the mobile WebViews). The ONE drawing loop of every plain-text PDF
 * of the app: callers decide what the lines say, never how a page breaks.
 */
export async function downloadLinesPdf(lines: PdfLine[], filename: string): Promise<void> {
  Log.d('PDF', `drawing a text PDF (${lines.length} lines)`);
  const { default: jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  await registerAppFonts(pdf);
  const width = pdf.internal.pageSize.getWidth() - 2 * MARGIN;
  let y = MARGIN;
  for (const line of lines) {
    pdf.setFont('Nunito', line.heading ? 'bold' : 'normal');
    pdf.setFontSize(line.heading ? HEAD_PT : BODY_PT);
    const wrapped = pdf.splitTextToSize(line.text, width) as string[];
    const step = (line.heading ? HEAD_PT : BODY_PT) * 0.45;
    y += line.gap ? 4 : 0;
    for (const part of wrapped) {
      if (y + step > PAGE_H - MARGIN) {
        pdf.addPage();
        y = MARGIN;
      }
      pdf.text(part, MARGIN, y);
      y += step;
    }
  }
  await downloadDecryptedFile(pdf.output('blob'), filename);
}
