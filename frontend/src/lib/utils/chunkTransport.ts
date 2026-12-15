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
 * dynamic import; the handler records the failure here (`recordChunkFailure`) WITH THE ERROR OBJECT,
 * and the crash report (`handleClientError`) matches it by IDENTITY (`matchChunkFailure`: the error
 * Kit reports IS the recorded one), never by the error text and never by time. A record that matches
 * nothing (a PDF export's failed import, then an unrelated render crash) is dropped, so it can never
 * label or retry another page. The one thing read from the error is the chunk's ADDRESS, as data to
 * probe (`chunkUrlOf`).
 *
 * ONE OWNER PER EVENT. Only a `same-build` verdict of `staleBuild` (the server still serves this tab's
 * build) is ours; any other verdict (a deploy, an unreadable `version.json`) belongs to `staleBuild`
 * and is never retried here. For a same-build failure this module owns the single ERROR.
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
  | { kind: 'unprobed' }
  | { kind: 'aborted' }
  /** `staleBuild` owns this event (not a same-build failure): nothing to do here. */
  | { kind: 'not-ours' };

/** One failed dynamic import, recorded where it was typed (`vite:preloadError`). */
export interface ChunkFailure {
  /** The very error object the failed import rejected with; Kit reports the same object. */
  error: unknown;
  /** The chunk's address, or `null` when the event carried none to probe. */
  url: string | null;
  /** The build this tab runs. */
  build: string;
  /** Resolves once `staleBuild` judged the build and, if same-build, the chunk was probed. */
  probe: Promise<ChunkProbe>;
  /** Aborts the probe (the error page unmounted). */
  abort: () => void;
  /** Set when the crash report matched this record to the error it reported. */
  matched: boolean;
}

let current: ChunkFailure | null = null;

/** Takes the record: the error page handles it exactly once. */
export function takeChunkFailure(): ChunkFailure | null {
  const taken = current;
  current = null;
  return taken;
}

/** The record, or `null` (tests and the error page's read). */
export function peekChunkFailure(): ChunkFailure | null {
  return current;
}

/** Test seam: forgets any record. */
export function resetChunkFailure(): void {
  current = null;
}

/**
 * Matches the error Kit reports to the record BY IDENTITY. A match marks the record for the error
 * page and returns it; any other error means the record is stale (its import failed somewhere that
 * never reached a page) and it is dropped, so it cannot label or retry another page.
 */
export function matchChunkFailure(reported: unknown): ChunkFailure | null {
  const rec = current;
  if (rec === null) return null;
  if (rec.error === reported) {
    rec.matched = true;
    return rec;
  }
  console.log('[chunkLoad] dropping a recorded chunk failure that is not the reported error');
  rec.abort();
  current = null;
  return null;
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
 * transport, unless the signal aborted it.
 */
export async function probeChunk(
  fetchFn: typeof fetch,
  url: string,
  signal?: AbortSignal
): Promise<ChunkProbe> {
  try {
    const res = await fetchFn(url, { cache: 'no-store', signal });
    if (res.ok) {
      console.log(`[chunkLoad] ${url} answered ${res.status}: the chunk is served`);
      return { kind: 'served', status: res.status };
    }
    console.log(`[chunkLoad] ${url} answered ${res.status}: the chunk is not served`);
    return { kind: 'refused', status: res.status };
  } catch (err) {
    if (signal?.aborted) {
      console.log(`[chunkLoad] probe of ${url} aborted`);
      return { kind: 'aborted' };
    }
    console.warn(`[chunkLoad] probe of ${url} failed on transport:`, err);
    return { kind: 'transport' };
  }
}

/**
 * Records a failed dynamic import. `verdict` is `staleBuild`'s decision for the same event: only a
 * `same-build` one is ours and probed; any other verdict is `not-ours`.
 */
export function recordChunkFailure(
  payload: unknown,
  build: string,
  fetchFn: typeof fetch,
  verdict: Promise<{ kind: string }>
): ChunkFailure {
  const url = chunkUrlOf(payload);
  const controller = new AbortController();
  console.warn(`[chunkLoad] a lazy module failed to load on build ${build}: ${url ?? '(no url)'}`);
  const probe: Promise<ChunkProbe> = verdict.then((v) => {
    if (v.kind !== 'same-build') {
      console.log(`[chunkLoad] staleBuild verdict ${v.kind}: not a same-build failure, not ours`);
      return { kind: 'not-ours' } as ChunkProbe;
    }
    return url === null
      ? ({ kind: 'unprobed' } as ChunkProbe)
      : probeChunk(fetchFn, url, controller.signal);
  });
  // A new failure replaces the record: the previous one's probe must not run on for nothing.
  current?.abort();
  current = {
    error: payload,
    url,
    build,
    probe,
    abort: () => controller.abort(),
    matched: false,
  };
  return current;
}

/** What the error page does about a recorded failure. */
export type ChunkRecovery = 'retry' | 'show';

/**
 * Decides, once the probe answered, whether the error page retries on its own. Retries only when the
 * chunk is served or the probe failed on transport (or had no address to probe), and only if this
 * (build, address) was not already retried - from durable state that must be proven to persist.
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
  if (probe.kind === 'aborted' || probe.kind === 'not-ours') return 'show';
  if (storage === null) {
    console.warn('[chunkLoad] no sessionStorage: no automatic retry (nothing could stop a loop)');
    return 'show';
  }
  const key = `${CHUNK_RETRY_KEY_PREFIX}${failure.build}:${failure.url ?? 'unknown'}`;
  try {
    if (storage.getItem(key) !== null) {
      console.error(
        `[chunkLoad] ${failure.url ?? '(no url)'} failed again after its one retry on build ${failure.build}: showing the error page`
      );
      return 'show';
    }
    storage.setItem(key, '1');
    if (storage.getItem(key) === null) {
      console.warn('[chunkLoad] sessionStorage does not persist: no automatic retry');
      return 'show';
    }
  } catch (err) {
    console.warn('[chunkLoad] sessionStorage unusable, no automatic retry:', err);
    return 'show';
  }
  console.warn(`[chunkLoad] transport failure on ${failure.url ?? '(no url)'}, retried once`);
  return 'retry';
}

/**
 * The error page's entry: takes the record when the crash report matched it to the page's error,
 * awaits its probe, and runs `retry` when the recovery is `retry`. `signal` aborts the wait when the
 * page unmounts. Returns what it decided.
 */
export async function recoverFromChunkFailure(
  storage: Storage | null,
  retry: () => void,
  signal?: AbortSignal
): Promise<ChunkRecovery | 'none'> {
  const failure = current;
  if (failure === null || !failure.matched) return 'none';
  current = null;
  const onAbort = () => failure.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const probe = await failure.probe;
    if (signal?.aborted) return 'show';
    const decision = decideChunkRecovery(failure, probe, storage);
    if (decision === 'retry') retry();
    return decision;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
