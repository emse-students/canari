/**
 * NAMES THE READER BEHIND A SVELTE `derived_inert` WARNING.
 *
 * Svelte says `derived_inert` when a `$derived` is read after its owning block went out (an outro
 * still running) or was destroyed. The warning carries no component and the in-app log keeps no
 * stack, so the line alone cannot name what reads it (owner logs 1.8.3 and 1.10.0, 8 lines). The
 * warning is emitted synchronously from the read, so the stack at `console.warn` IS the reader:
 * one extra info line carries its first frames (host stripped, file:line:column kept so a source
 * map can name them). The warning itself is never muted. A no-op once installed.
 */
import { Log } from './Log';

/** The warning's own id, in both the dev ("[svelte] derived_inert") and production (a URL) form. */
const WARNING = /derived_inert/;

/** How many frames after the audit's own are kept. */
const FRAMES = 6;

/** A stack line that is a frame ("at f (url)" in V8, "f@url" in WebKit), not the header line. */
const FRAME = /\bat\s|@/;

/**
 * The reader's frames out of a stack: the header and the audit's own frames dropped by content,
 * never by a fixed count (a minified build has another depth), every host removed.
 */
export function readerFrames(stack: string | undefined): string {
  return String(stack ?? '')
    .split('\n')
    .filter((line) => FRAME.test(line) && !line.includes('svelteWarningAudit'))
    .slice(0, FRAMES)
    .map((line) => line.trim().replace(/\(?https?:\/\/[^/]+/g, '('))
    .join(' < ');
}

let installed = false;

/** Wraps `console.warn`. Idempotent. */
export function installSvelteWarningAudit(): void {
  if (installed) return;
  installed = true;
  const warn = console.warn.bind(console);
  const wrapper = (...args: unknown[]): void => {
    warn(...args);
    if (typeof args[0] !== 'string' || !WARNING.test(args[0])) return;
    // The warning above IS the accusation; this line is its evidence, so it is not a second warning.
    // V8 (Android WebView) drops this wrapper and everything above it itself; elsewhere the
    // wrapper's own frame is filtered by content in `readerFrames`.
    const holder: { stack?: string } = {};
    if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(holder, wrapper);
    else holder.stack = new Error().stack;
    Log.i('SVELTE', `derived_inert read by ${readerFrames(holder.stack)}`);
  };
  console.warn = wrapper;
}

/** Forgets the install, for a test that starts afresh. */
export function forgetSvelteWarningAuditForTest(): void {
  installed = false;
}
