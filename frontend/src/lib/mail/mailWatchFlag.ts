import { invoke } from '@tauri-apps/api/core';
import { isIosTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';

/**
 * THE iOS BACKGROUND-REFRESH FLAG (docs/wiki/mail-client-transport.md#as-built---lot-4): ONE file the
 * native side reads (`mail_watch_flag`, `mail_watch.rs`) to know whether to keep asking the system for
 * background checks. Written from two places - the watcher's controller (`mailWatch.svelte.ts`) when
 * a READ fact changes it, and the Canari sign-out (`mailSignOut.ts`), which clears it before anything
 * else - so this module keeps the ONE memory of what was last written, and both skip a write that
 * would change nothing. Kept apart from the controller so the sign-out does not import the watcher's
 * graph. Nothing is written off iOS.
 */

/** What the flag was last written as in this document; `null` before the first write. */
let written: boolean | null = null;

/**
 * Writes the flag `on` (iOS only), unless it was last written so. Logged; a failure is said, never
 * thrown, and forgets the memory so the next fact writes again.
 */
export async function writeMailRefreshFlag(on: boolean, reason: string): Promise<void> {
  if (!isIosTauriRuntime() || written === on) return;
  written = on;
  try {
    await invoke('mail_watch_flag', { on });
    Log.i(
      'MAIL-WATCH',
      `background refresh ${on ? 'asked for' : 'no longer asked for'} (${reason})`
    );
  } catch (err) {
    if (written === on) written = null;
    Log.w('MAIL-WATCH', `ERROR: the background refresh flag was not written (${String(err)})`);
  }
}
