/**
 * Truncation of long identifiers in logs, for a compact and readable display. Web replica of
 * the logic applied on the Android side by test_adb.py, so that logs from both platforms share
 * the same condensed format.
 */

/** Canonical UUID (8-4-4-4-12), case-insensitive. */
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Hex run of at least 16 characters (64-hex userId, keys, SHA-256 hashes...). */
const LONG_HEX_RE = /\b[0-9a-f]{16,}\b/gi;

let installed = false;

/** Two digits of a minute or a second, three of a millisecond. */
function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/**
 * The prefix every console line gets, and the two clocks in it are not the same fact.
 *
 * **THE COLD-START TARGET IS UNDER ONE SECOND AND THESE LINES WERE ACCURATE TO ONE SECOND.** The
 * production export of 2026-09-16 puts `Initialised in WEB mode`, `Verifying PIN...`,
 * `MLS state loaded from IndexedDB` and `Initialising MLS (vault device key path)...` all on the
 * same `[13:32:42]`. A budget cannot be spent against a ruler whose smallest division IS the
 * budget. Worse, the lines that carried no clock at all - `[MLS] key package census`,
 * `[MLS] generateKeyPackage via worker`, every `[API]` line - could not be placed against the ones
 * that did.
 *
 * The WALL CLOCK, at millisecond precision, is what lines a log up with a network waterfall, a
 * server log, or a second device's export. Built by hand rather than by `toLocaleTimeString`, which
 * gives neither the milliseconds nor the same format on two machines.
 *
 * **THERE IS NO `+Nms` OFFSET SINCE 2026-09-20, AND ITS REMOVAL WAS THE CONDITION IT SHIPPED
 * UNDER** (user, 2026-09-18: it is switched off when the cold-start work closes, having read
 * `+428270ms` seven minutes into a session). It printed `performance.now()` on every line because
 * **nothing in a console export says when the page began**, so the distance between the navigation
 * and the app's first word could not be measured any other way - and that distance was 69% of the
 * 2026-09-18 boot.
 *
 * It is gone because that measurement now has an instrument of its own: `markBoot('app-first-line')`
 * records exactly the same quantity, as one number rather than a subtraction the reader performs on
 * every line, and it reported 331-485 ms across three production readings on 2026-09-20. **A second
 * instrument for a question one already answers is noise on every line the application ever
 * prints** - which is the whole objection the user raised. The boot bench is
 * {@link installBootBenchDevTools}, read with `window.__canariBootBench.get()`.
 * [cold-start](../../../../docs/wiki/frontend/cold-start.md).
 */
function logPrefix(): string {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read once, never stored, never mutated
  const now = new Date();
  const clock = `${pad(now.getHours(), 2)}:${pad(now.getMinutes(), 2)}:${pad(now.getSeconds(), 2)}.${pad(now.getMilliseconds(), 3)}`;
  return `[${clock}]`;
}

/**
 * Reduces UUIDs and long hexadecimal runs (>= 16 characters) to their first 8 characters
 * followed by " ... ". Short hex values (epochs, counters, CSS colors) are left untouched.
 */
export function truncateLogIds(text: string): string {
  return text
    .replace(UUID_RE, (m) => m.slice(0, 8) + '…')
    .replace(LONG_HEX_RE, (m) => m.slice(0, 8) + '…');
}

/**
 * Installs the one rule every console line obeys: a millisecond timestamp in front of it, and long
 * identifiers condensed inside it. String arguments are condensed via {@link truncateLogIds}; the
 * others (objects, errors) pass through unchanged. Idempotent: wraps the console only once
 * regardless of how many times it is called.
 *
 * Covers every web log from a single entry point - `[API]`, `[WS]`, `appendLog`, `[RUST::INFO]`… -
 * without touching the dozens of call sites. Installed from `hooks.client.ts`, the earliest client
 * seam there is, so it is in place before anything has spoken.
 *
 * THE PREFIX IS ITS OWN ARGUMENT, never concatenated onto the first one. `console.log(obj)` is a
 * legitimate call and prepending a string to it would turn an inspectable object into text; passing
 * the prefix separately leaves every argument exactly as its caller wrote it. This is safe here
 * because nothing in this codebase uses a `%s`/`%c` format string, where the first argument is a
 * specifier rather than a value.
 *
 * WHAT IT CANNOT REACH IS A WORKER. Each worker has its own global console and never runs this
 * file, so `mlsKeyPackage.worker` and its siblings still print unstamped. They are the one place a
 * reader must fall back to ordering.
 *
 * `sink`, when given, receives every non-`debug` line AFTER it is printed - the in-app log
 * (`appLog.captureConsoleLine`) is wired here and nowhere else. It is a parameter rather than an
 * import so this module stays a leaf: the sink's redaction imports {@link truncateLogIds}.
 *
 * `redactPrinted`, when given, runs on every string argument before it is PRINTED (the sink still
 * receives the unredacted line and applies its own, stricter redaction): the live devtools console
 * must not echo what the stored log withholds (`appLogRedact.redactConsoleProse`).
 */
export function installConsoleIdTruncation(
  sink?: ConsoleSink,
  redactPrinted?: (line: string) => string
): void {
  if (installed) return;
  installed = true;

  const methods = ['log', 'debug', 'info', 'warn', 'error'] as const;
  for (const method of methods) {
    const original = console[method].bind(console) as (...args: unknown[]) => void;
    const wrapper = (...args: unknown[]): void => {
      const condensed = args.map((a) => (typeof a === 'string' ? truncateLogIds(a) : a));
      original(
        logPrefix(),
        ...(redactPrinted
          ? condensed.map((a) => (typeof a === 'string' ? redactPrinted(a) : a))
          : condensed)
      );
      if (sink && method !== 'debug') sink(method, condensed);
      if (method === 'warn') notifyWarningObservers(args, wrapper);
    };
    console[method] = wrapper;
  }
}

/** One `console.warn` call, as a warning observer sees it. */
export interface ConsoleWarning {
  /** The arguments exactly as the caller passed them (not condensed). */
  args: readonly unknown[];
  /**
   * The stack of the CALLER of `console.warn`, wrapper frames excluded: V8 drops everything above the
   * wrapper itself, WebKit has no such API so the two frames this module owns are cut by position.
   * Empty when the engine gave none. Built on first read: an observer that never reads it costs no
   * stack.
   */
  readonly callerStack: string;
}

const warningObservers: Array<(warning: ConsoleWarning) => void> = [];
let notifying = false;

/**
 * Registers a reader of every warning the console wrapper prints. It runs on the wrapper
 * {@link installConsoleIdTruncation} installs, AFTER the line reached the sink - so it sees exactly
 * the warnings that reach the in-app log, and it needs neither a second `console.warn` wrapper nor
 * an install order. 1.10.1 shipped two audits that each wrapped `console.warn` themselves after this
 * module did: 106 + 9 warnings reached the log and not one audit line followed them (what those
 * stand-alone wrappers could not see is not established, docs/wiki/frontend/mobile.md).
 * Idempotent per function. An observer that throws is reported and does not stop the next one.
 */
export function observeConsoleWarnings(observer: (warning: ConsoleWarning) => void): void {
  if (!warningObservers.includes(observer)) warningObservers.push(observer);
}

/**
 * Frames of the caller, taken while the wrapper is still on the stack. V8 only needs the wrapper to
 * be somewhere above, so this may run LATER (from a getter, inside an observer); WebKit has no such
 * API and its frames are cut by position, so that path is only valid when called eagerly from
 * {@link notifyWarningObservers}.
 */
function callerStackOf(wrapper: (...args: unknown[]) => void): string {
  const holder: { stack?: string } = {};
  Error.captureStackTrace(holder, wrapper);
  return String(holder.stack ?? '');
}

/** WebKit: this function, notifyWarningObservers and the wrapper come first, then the caller. */
function eagerCallerStackOf(): string {
  return String(new Error().stack ?? '')
    .split('\n')
    .slice(3)
    .join('\n');
}

function notifyWarningObservers(args: unknown[], wrapper: (...args: unknown[]) => void): void {
  if (notifying || warningObservers.length === 0) return;
  // An observer logs through the console; a warning it raised itself must not start a second round.
  notifying = true;
  try {
    // The stack is built only when an observer READS it: every warning of the app passes here, and
    // most observers look at the text first and never need the frames (V8; WebKit builds it up front).
    let stack: string | undefined =
      typeof Error.captureStackTrace === 'function' ? undefined : eagerCallerStackOf();
    const warning: ConsoleWarning = {
      args,
      get callerStack(): string {
        stack ??= callerStackOf(wrapper);
        return stack;
      },
    };
    for (const observer of warningObservers) {
      try {
        observer(warning);
      } catch (e) {
        console.error('[LOG] a console warning observer threw', e);
      }
    }
  } finally {
    notifying = false;
  }
}

/** Forgets the install and the observers, for a test that starts afresh. */
export function forgetConsoleWrapperForTest(): void {
  installed = false;
  warningObservers.length = 0;
  notifying = false;
}

/** Where a printed console line goes next. `debug` never reaches it. */
export type ConsoleSink = (
  level: 'log' | 'info' | 'warn' | 'error',
  args: readonly unknown[]
) => void;
