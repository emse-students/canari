/**
 * NAMES THE READER BEHIND A SVELTE `derived_inert` WARNING.
 *
 * Svelte says `derived_inert` when a `$derived` is read after its owning block went out (an outro
 * still running) or was destroyed. The warning carries no component and the in-app log keeps no
 * stack, so the line alone cannot name what reads it (owner logs 1.8.3 and 1.10.0, 8 lines). The
 * warning is emitted synchronously from the read, so the stack at `console.warn` IS the reader
 * (given by the console wrapper that feeds the in-app log, {@link observeConsoleWarnings}):
 * one extra info line carries its first frames (host stripped, file:line:column kept so a source
 * map can name them). The warning itself is never muted. A no-op once installed.
 */
import { Log } from './Log';
import { readerFrames } from './stackFrames';
import { observeConsoleWarnings } from './logTruncate';

/** The warning's own id, in both the dev ("[svelte] derived_inert") and production (a URL) form. */
const WARNING = /derived_inert/;

let installed = false;

/** Observes the console's warnings. Idempotent. */
export function installSvelteWarningAudit(): void {
  if (installed) return;
  installed = true;
  observeConsoleWarnings(({ args, callerStack }) => {
    if (typeof args[0] !== 'string' || !WARNING.test(args[0])) return;
    // The warning above IS the accusation; this line is its evidence, so it is not a second warning.
    Log.i('SVELTE', `derived_inert read by ${readerFrames(callerStack, ['svelteWarningAudit'])}`);
  });
}

/** Forgets the install, for a test that starts afresh. */
export function forgetSvelteWarningAuditForTest(): void {
  installed = false;
}
