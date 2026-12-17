import { invoke } from '@tauri-apps/api/core';
import { isStateChannelId } from './stateScope';
import type { StoredGraineSession } from '$lib/db/types';
import { isTauriRuntime } from '$lib/utils/openExternal';

/**
 * Graine native mirror - lets the background push service derive a message key with the app killed.
 *
 * The durable store is the source of truth; this additionally writes each seed to an app-private
 * file (`graine_seeds.json`, a map `channelId -> { sessionId -> { seed, createdAt, firstIndex, ...v2 } }`) so the
 * native handlers can decrypt an inline push ciphertext before any WebView runs. The Rust side
 * keeps only the newest sessions per channel, which is the whole difference from the epoch mirror
 * it replaces: epoch keys were few, seeds accumulate for ever.
 *
 * Security posture: app-private, SEALED AT REST under the install's native cache key, and excluded
 * from backups (`native_cache.rs` in src-tauri, the only copy of that design); only Rust opens the
 * file. The seed never leaves the device; what travels in the push is a ciphertext the device opens
 * locally, so Google/FCM and Apple see nothing.
 */

/**
 * Mirrors one session's seed natively, labelled with the account it was stored for. Tauri only; a
 * no-op on web.
 *
 * THE LABEL is what lets the wipe of ONE account (`forget_account_graine_seeds`, called by
 * `accountLocalWipe.ts`) remove exactly that account's seeds from a file every account of the install
 * shares: an entry keeps the label of every account that wrote it, and goes only with the last.
 *
 * **Best-effort, and that is a real answer rather than a swallowed one:** a seed too old to be
 * mirrored, or a mirror that failed to write, costs a richer notification and nothing else - the
 * banner degrades to "new message in #salon", which is the existing behaviour for an oversized
 * ciphertext. It never costs a message: the WebView reads the durable store, not this file.
 */
export async function mirrorGraineSeed(
  session: StoredGraineSession,
  accountId: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  // A sealed state record's seed is never mirrored: no push is composed from a record.
  if (isStateChannelId(session.channelId)) {
    console.debug(`[GRAINE_MIRROR] not mirroring state session ${session.sessionId.slice(0, 8)}`);
    return;
  }
  try {
    await invoke('store_graine_seed', {
      seed: {
        channelId: session.channelId,
        sessionId: session.sessionId,
        seedB64: session.seedB64,
        createdAt: session.createdAt,
        // The floor, which a push must honour like the app does, and on a v2 session what the native
        // reader verifies a push against: the minter its rows must name and the key that signs them.
        firstIndex: session.firstIndex,
        minterUserId: session.v2 ? session.senderId : null,
        signingPublicKeyB64: session.v2?.signingPublicKeyB64 ?? null,
        accountId,
      },
    });
  } catch (e) {
    console.warn(`[GRAINE_MIRROR] store failed: ${String(e)}`);
  }
}

/**
 * Drops THIS ACCOUNT's mirrored seeds of one channel - an entry another account of the install also
 * wrote keeps that writer, who still reads the salon (`forget_graine_channel`). Tauri only; a no-op
 * on web.
 *
 * Called when a community leaves the device, alongside the durable purge. Best-effort like the
 * write: a mirror that refuses to shrink costs stale seeds in a sealed app-private file, which is
 * worth a warning and not worth failing a purge over - and the durable rows, the ones that decide
 * what the app can READ, are gone regardless.
 */
export async function forgetGraineChannelMirror(
  channelId: string,
  accountId: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('forget_graine_channel', { channelId, userId: accountId });
  } catch (e) {
    console.warn(
      `[GRAINE_MIRROR] forget failed for channel ${channelId.slice(0, 8)}: ${String(e)}`
    );
  }
}

/**
 * Drops THIS ACCOUNT's label from the named seeds, wherever they sit, and each seed it was the last
 * writer of (`forget_graine_sessions`). Tauri only; a no-op on web.
 *
 * Called by the retention sweep, which works one SESSION at a time in channels the device still
 * belongs to - {@link forgetGraineChannelMirror} is the wrong scope there, and the mirror's own
 * per-channel bound is not a substitute: it only trims a channel something is still being written
 * to, so a quiet salon keeps seeds for messages the server deleted a year ago.
 *
 * Best-effort like the rest of this module: a mirror that refuses to shrink costs stale seeds
 * in an app-private file, and the durable rows - the ones deciding what the app can READ - are gone
 * regardless. The warning is what makes that visible rather than silent.
 *
 * @param sessionIds Sessions whose seeds must leave the native file.
 */
export async function forgetGraineMirroredSessions(
  sessionIds: readonly string[],
  accountId: string
): Promise<void> {
  if (!isTauriRuntime() || sessionIds.length === 0) return;
  try {
    await invoke('forget_graine_sessions', { sessionIds, userId: accountId });
  } catch (e) {
    console.warn(
      `[GRAINE_MIRROR] forget failed for ${sessionIds.length} expired session(s): ${String(e)}`
    );
  }
}
