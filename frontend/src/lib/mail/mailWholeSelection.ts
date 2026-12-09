import { Log } from '$lib/utils/Log';

/** Conversation ids asked per search page while the whole folder is counted. */
export const WHOLE_PAGE_SIZE = 500;
/** Conversations acted on per request: one failed batch loses at most this many. */
const WHOLE_BATCH_SIZE = 200;
/** Hard stop on the pages read, so a server that never ends its list cannot loop forever. */
const MAX_PAGES = 400;

/** One page of ids, and whether the server holds more after it. */
export interface IdPage {
  ids: string[];
  hasMore: boolean;
}

/**
 * Reads every conversation id of the folder (or search) that `fetchPage` lists, page by page. Zimbra
 * reports no conversation total, so the count IS this walk: exact, and the same set the batches then
 * act on. Terminates on the server's own `more` flag (or an empty page, or the page cap: logged).
 */
export async function collectAllIds(
  fetchPage: (offset: number, limit: number) => Promise<IdPage>,
  onProgress: (read: number) => void = () => undefined
): Promise<string[]> {
  Log.d('MAIL-WHOLE', 'collect every id of the folder');
  const seen = new Set<string>();
  const ids: string[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await fetchPage(offset, WHOLE_PAGE_SIZE);
    // A conversation that moved up between two pages comes back in the next: kept once.
    for (const id of got.ids) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    offset += got.ids.length;
    onProgress(ids.length);
    if (!got.hasMore || got.ids.length === 0) return ids;
  }
  Log.w('MAIL-WHOLE', `stopped at the page cap with ${ids.length} id(s)`);
  return ids;
}

/** What a batched action did: the ids it applied to, and the batches that failed. */
export interface BatchOutcome {
  done: string[];
  failed: { ids: string[]; error: unknown }[];
}

/**
 * Runs `run` over `ids` in batches of `size`, in order, one at a time. A batch that throws is
 * recorded and the rest CONTINUE (never an all-or-nothing loop); `onProgress` is told after each
 * batch how many ids were handled. Deterministic and resumable: the caller re-runs on `failed`.
 */
export async function runInBatches(
  ids: readonly string[],
  run: (batch: string[]) => Promise<unknown>,
  onProgress: (handled: number, total: number) => void = () => undefined,
  size: number = WHOLE_BATCH_SIZE
): Promise<BatchOutcome> {
  Log.d('MAIL-WHOLE', `run ${ids.length} id(s) in batches of ${size}`);
  const outcome: BatchOutcome = { done: [], failed: [] };
  let handled = 0;
  for (let i = 0; i < ids.length; i += size) {
    const batch = ids.slice(i, i + size);
    try {
      await run(batch);
      outcome.done.push(...batch);
    } catch (error) {
      Log.w('MAIL-WHOLE', `a batch of ${batch.length} failed - the rest continue`);
      outcome.failed.push({ ids: batch, error });
    }
    handled += batch.length;
    onProgress(handled, ids.length);
  }
  return outcome;
}
