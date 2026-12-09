import { Log } from '$lib/utils/Log';
import { classifyMailFailure, type MailErrorKind } from './mailErrors';

/** Conversation ids asked per search page while the whole folder is counted. */
export const WHOLE_PAGE_SIZE = 500;
/** Conversations acted on per request: one failed batch loses at most this many. */
export const WHOLE_BATCH_SIZE = 200;
/**
 * Whether `count` ids go out in batches, with the count confirmed when destructive: the whole-folder
 * mode, OR any selection larger than one batch. SIZE decides, never the mode alone: a run shrinks the
 * selection after each batch, so a retry of what failed is no longer "the whole folder" and must still
 * not go out as one request.
 */
export function goesInBatches(count: number, wholeMode: boolean): boolean {
  return wholeMode || count > WHOLE_BATCH_SIZE;
}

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

/**
 * Failures after which the next batch may well go through: the connection or the relay's read of the
 * account failed for THIS batch. Every other kind stops the run: credentials, a lapsed session, a
 * refused or unknown request would fail the same way again, and `relay_cap`, `try_again` and
 * `maintenance` mean WAIT - sending more batches into a cap or a maintenance only makes it worse.
 */
const TRANSIENT_KINDS: ReadonlySet<MailErrorKind> = new Set([
  'transport',
  'not_sent',
  'relay_unavailable',
]);

/** Whether a failed batch is one the run goes on after (typed by kind, never by message). */
export function isTransientBatchFailure(kind: MailErrorKind): boolean {
  return TRANSIENT_KINDS.has(kind);
}

/**
 * What a batched action did: the ids it applied to, the batches that failed, and - when the run
 * stopped on a non-transient failure - the kind that stopped it and the ids never attempted.
 */
export interface BatchOutcome {
  done: string[];
  failed: { ids: string[]; error: unknown }[];
  /** The kind of the failure that ended the run early, or `null` when every batch was attempted. */
  stopped: MailErrorKind | null;
  /** The ids after the batch that stopped the run: never sent. */
  notAttempted: string[];
}

/**
 * Runs `run` over `ids` in batches of `size`, in order, one at a time. A TRANSIENT failure (network,
 * relay) is recorded and the rest CONTINUE; a non-transient one (auth, a refused request) is recorded
 * and the run STOPS, the rest reported as `notAttempted`: the same request would fail for each of
 * them. `onProgress` is told after each batch how many ids were handled. Deterministic and
 * resumable: the caller re-runs on what was not done.
 */
export async function runInBatches(
  ids: readonly string[],
  run: (batch: string[]) => Promise<unknown>,
  onProgress: (handled: number, total: number) => void = () => undefined,
  size: number = WHOLE_BATCH_SIZE
): Promise<BatchOutcome> {
  Log.d('MAIL-WHOLE', `run ${ids.length} id(s) in batches of ${size}`);
  const outcome: BatchOutcome = { done: [], failed: [], stopped: null, notAttempted: [] };
  let handled = 0;
  for (let i = 0; i < ids.length; i += size) {
    const batch = ids.slice(i, i + size);
    try {
      await run(batch);
      outcome.done.push(...batch);
    } catch (error) {
      const kind = classifyMailFailure(error).kind;
      outcome.failed.push({ ids: batch, error });
      handled += batch.length;
      onProgress(handled, ids.length);
      if (!isTransientBatchFailure(kind)) {
        outcome.stopped = kind;
        outcome.notAttempted = ids.slice(i + size);
        Log.w(
          'MAIL-WHOLE',
          `a batch of ${batch.length} failed (${kind}) - the run stops, ${outcome.notAttempted.length} not attempted`
        );
        return outcome;
      }
      Log.w('MAIL-WHOLE', `a batch of ${batch.length} failed (${kind}) - the rest continue`);
      continue;
    }
    handled += batch.length;
    onProgress(handled, ids.length);
  }
  return outcome;
}
