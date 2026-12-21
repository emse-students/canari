/**
 * WHICH PRODUCTION ORIGIN THE NATIVE APP TALKS TO - the ONE place the choice lives.
 *
 * Owner, 2026-12-21: "Je veux que le canari-emse.fr soit un fallback. Donc canari.emse.fr reste
 * prioritaire." The school's IT department may cut `canari.emse.fr` (decision file
 * `docs/wiki/decisions/2026-12-21/production-origin-fallback.md`), while `canari-emse.fr` is our own
 * zone. An EXPLICIT OWNER EXCEPTION to "a fallback is a signal, never a path": every use of the
 * fallback is logged at WARN with its reason.
 *
 * THE MODEL. A native build bakes an ORDERED PAIR: the primary (`VITE_CORE_URL` and its siblings,
 * all one origin) and the fallback (`VITE_FALLBACK_ORIGIN`, empty for an alpha: dev has no `emse.fr`
 * name, so its pair is just itself). The app is on exactly one of the two at any time (`slot`).
 *
 * WHEN IT SWITCHES - on a TRANSPORT failure of the primary only: DNS, connection, TLS, or no answer
 * ({@link isTransportFailure}). Never on an HTTP status: a 502 from the primary is an answer, and the
 * primary is up. The proof that the fallback works is a 2xx JSON answer from its `/api/version`.
 *
 * WHEN IT IS DECIDED - {@link decideOrigin}, always PRIMARY FIRST:
 * - at every cold start (the first refresh awaits it, {@link ensureOriginDecided});
 * - at every foreground resume (`hooks.client.ts`), which is also how the app RETURNS to the primary;
 * - after a transport failure of a request to the primary (`createRoutedFetch`), which is the switch
 *   in mid-session. The failed request itself is not replayed (it may be a write); the next one
 *   follows the choice.
 * Nothing else changes it: there is no timer, and the choice carries no clock.
 *
 * WHO FOLLOWS IT - `resolveServiceUrl` (every `coreUrl()`, `mediaUrl()`, ... built after the choice),
 * the routed `window.fetch` (a base URL captured BEFORE the choice, by a service built at startup,
 * is mapped per request), and every `new WebSocket` site through {@link activeSocketUrl}. Access
 * tokens stay in memory: nothing here stores anything.
 *
 * THE WEB BUILD IS OUT OF SCOPE: a browser tab's storage is bound to its origin, so it cannot change
 * origin and keep a session. {@link originFallbackConfigured} is false off Tauri.
 */

import { Log } from '$lib/utils/Log';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import {
  conformPluginFetch,
  isTransportFailure,
  transportFailureEvidence,
} from '$lib/utils/transportFailure';
import { DEADLINE_MS, fetchUnderDeadline } from '$lib/utils/requestDeadline';

/** The two places the app can be talking to. */
export type OriginSlot = 'primary' | 'fallback';

/** Why a decision was taken, for the log line. */
export type OriginDecisionReason = 'cold-start' | 'resume' | 'transport-failure';

/** The ordered pair this build carries; `fallback` is `null` when the build has none. */
export interface OriginPair {
  primary: string;
  fallback: string | null;
}

/** What {@link decideOrigin} needs, each part injectable (Vite freezes the real baked values). */
export interface OriginDeps {
  pair?: OriginPair | null;
  /** The `fetch` the probes go through; defaults to the HTTP plugin's, never subject to CORS. */
  fetchImpl?: typeof fetch;
}

const PROBE_PATH = '/api/version';

/** Test seam: Vite inlines the real `VITE_*` values, so no test can vary them. */
let pairOverride: OriginPair | null | undefined;

let slot: OriginSlot = 'primary';
let inFlight: Promise<OriginSlot> | null = null;
let firstDecision: Promise<OriginSlot> | null = null;

function bareOrigin(value: string | undefined | null): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    Log.w('originChoice', `ignoring an unparsable baked origin (length=${text.length})`);
    return null;
  }
}

/**
 * The pair this build baked, or `null` when there is no fallback to choose (a web build, an alpha,
 * or a stable built without one). Read per call: it is two env reads.
 */
export function bakedOriginPair(): OriginPair | null {
  if (pairOverride !== undefined) return pairOverride;
  if (!isTauriRuntime()) return null;
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const primary = bareOrigin(env.VITE_CORE_URL);
  const fallback = bareOrigin(env.VITE_FALLBACK_ORIGIN);
  if (!primary || !fallback || primary === fallback) return null;
  return { primary, fallback };
}

/** True when this runtime has a fallback to choose between. */
export function originFallbackConfigured(deps: OriginDeps = {}): boolean {
  return (deps.pair === undefined ? bakedOriginPair() : deps.pair) !== null;
}

/** The slot the app is on now. */
export function activeOriginSlot(): OriginSlot {
  return slot;
}

/**
 * Maps a URL on the PRIMARY origin to the same path on the fallback while the app is on the fallback;
 * anything else (another origin, no fallback chosen) is returned untouched. Idempotent.
 */
export function activeOriginUrl(url: string, deps: OriginDeps = {}): string {
  if (slot !== 'fallback') return url;
  const pair = deps.pair === undefined ? bakedOriginPair() : deps.pair;
  if (!pair?.fallback) return url;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== pair.primary) return url;
    return `${pair.fallback}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    // A relative or unparsable string names no origin, so it is not the primary's.
    return url;
  }
}

/** The WebSocket spelling of {@link activeOriginUrl}: `wss://` primary becomes `wss://` fallback. */
export function activeSocketUrl(url: string, deps: OriginDeps = {}): string {
  if (slot !== 'fallback') return url;
  const pair = deps.pair === undefined ? bakedOriginPair() : deps.pair;
  if (!pair?.fallback) return url;
  const asHttp = url.replace(/^ws(s?):/, 'http$1:');
  const mapped = activeOriginUrl(asHttp, deps);
  if (mapped === asHttp) return url;
  return mapped.replace(/^http(s?):/, 'ws$1:');
}

type ProbeVerdict =
  | { kind: 'answered'; status: number }
  | { kind: 'ok' }
  | { kind: 'no-answer'; evidence: string };

/** One GET of `/api/version`; a TRANSPORT failure is `no-answer`, any status is `answered`. */
async function probe(origin: string, fetchImpl: typeof fetch): Promise<ProbeVerdict> {
  Log.d('originChoice', `probe ${origin}${PROBE_PATH}`);
  try {
    const res = await fetchUnderDeadline(
      fetchImpl,
      `${origin}${PROBE_PATH}`,
      { method: 'GET', cache: 'no-store' },
      'probe',
      DEADLINE_MS.probe
    );
    if (!res.ok) return { kind: 'answered', status: res.status };
    // A 2xx that is not the API's JSON is a captive portal or a parking page, not the backend.
    try {
      const body: unknown = await res.json();
      if (body && typeof body === 'object') return { kind: 'ok' };
    } catch {
      // Not JSON: falls through to the verdict below, which says why.
    }
    return { kind: 'answered', status: -res.status };
  } catch (e) {
    if (isTransportFailure(e)) {
      return { kind: 'no-answer', evidence: transportFailureEvidence(e as Error) };
    }
    // Not a transport failure (a programming error): never read as "the primary is down".
    Log.w('originChoice', `probe of ${origin} failed for a reason that is not a transport one`, e);
    return { kind: 'answered', status: 0 };
  }
}

/**
 * The HTTP plugin's `fetch`, handed over by `createRoutedFetch` (which imports THIS module, so
 * this one cannot import it back). A probe through the plugin is a real network request: no CORS
 * applies, so a failure is a transport failure and never a policy refusal.
 */
let probeFetch: typeof fetch | null = null;

/** Registers the fetch the probes use; `null` forgets it. */
export function setProbeFetch(fetchImpl: typeof fetch | null): void {
  probeFetch = fetchImpl;
}

/**
 * The fetch the probes use. Before `createRoutedFetch` ran (the plugin loads asynchronously at
 * startup) the plugin is imported here, conformed the same way: never the WebView's own `fetch`,
 * whose CORS refusal is indistinguishable from "no answer" and would read as a dead primary.
 */
async function defaultFetch(): Promise<typeof fetch> {
  if (probeFetch) return probeFetch;
  const { fetch: pluginHttpFetch } = await import('@tauri-apps/plugin-http');
  probeFetch = conformPluginFetch(pluginHttpFetch as typeof fetch);
  return probeFetch;
}

/**
 * Decides which slot the app is on, PRIMARY FIRST, and returns it. Single flight: a second caller
 * while one is running gets the running one's answer.
 *
 * - primary answers (any status) -> primary; INFO when this is a return from the fallback;
 * - primary gives no answer, fallback's `/api/version` answers 2xx -> fallback, WARN with the
 *   primary's error class and `reason`;
 * - neither answers -> the slot is kept, WARN (nothing is reachable: the offline path takes over).
 */
export function decideOrigin(
  reason: OriginDecisionReason,
  deps: OriginDeps = {}
): Promise<OriginSlot> {
  const pair = deps.pair === undefined ? bakedOriginPair() : deps.pair;
  if (!pair?.fallback) return Promise.resolve('primary');
  if (inFlight) return inFlight;
  Log.d('originChoice', `deciding (${reason}) from slot=${slot}`);
  const run = (async (): Promise<OriginSlot> => {
    const fetchImpl = deps.fetchImpl ?? (await defaultFetch());
    const primary = await probe(pair.primary, fetchImpl);
    if (primary.kind !== 'no-answer') {
      if (slot === 'fallback') {
        Log.i(
          'originChoice',
          `back on the primary origin (${reason}): it answered (${primary.kind === 'ok' ? 200 : primary.status})`
        );
      }
      slot = 'primary';
      return slot;
    }
    const fallback = await probe(pair.fallback as string, fetchImpl);
    if (fallback.kind === 'ok') {
      Log.w(
        'originChoice',
        `FALLBACK origin chosen (${reason}): the primary gave no answer (${primary.evidence}) and the fallback's ${PROBE_PATH} answered`
      );
      slot = 'fallback';
      return slot;
    }
    Log.w(
      'originChoice',
      `neither origin answered (${reason}): primary ${primary.evidence}; fallback ${
        fallback.kind === 'no-answer' ? fallback.evidence : `status ${fallback.status}`
      }. Staying on ${slot}`
    );
    return slot;
  })()
    .catch((e: unknown): OriginSlot => {
      // The decision machinery itself failed (not a probe): the slot is kept, and it is said.
      Log.w('originChoice', `the decision (${reason}) threw; keeping ${slot}`, e);
      return slot;
    })
    .finally(() => {
      inFlight = null;
    });
  inFlight = run;
  return run;
}

/**
 * Resolves once the FIRST decision of this process is taken (started here if nothing started it).
 * The cold start's first refresh awaits it so the very first request already goes to the right
 * origin. Never rejects: a failed decision leaves the primary.
 */
export function ensureOriginDecided(deps: OriginDeps = {}): Promise<OriginSlot> {
  if (!originFallbackConfigured(deps)) return Promise.resolve('primary');
  if (!firstDecision) {
    firstDecision = decideOrigin('cold-start', deps).catch((e: unknown) => {
      Log.w('originChoice', 'the first decision threw; staying on the primary', e);
      return 'primary' as OriginSlot;
    });
  }
  return firstDecision;
}

/**
 * Called when a request to `url` got NO ANSWER: starts a re-decision when the request was addressed
 * to the primary while the app is on it. Fire and forget; the failed request is not replayed.
 */
export function noteTransportFailure(url: string, deps: OriginDeps = {}): void {
  const pair = deps.pair === undefined ? bakedOriginPair() : deps.pair;
  if (!pair?.fallback || slot !== 'primary') return;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return;
  }
  if (origin !== pair.primary) return;
  void decideOrigin('transport-failure', deps);
}

/** Test seam: the pair a build would have baked (`undefined` reads the real env). */
export function setOriginPairForTests(pair: OriginPair | null | undefined): void {
  pairOverride = pair;
}

/** Test seam: forgets the slot and the flights. */
export function resetOriginChoiceForTests(): void {
  slot = 'primary';
  pairOverride = undefined;
  probeFetch = null;
  inFlight = null;
  firstDecision = null;
}
