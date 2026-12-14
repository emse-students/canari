/**
 * NAMES THE OWNER OF A `[TAURI] Couldn't find callback id N` LINE.
 *
 * Tauri's own warning says only "the app was reloaded while Rust was running an operation", which
 * is false for the ones seen on the Mi 9T (2026-12-09: a single page, no reload, one distinct id
 * every ~12 s after entering /mail). The runtime keeps its callback registry in a `Map` it exposes
 * (`__TAURI_INTERNALS__.callbacks`), so each registration is stamped there with its time and the
 * frames that made it. When the runtime then warns about an id, the id's age tells the two owners
 * apart: a response callback (`invoke`) lives milliseconds, so a late answer to one means the
 * native side answered a command TWICE; a channel lives as long as its stream, so an id seconds old
 * is a stream whose callback was unregistered while the native side kept sending. One extra line,
 * only when the runtime warned, carrying the evidence the warning lacks. It never mutes the line.
 *
 * Absent outside Tauri (no registry), where this is a no-op by design. It reads the warning on the
 * console wrapper that feeds the in-app log ({@link observeConsoleWarnings}), never on a `console.warn`
 * wrapper of its own: 1.10.1 shipped it as one and 106 warnings in the log had no line after them.
 */
import { Log } from './Log';
import { observeConsoleWarnings } from './logTruncate';

/** How many registrations are remembered; the oldest leave first. A warning for an older id has no owner. */
const REMEMBERED = 256;

interface Registration {
  at: number;
  /** The captured Error, UNREAD: the engine formats `.stack` only on first access, so a registration costs no string. */
  trace: Error;
}

const WARNING = /Couldn't find callback id (\d+)/;

/** The text after the stack's own frames, cut to what names the caller without carrying a URL. */
function callerFrames(trace: Error): string {
  const lines = String(trace.stack ?? '').split('\n');
  return lines
    .slice(2, 6)
    .map((l) =>
      l
        .trim()
        .replace(/\(?https?:\/\/[^/]+/g, '(')
        .replace(/:\d+:\d+\)?$/, '')
    )
    .join(' < ');
}

let installed = false;

/**
 * Wraps the runtime's callback registry and observes the console's warnings. Idempotent. `now` is a seam for tests.
 */
export function installTauriCallbackAudit(now: () => number = Date.now): void {
  if (installed) return;
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: { callbacks?: Map<number, unknown> } }
  ).__TAURI_INTERNALS__;
  const registry = internals?.callbacks;
  if (!registry || typeof registry.set !== 'function') {
    // Outside Tauri there is nothing to audit. INSIDE it a missing registry means the runtime stopped
    // exposing it, and the audit would stay silent for ever: that is said once.
    if (internals)
      Log.w('TAURI', 'callback audit not installed: the runtime exposes no callback registry');
    else Log.d('TAURI', 'callback audit not installed: not running under Tauri');
    return;
  }
  installed = true;
  const known = new Map<string, Registration>();
  const set = registry.set.bind(registry);
  registry.set = ((id: number, callback: unknown) => {
    known.set(String(id), { at: now(), trace: new Error() });
    if (known.size > REMEMBERED) known.delete(known.keys().next().value as string);
    return set(id, callback);
  }) as typeof registry.set;
  observeConsoleWarnings(({ args }) => {
    const id = typeof args[0] === 'string' ? WARNING.exec(args[0])?.[1] : undefined;
    if (!id) return;
    const registration = known.get(id);
    // The runtime's own warning above IS the accusation; this line is its evidence, so it is not a
    // second warning for the same stray.
    Log.i(
      'TAURI',
      registration
        ? `callback ${id} was registered ${now() - registration.at} ms ago by ${callerFrames(registration.trace)}`
        : `callback ${id} was registered before this page began to remember (or never by it)`
    );
  });
}

/** Forgets the install, for a test that starts a fresh registry. */
export function forgetTauriCallbackAuditForTest(): void {
  installed = false;
}
