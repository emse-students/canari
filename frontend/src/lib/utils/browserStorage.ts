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

/** How many times each (tag, what, fault) has thrown on this page, for the periodic count line. */
const counts = new Map<string, number>();

/** Test seam: forgets what was counted so a case starts from a known state. */
export function resetBrowserStorageReports(): void {
  counts.clear();
}

/** Whether the nth occurrence speaks: the first, then the 10th, 100th, 1000th... (no timer). */
export function speaksAtCount(n: number): boolean {
  if (n === 1) return true;
  for (let step = 10; step <= n; step *= 10) if (n === step) return true;
  return false;
}

/**
 * Counts one failed storage call and says so: on the first occurrence of each (tag, what, fault),
 * then with a running count on the 10th, 100th, 1000th... Shared by {@link guardedStorage} and
 * {@link guardedStorageRead}. The line carries the error NAME only (see `guardedStorage`).
 */
function reportStorageFault(
  tag: string,
  what: string,
  consequence: string,
  cause: unknown,
  lossLevel: 'd' | 'w'
): void {
  const error = new BrowserStorageError(what, cause);
  const key = `${tag}|${what}|${error.fault}`;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  if (!speaksAtCount(n)) return;
  const name = cause instanceof Error ? cause.name : typeof cause;
  const line = `${what} not done (${error.fault}${n > 1 ? `, ${n} times` : ''}) - ${consequence}`;
  if (error.fault === 'unavailable' && lossLevel === 'd') Log.d(tag, line, name);
  else Log.w(tag, line, name);
}

/**
 * Runs one storage operation and answers whether it completed. A throw is classified, typed as a
 * {@link BrowserStorageError} and LOGGED: on the first occurrence of each (tag, what, fault), then
 * with a running count on the 10th, 100th, 1000th..., so a 4 s heartbeat on a full disk is not a
 * flood and its loss rate stays measurable. `quota` and `other` warn (a loss); `unavailable`
 * stays at debug (the device simply has no storage) unless the caller passes `lossLevel: 'w'`,
 * for a write whose loss is itself a defect (a leader claim other tabs cannot see). Never throws.
 *
 * The line carries the error NAME only: a browser's quota message can embed the storage key, and
 * the per-account keys hold the full user and device ids.
 *
 * `consequence` names what the loss changes, so the line explains itself.
 */
export function guardedStorage(
  tag: string,
  what: string,
  consequence: string,
  op: () => void,
  lossLevel: 'd' | 'w' = 'd'
): boolean {
  return guardedStorageRead(
    tag,
    what,
    consequence,
    () => {
      op();
      return true;
    },
    false,
    lossLevel
  );
}

/**
 * The read twin of {@link guardedStorage}: answers what `op` returned, or `fallback` when the
 * storage call threw. The throw is classified and logged exactly as `guardedStorage` does (once
 * per cause, a count on the 10th, never the message), so a read that falls back leaves a line
 * instead of passing for "nothing stored". Never throws.
 */
export function guardedStorageRead<T>(
  tag: string,
  what: string,
  consequence: string,
  op: () => T,
  fallback: T,
  lossLevel: 'd' | 'w' = 'd'
): T {
  try {
    return op();
  } catch (cause) {
    reportStorageFault(tag, what, consequence, cause, lossLevel);
    return fallback;
  }
}

/**
 * `sessionStorage` when the page may use it, else `null`. Reading the global itself can throw
 * (`SecurityError` under blocked site data), so the access is touched here and a refusal is
 * classified and logged like any storage fault; an engine with no `sessionStorage` at all is
 * simply `null`, a fact of the platform and not a fault.
 */
export function sessionStorageOrNull(tag: string): Storage | null {
  return guardedStorageRead<Storage | null>(
    tag,
    'opening sessionStorage',
    'running without per-tab storage',
    () => {
      if (typeof sessionStorage === 'undefined') return null;
      // Touch it: a denied storage throws on ACCESS, and some engines only on the first call.
      sessionStorage.getItem('');
      return sessionStorage;
    },
    null
  );
}
