/**
 * A ROUTE'S CODE FAILED TO LOAD ON THE BUILD THE SERVER STILL SERVES: A TRANSPORT FAILURE, RETRIED ONCE.
 *
 * Read from a test seat's app log on dev (2026-12-15): `/chat` drew SvelteKit's 500 page after
 * `TypeError: Failed to fetch dynamically imported module .../nodes/48.<hash>.js`. The chunk existed,
 * the build was current (`staleBuild` said `same-build`), and "Retry" recovered it: a request that
 * stalled or was reset, not a defect. `staleBuild` rightly offers no reload for it; nothing else
 * recovered it, so the reader met a crash page for a network blip.
 *
 * CLASSIFIED AT THE THROW. `vite:preloadError` is the typed event Vite dispatches for a failed
 * dynamic import; the handler records the failure here (`recordChunkFailure`) and the crash report
 * (`handleClientError`) and the error page read THE RECORD, never the error text, to tell a failed
 * route-node import from a render crash. The one thing read from the error is the chunk's ADDRESS,
 * as data to probe, never as a classifier (`chunkUrlOf`).
 *
 * THE CAUSE IS NAMED, NOT GUESSED. The failing address is fetched once (`probeChunk`, `no-store`). A
 * status is an ANSWER: `200` says the chunk is served (the earlier failure was transport), anything
 * else says the server refused it (a missing chunk is a defect, ERROR, never retried). A thrown fetch
 * is transport. Either way the log names which, so the next occurrence explains itself.
 *
 * RECOVERED DETERMINISTICALLY, ONCE. When the chunk is served or the probe itself failed on
 * transport, the error page re-runs the navigation exactly as its Retry button does. The guard is
 * durable state - a `sessionStorage` key per (build, chunk address), written BEFORE the retry - and no
 * timer: a second failure for the same key shows the error page and logs ERROR.
 *
 * THE AUTO-RETRY IS A SIGNAL, NEVER A SILENT PATH. It logs `[chunkLoad] transport failure on <url>,
 * retried once` at WARN. Its rate is read from the app logs (see the wiki page `frontend/architecture`,
 * "A route chunk fails on the served build"): a rate that climbs is a network or server defect.
 */

/** `sessionStorage` key prefix: one entry per (build, chunk address) that was auto-retried. */
export const CHUNK_RETRY_KEY_PREFIX = 'canari:chunk-retry:';

/** What fetching the failing chunk again says. */
export type ChunkProbe =
  | { kind: 'served'; status: number }
  | { kind: 'refused'; status: number }
  | { kind: 'transport' }
  | { kind: 'unprobed' };

/** One failed dynamic import, recorded where it was typed (`vite:preloadError`). */
export interface ChunkFailure {
  /** The chunk's address, or `null` when the event carried none to probe. */
  url: string | null;
  /** The build this tab runs. */
  build: string;
  /** The probe of that address, started at the throw; the error page awaits it. */
  probe: Promise<ChunkProbe>;
}

let current: ChunkFailure | null = null;

/** The latest failed dynamic import not yet taken by the error page, or `null`. */
export function peekChunkFailure(): ChunkFailure | null {
  return current;
}

/** Takes the record: the error page handles it exactly once. */
export function takeChunkFailure(): ChunkFailure | null {
  const taken = current;
  current = null;
  return taken;
}

/** Test seam: forgets any record. */
export function resetChunkFailure(): void {
  current = null;
}

/**
 * The address of the chunk a `vite:preloadError` payload failed on. THE ONE PLACE AN ERROR'S TEXT IS
 * READ: as the address to probe (the browser puts it in the message and nowhere else), never to decide
 * what kind of failure it is - the event type did that. `null` when none is found.
 */
export function chunkUrlOf(payload: unknown): string | null {
  const message =
    typeof payload === 'object' && payload !== null && 'message' in payload
      ? String((payload as { message: unknown }).message)
      : '';
  const found = /https?:\/\/[^\s'"]+|\/[^\s'"]+\.m?js/.exec(message);
  return found ? found[0] : null;
}

/**
 * Fetches the chunk once. A status is an answer (`served` on 2xx, `refused` otherwise); a throw is
 * transport.
 */
export async function probeChunk(fetchFn: typeof fetch, url: string): Promise<ChunkProbe> {
  console.log(`[chunkLoad] probing ${url}`);
  try {
    const res = await fetchFn(url, { cache: 'no-store' });
    if (res.ok) {
      console.log(`[chunkLoad] ${url} answered ${res.status}: the chunk is served`);
      return { kind: 'served', status: res.status };
    }
    console.log(`[chunkLoad] ${url} answered ${res.status}: the chunk is not served`);
    return { kind: 'refused', status: res.status };
  } catch (err) {
    console.warn(`[chunkLoad] probe of ${url} failed on transport:`, err);
    return { kind: 'transport' };
  }
}

/** Records a failed dynamic import and starts its probe. Called by the `vite:preloadError` handler. */
export function recordChunkFailure(
  payload: unknown,
  build: string,
  fetchFn: typeof fetch
): ChunkFailure {
  const url = chunkUrlOf(payload);
  console.warn(`[chunkLoad] a route module failed to load on build ${build}: ${url ?? '(no url)'}`);
  const probe: Promise<ChunkProbe> =
    url === null ? Promise.resolve({ kind: 'unprobed' }) : probeChunk(fetchFn, url);
  current = { url, build, probe };
  return current;
}

/** What the error page does about a recorded failure. */
export type ChunkRecovery = 'retry' | 'show';

/**
 * Decides, once the probe answered, whether the error page retries on its own. Pure over its inputs.
 * Retries only when the chunk is served or the probe failed on transport (or had no address to
 * probe), and only if this (build, address) was not already retried - from durable state.
 */
export function decideChunkRecovery(
  failure: ChunkFailure,
  probe: ChunkProbe,
  storage: Storage | null
): ChunkRecovery {
  if (probe.kind === 'refused') {
    console.error(
      `[chunkLoad] ${failure.url} answered ${probe.status} on build ${failure.build}: a missing chunk, not retried`
    );
    return 'show';
  }
  const key = `${CHUNK_RETRY_KEY_PREFIX}${failure.build}:${failure.url ?? 'unknown'}`;
  let already = false;
  try {
    already = (storage?.getItem(key) ?? null) !== null;
  } catch (err) {
    console.warn(
      '[chunkLoad] sessionStorage unreadable, treating the retry as already taken:',
      err
    );
    return 'show';
  }
  if (already) {
    console.error(
      `[chunkLoad] ${failure.url ?? '(no url)'} failed again after its one retry on build ${failure.build}: showing the error page`
    );
    return 'show';
  }
  try {
    storage?.setItem(key, '1');
  } catch (err) {
    console.warn('[chunkLoad] sessionStorage unwritable, no automatic retry (it could loop):', err);
    return 'show';
  }
  console.warn(`[chunkLoad] transport failure on ${failure.url ?? '(no url)'}, retried once`);
  return 'retry';
}

/**
 * The error page's entry: takes the record (if a failed route import is what this page shows), awaits
 * its probe, and runs `retry` when the recovery is `retry`. Returns what it decided.
 */
export async function recoverFromChunkFailure(
  storage: Storage | null,
  retry: () => void
): Promise<ChunkRecovery | 'none'> {
  const failure = takeChunkFailure();
  if (failure === null) return 'none';
  const decision = decideChunkRecovery(failure, await failure.probe, storage);
  if (decision === 'retry') retry();
  return decision;
}
