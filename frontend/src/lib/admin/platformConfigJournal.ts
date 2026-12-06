import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';

/** One changed setting: who moved which field, from what to what, and when. Ids only. */
export interface PlatformConfigJournalRow {
  id: string;
  actorId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  at: string;
}

/** One page of the journal and the cursor of the next (`null` on the last). */
export interface PlatformConfigJournalPage {
  rows: PlatformConfigJournalRow[];
  next: string | null;
}

/**
 * One page of the setting journal, newest first; `cursor` is the previous page's `next`. Throws on
 * a transport or status failure: the caller says so.
 */
export async function fetchPlatformConfigJournal(
  cursor?: string
): Promise<PlatformConfigJournalPage> {
  Log.d(`admin.platform.journal fetch paged=${cursor !== undefined}`);
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/journal${query}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as Partial<PlatformConfigJournalPage> | null;
  // An answer without rows is not an empty journal: it is an answer this page cannot read.
  if (!body || !Array.isArray(body.rows)) throw new Error('unreadable journal page');
  return { rows: body.rows, next: body.next ?? null };
}

/** A value as the list shows it: an empty one (`null`) reads as a dash, never as the word "null". */
export function journalValueText(value: string | null): string {
  return value === null || value === '' ? '-' : value;
}
