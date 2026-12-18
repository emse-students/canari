/**
 * The unit of work a parse hands to its Web Worker, and the pure function that does it. Kept apart
 * from the worker's `onmessage` wiring so the same code runs in a worker and in a test, and so the
 * worker bundle links nothing but the parser (no page runtime: `workerScope.test.ts` loads it).
 */
import { parseIcsEvents, type ParsedIcs } from './icsParser';

/** One relayed file to read. */
export interface ParseFile {
  linkId: string;
  ics: string;
}

/** What the page posts: the files of one opening and its window, as epoch milliseconds. */
export interface ParseJob {
  files: ParseFile[];
  from: number;
  to: number;
}

/** One file's answer. */
export interface ParseJobResult {
  linkId: string;
  parsed: ParsedIcs;
}

/** What the worker posts back: the results, or the fact that the job itself failed. */
export type ParseReply = { ok: true; results: ParseJobResult[] } | { ok: false };

/** Parses every file of a job, in order. Each file spends its own work budget. */
export function runParseJob(job: ParseJob): ParseJobResult[] {
  const from = new Date(job.from);
  const to = new Date(job.to);
  return job.files.map((file) => ({
    linkId: file.linkId,
    parsed: parseIcsEvents(file.ics, { from, to }),
  }));
}
