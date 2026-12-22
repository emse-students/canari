/**
 * THE EXPORT OF A DOSSIER, drawn ON THE REFERENT'S PHONE and nowhere else: nothing of it goes through
 * the server. It exists only after the depositor's consent (a `consent` entry of the signed log, one
 * consent for one export) and its making is recorded in the log (`export-record`). The attached files
 * are listed and never included: they stay encrypted in the dossier.
 */
import { m } from '$lib/paraglide/messages';
import { downloadLinesPdf, type PdfLine } from '$lib/pdf/linesPdf';
import type { Selections } from '$lib/forms/fillAnswers';
import { Log } from '$lib/utils/Log';
import { answeredLines } from './answeredLines';
import { savedName } from './attachments';
import type { SchemeDocument } from './document';
import { lifeText } from './lifecycle';
import type { TalkLine } from './ownDossier.svelte';

/** One line of the PDF, drawn in order. */
export type ExportLine = PdfLine;

/**
 * What the PDF says, in order: the scheme and the state, the report under its questions, then the talk
 * (messages and life cycle lines). Pure, so a test can say exactly what leaves the phone: no date of
 * reading, no device, no account id, only the names the referents' space already shows.
 */
export function exportLines(input: {
  state: string;
  document: SchemeDocument;
  answers: Selections;
  talk: TalkLine[];
  nameOf: (account: string) => string;
}): ExportLine[] {
  Log.d('VSS', 'building the export lines');
  const lines: ExportLine[] = [
    // No scheme name, no date, no dossier id: the file says nothing of where it comes from.
    { text: m.vss_export_title(), heading: true },
    { text: m.vss_export_state({ state: input.state }) },
    { text: m.vss_export_report(), heading: true, gap: true },
  ];
  const files: string[] = [];
  let position = 0;
  for (const answered of answeredLines(input.document, input.answers)) {
    if (answered.file) {
      position += 1;
      files.push(savedName(answered.file, position));
      continue;
    }
    lines.push({ text: answered.label, heading: true, gap: true });
    if (answered.text) lines.push({ text: answered.text });
    if (answered.comment) lines.push({ text: answered.comment });
  }
  if (files.length > 0) {
    lines.push({ text: m.vss_export_files_omitted({ names: files.join(', ') }), gap: true });
  }
  lines.push({ text: m.vss_export_talk(), heading: true, gap: true });
  for (const line of input.talk) {
    if (line.kind === 'arrival') continue;
    if (line.kind === 'life') {
      lines.push({ text: `- ${lifeText(line, 'referent', input.nameOf)}` });
      continue;
    }
    const who = line.account === null ? m.vss_export_depositor() : input.nameOf(line.account);
    lines.push({ text: `${who}: ${line.text ?? m.vss_talk_unreadable()}` });
  }
  return lines;
}

/** Draws the lines through the app's one text PDF path; a neutral name carries no scheme, date or dossier. */
export function downloadExportPdf(lines: ExportLine[]): Promise<void> {
  Log.d('VSS', 'drawing the export PDF');
  return downloadLinesPdf(lines, 'export.pdf');
}
