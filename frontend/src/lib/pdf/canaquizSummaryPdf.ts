import { downloadLinesPdf } from './linesPdf';
import { Log } from '$lib/utils/Log';
import type { SummaryLine } from '$lib/canaquiz/resultsSummary';

/**
 * Draws the CanaQuiz summary as vector text (A4, app fonts) through the shared PDF path. The lines come
 * from `summaryLines`, so nothing hidden or last-placed can reach the file from here.
 */
export async function downloadSummaryPdf(lines: SummaryLine[], filename: string): Promise<void> {
  Log.d('CANAQUIZ', `building the summary PDF (${lines.length} lines)`);
  const safe = filename.replace(/[^a-zA-Z0-9\- ]/g, '_').trim() || 'summary';
  await downloadLinesPdf(lines, `${safe}.pdf`);
}
