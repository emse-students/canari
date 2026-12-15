import { registerAppFonts } from './appFonts';
import { downloadDecryptedFile } from '$lib/utils/fileDownload';
import { Log } from '$lib/utils/Log';
import type { SummaryLine } from '$lib/canaquiz/resultsSummary';

const MARGIN = 18;
const PAGE_H = 297;
const BODY_PT = 11;
const HEAD_PT = 14;

/**
 * Draws the CanaQuiz summary as vector text (A4, app fonts) and hands it to the OS through the
 * shared download path (jsPDF's own save is a no-op in the mobile WebViews). The lines come from
 * `summaryLines`, so nothing hidden or last-placed can reach the file from here.
 */
export async function downloadSummaryPdf(lines: SummaryLine[], filename: string): Promise<void> {
  Log.d('CANAQUIZ', `building the summary PDF (${lines.length} lines)`);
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
  const safe = filename.replace(/[^a-zA-Z0-9\- ]/g, '_').trim() || 'summary';
  await downloadDecryptedFile(pdf.output('blob'), `${safe}.pdf`);
}
