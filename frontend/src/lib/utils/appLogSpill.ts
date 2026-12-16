import { invoke } from '@tauri-apps/api/core';
import { isIosTauriRuntime } from './appVersion';

/**
 * THE IN-APP LOG'S HAND-OFF TO THE NATIVE PROCESS (2026-12-15).
 *
 * The ring lives in the WebView's IndexedDB, written by the WebContent process, which iOS suspends
 * independently of the app process's background task: a leave-screen batch written from JS froze
 * mid-flight and reached disk only at the next launch (iPhone 12, `1.10.3-alpha.7`). So the page
 * hands the pending lines to the native process synchronously when it leaves the screen
 * (`applog_spill_append`, `commands/applog_spill.rs`), and folds them into the ring at the next boot.
 *
 * iOS only: an Android WebView is not suspended seconds after leaving the screen, and a web tab or
 * desktop window has no native process to hand to. Everywhere else every function here is a no-op.
 */

/** One hand-off: a contiguous run of one session's lines, by sequence number. */
export interface SpillRecord {
  session: string;
  firstSeq: number;
  lastSeq: number;
  text: string;
  /**
   * The sequence number of each line, present ONLY when the run has holes (a memory-bound drop inside
   * a re-queued batch): the fold then trims by number, exactly. Absent = contiguous.
   */
  seqs?: number[];
}

/** True where the hand-off exists (the iOS shell). */
export function isSpillAvailable(): boolean {
  return isIosTauriRuntime();
}

/** Hands one record to the native process. Rejects when the native side refuses it. */
export function appendSpill(record: SpillRecord): Promise<void> {
  return invoke<void>('applog_spill_append', { record: JSON.stringify(record) });
}

/** The records the native process holds, oldest first, parsed; `bad` counts the unreadable ones. */
export async function readSpill(): Promise<{
  records: SpillRecord[];
  raw: string[];
  total: number;
  bad: number;
}> {
  const raw = await invoke<string[]>('applog_spill_read');
  const records: SpillRecord[] = [];
  let bad = 0;
  for (const line of raw) {
    try {
      const r = JSON.parse(line) as Partial<SpillRecord>;
      if (
        typeof r.session === 'string' &&
        typeof r.text === 'string' &&
        Number.isInteger(r.firstSeq) &&
        Number.isInteger(r.lastSeq)
      ) {
        // `seqs` is trusted only as a list of integers: anything else is ignored (contiguous fallback).
        if (!Array.isArray(r.seqs) || !r.seqs.every(Number.isInteger)) delete r.seqs;
        records.push(r as SpillRecord);
        continue;
      }
    } catch {
      // counted below
    }
    bad++;
  }
  return { records, raw, total: raw.length, bad };
}

/**
 * Tells the native process which records are stored in the ring: the lines {@link readSpill} returned,
 * verbatim. Removal is by identity, never by count, so records appended (or a bound drop) since the
 * read cannot make it delete unread ones.
 */
export function discardSpill(raw: string[]): Promise<void> {
  return invoke<void>('applog_spill_discard', { records: raw });
}
