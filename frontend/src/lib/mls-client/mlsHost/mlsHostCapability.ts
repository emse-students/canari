import { SHARED_WORKER_MLS_COMPILED } from '$lib/features';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';

/**
 * Who holds the MLS state in this document's browser, chosen ONCE at boot
 * (docs/wiki/frontend/mls-shared-worker.md#the-capability-chosen-once-at-boot):
 * - `single-webview`: Tauri, one webview and the native engine; unchanged by the worker.
 * - `shared-worker`: the browser-wide worker - the engine has `SharedWorker` and Web Locks, and the
 *   build compiles the worker in.
 * - `tab-election`: the leader-tab model (`tabLeader.ts`), for an engine without `SharedWorker`
 *   (Samsung Internet) or a build with the worker compiled out.
 *
 * A capability, never a fallback: an engine that HAS a `SharedWorker` and fails to start one is a
 * defect accused where it fails, not a quiet switch to the tab model.
 */
export type MlsHostCapability = 'single-webview' | 'shared-worker' | 'tab-election';

/** The facts the choice reads, so a test can state an engine instead of faking a global. */
export interface MlsHostEngineFacts {
  tauri: boolean;
  sharedWorker: boolean;
  webLocks: boolean;
  compiled: boolean;
}

/** Why the capability was chosen: the line the boot logs. */
export interface MlsHostChoice {
  capability: MlsHostCapability;
  reason: string;
}

/** The choice from the facts. Pure. */
export function chooseMlsHostCapability(facts: MlsHostEngineFacts): MlsHostChoice {
  if (facts.tauri) return { capability: 'single-webview', reason: 'tauri webview' };
  if (!facts.sharedWorker)
    return { capability: 'tab-election', reason: 'no SharedWorker in this engine' };
  if (!facts.webLocks) return { capability: 'tab-election', reason: 'no Web Locks in this engine' };
  if (!facts.compiled) {
    return {
      capability: 'tab-election',
      reason: 'SHARED_WORKER_MLS_COMPILED is off in this build',
    };
  }
  return { capability: 'shared-worker', reason: 'SharedWorker and Web Locks present, compiled in' };
}

/** The facts of the engine running this document. */
export function readMlsHostEngineFacts(): MlsHostEngineFacts {
  return {
    tauri: isTauriRuntime(),
    sharedWorker: typeof SharedWorker === 'function',
    webLocks:
      typeof navigator !== 'undefined' &&
      navigator.locks != null &&
      typeof navigator.locks.request === 'function',
    compiled: SHARED_WORKER_MLS_COMPILED,
  };
}

let chosen: MlsHostChoice | null = null;

/**
 * This document's capability: chosen on the first call, logged once with the engine, and the same
 * answer for the rest of the document's life (an engine does not change under a page).
 */
export function mlsHostCapability(log: (line: string) => void): MlsHostCapability {
  if (chosen) return chosen.capability;
  const facts = readMlsHostEngineFacts();
  chosen = chooseMlsHostCapability(facts);
  const engine = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  log(
    `[MLS-HOST] capability=${chosen.capability} (${chosen.reason}); facts=${JSON.stringify(facts)} engine="${engine}"`
  );
  return chosen.capability;
}

/** @internal Resets the memoised choice between Vitest cases. */
export function resetMlsHostCapabilityForTests(): void {
  chosen = null;
}
