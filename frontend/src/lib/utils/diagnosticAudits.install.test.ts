// @vitest-environment happy-dom
// HONEST SCOPE: this proves the NEW path (audits observe the app log wrapper). It does NOT reproduce the
// 1.10.1 field silence - the old audits pass most of these cases too; only the held-reference case fails them.
/**
 * The two diagnostic audits installed the way `hooks.client.ts` installs them: the console wrapper
 * with the in-app log as its sink first, the audits after, and the line read back from the log's own
 * export. 1.10.1 shipped both audits and a log of 106 + 9 runtime warnings carried not one audit
 * line; each audit was only ever tested with `Log.i` mocked and the console replaced by a spy, so
 * the seam between them and the ring was never exercised.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./scheduling/yieldToMainThread', () => ({ yieldToMainThread: () => Promise.resolve() }));
vi.mock('./appForeground', () => ({
  isAppInForeground: () => true,
  onAppScreenChange: () => () => {},
}));
vi.mock('./appVersion', () => ({ isMobileTauriRuntime: () => false }));
vi.mock('./tabIdentity', () => ({ tabLogTag: () => '' }));

const nativeConsole = { warn: console.warn, info: console.info, log: console.log };
let callbacks: Map<number, unknown>;

/**
 * Mirrors hooks.client.ts lines 36-39, and nothing else. `between` runs after the console wrapper
 * and before the audits: the window in which a caller can keep a reference to the wrapper.
 */
async function installLikeHooksClient(between?: () => void) {
  const appLog = await import('./appLog');
  const { installConsoleIdTruncation } = await import('./logTruncate');
  const { installTauriCallbackAudit } = await import('./tauriCallbackAudit');
  const { installSvelteWarningAudit } = await import('./svelteWarningAudit');
  const { redactConsoleProse } = await import('./appLogRedact');
  installConsoleIdTruncation(appLog.captureConsoleLine, redactConsoleProse);
  between?.();
  installTauriCallbackAudit();
  installSvelteWarningAudit();
  return appLog;
}

beforeEach(() => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  callbacks = new Map();
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { callbacks };
  console.warn = vi.fn();
  console.info = vi.fn();
  console.log = vi.fn();
});

afterEach(() => {
  Object.assign(console, nativeConsole);
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('the audits, installed in the real order, write to the in-app log', () => {
  it('a warning raised through a reference the caller kept before the audits is audited too', async () => {
    // The symptom of 1.10.1: the warning reached the ring, no audit line followed it. Whatever holds
    // the console wrapper's own function (taken after it, before the audits) bypasses any audit that
    // wraps `console.warn` again; an audit that reads the wrapper's own stream does not care.
    let held: (...args: unknown[]) => void = () => {};
    const appLog = await installLikeHooksClient(() => {
      held = console.warn;
    });
    callbacks.set(9, () => {});
    held("[TAURI] Couldn't find callback id 9. This might happen when reloaded.");
    held('https://svelte.dev/e/derived_inert');
    const { text } = await appLog.readAppLog();
    expect(text).toMatch(/ W \[TAURI\] Couldn't find callback id 9/);
    expect(text).toMatch(/ I \[TAURI\] callback 9 was registered \d+ ms ago by /);
    expect(text).toMatch(/ I \[SVELTE\] derived_inert read by /);
    appLog.discardAppLog();
  });

  it('a runtime warning for a known callback id is followed by its owner line', async () => {
    const appLog = await installLikeHooksClient();
    callbacks.set(3248167102, () => {});
    console.warn("[TAURI] Couldn't find callback id 3248167102. This might happen when reloaded.");
    const { text } = await appLog.readAppLog();
    expect(text).toMatch(/ W \[TAURI\] Couldn't find callback id 3248167102/);
    expect(text).toMatch(/ I \[TAURI\] callback 3248167102 was registered \d+ ms ago by /);
    appLog.discardAppLog();
  });

  it('a runtime warning for an unknown callback id still says so', async () => {
    const appLog = await installLikeHooksClient();
    console.warn("[TAURI] Couldn't find callback id 7. This might happen when reloaded.");
    const { text } = await appLog.readAppLog();
    expect(text).toMatch(/ I \[TAURI\] callback 7 was registered before this page began/);
    appLog.discardAppLog();
  });

  it('a derived_inert warning, in its production form, is followed by its reader line', async () => {
    const appLog = await installLikeHooksClient();
    console.warn('https://svelte.dev/e/derived_inert');
    const { text } = await appLog.readAppLog();
    expect(text).toMatch(/ W https:\/\/svelte\.dev\/e\/derived_inert/);
    expect(text).toMatch(/ I \[SVELTE\] derived_inert read by /);
    appLog.discardAppLog();
  });
});
