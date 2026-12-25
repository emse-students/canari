import { isQuotaError } from '$lib/db/outboxBlob';
import { Log } from './Log';

/**
 * Why a `localStorage` / `sessionStorage` call threw, decided at the throw from the error NAME,
 * never from its message:
 * - `quota`: the origin is out of space; a write is lost and the member can act (free space).
 * - `unavailable`: the storage itself is refused (`SecurityError`: blocked cookies, a sandboxed
 *   frame) or absent (`ReferenceError`/`TypeError` where the global does not exist); EXPECTED on
 *   those platforms, a fact of the device and not a loss.
 * - `other`: anything else; an accusation.
 */
export type BrowserStorageFault = 'quota' | 'unavailable' | 'other';

/** A storage call that threw, typed by {@link BrowserStorageFault}; the original is the `cause`. */
export class BrowserStorageError extends Error {
  readonly fault: BrowserStorageFault;
  constructor(what: string, cause: unknown) {
    const fault = classifyStorageThrow(cause);
    super(`${what}: browser storage ${fault}`, { cause });
    this.name = 'BrowserStorageError';
    this.fault = fault;
  }
}

/** Classifies what a storage call threw. Name based, so a localised engine message changes nothing. */
export function classifyStorageThrow(e: unknown): BrowserStorageFault {
  if (isQuotaError(e)) return 'quota';
  const name = typeof e === 'object' && e !== null ? (e as { name?: string }).name : undefined;
  if (name === 'SecurityError' || name === 'ReferenceError' || name === 'NotSupportedError') {
    return 'unavailable';
  }
  return 'other';
}

/** The (tag, what, fault) triples already reported, so a 4 s heartbeat on a full disk says it once. */
const reported = new Set<string>();

/** Test seam: forgets what was reported so a case starts from a known state. */
export function resetBrowserStorageReports(): void {
  reported.clear();
}

/**
 * Runs one storage operation and answers whether it completed. A throw is classified, typed as a
 * {@link BrowserStorageError} and LOGGED once per (tag, what, fault): `quota` and `other` warn (a
 * loss), `unavailable` stays at debug (the device simply has no storage). Never throws.
 *
 * `consequence` names what the loss changes ("the next sweep restarts from the head"), so the line
 * explains itself.
 */
export function guardedStorage(
  tag: string,
  what: string,
  consequence: string,
  op: () => void
): boolean {
  try {
    op();
    return true;
  } catch (cause) {
    const error = new BrowserStorageError(what, cause);
    const key = `${tag}|${what}|${error.fault}`;
    if (reported.has(key)) return false;
    reported.add(key);
    const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    const line = `${what} not done (${error.fault}) - ${consequence}`;
    if (error.fault === 'unavailable') Log.d(tag, line, detail.slice(0, 160));
    else Log.w(tag, line, detail.slice(0, 160));
    return false;
  }
}
