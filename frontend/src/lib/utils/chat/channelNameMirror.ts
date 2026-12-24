import { invoke } from '@tauri-apps/api/core';
import { onAppScreenChange } from '$lib/utils/appForeground';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import { isRawId } from './rawId';

/**
 * The community and salon names this device shows, mirrored for the native salon push title
 * (sealed community state, slice E2c, 2026-12-24; protocol page `sealed-names-slice-e2-cd.md`).
 *
 * Until E3 the server composes a salon push title from the plaintext names it still holds. At E3 it
 * stops holding them, so the DEVICE composes `<community> - #<salon>`. The FCM service, the iOS
 * extension and `canari_push.mm` cannot ask this WebView, so it restates the names its lists draw
 * into `channel_names.json` (`store_channel_names`, Rust `commands/channel_names.rs`, sealed at
 * rest) and the one Rust title rule reads them. What is mirrored is exactly what the rail and the
 * salon rows show (the opened sealed record when there is one, E2a), so a banner and a row never
 * disagree.
 *
 * Same discipline as `groupNameMirror.ts`: each write RESTATES THE WHOLE SET (a salon left or
 * renamed leaves the copy too), is skipped when it is the set already written for this account, one
 * write is in flight at a time, a failed write keeps the set owed for the next one, hiding the app
 * flushes as an extra chance, no timer. The sign-out removes the copy ({@link forgetChannelNameMirror}).
 */

/** What the native copy holds for one salon (Rust `SalonNames`): its community's name and its own. */
export interface MirroredSalon {
  w: string;
  n: string;
}

/** The salon ids the native copy is keyed by: the id the push carries, without the `channel_` prefix. */
export function salonCopyKey(id: string): string {
  return id.trim().replace(/^channel_/, '');
}

/** A name worth stating: not empty and not a placeholder id (never mirrored as a name). */
function usable(name: string | undefined): string {
  const trimmed = (name ?? '').trim();
  return trimmed === '' || isRawId(trimmed) ? '' : trimmed;
}

/**
 * The names of every salon the community rail lists, by salon id. A salon with no usable name of its
 * own is absent (the title would be a bare `#`); a community with no usable name leaves `w` empty,
 * so its salons are titled `#<salon>` as the server does for a community it holds no name for.
 */
export function heldSalonNames(
  workspaces: ReadonlyArray<{ name: string; channels: ReadonlyArray<{ id: string; name: string }> }>
): Record<string, MirroredSalon> {
  const salons: Record<string, MirroredSalon> = {};
  for (const ws of workspaces) {
    const w = usable(ws.name);
    for (const ch of ws.channels) {
      const n = usable(ch.name);
      const id = salonCopyKey(ch.id);
      if (n === '' || id === '') continue;
      salons[id] = { w, n };
    }
  }
  return salons;
}

/** The set waiting to be written, with the account it belongs to. */
let owed: { owner: string; salons: Record<string, MirroredSalon>; signature: string } | null = null;
/** The signature last written, by account. */
let written: { owner: string; signature: string } | null = null;
/** The write in flight, if any - there is never more than one. */
let inFlight: Promise<void> | null = null;
/**
 * The accounts whose copy the sign-out removed: nothing more is written for them until a session of
 * theirs opens again ({@link openChannelNameMirror}) - the sign-out runs while the session still
 * reads as signed in, so a row change in that window would otherwise write the copy back.
 */
const retired = new Set<string>();
/** Whether the last write found no cache key - said on the transition only, as Rust's `KeyPresence`. */
let keyMissing = false;

/** What `store_channel_names` answers (Rust `ChannelNamesStored`). */
type ChannelNamesStored =
  | { outcome: 'stored'; held: number }
  | { outcome: 'noKey' }
  | { outcome: 'noReader' };

/** `account` in the form the copy names its owner, or null when there is no native reader. */
function ownerOf(account: string | null | undefined): string | null {
  const id = account?.trim().toLowerCase();
  return id && isMobileTauriRuntime() ? id : null;
}

/** A stable text of a set, to tell an unchanged set from a changed one. */
function signatureOf(salons: Record<string, MirroredSalon>): string {
  return JSON.stringify(
    Object.keys(salons)
      .sort()
      .map((id) => [id, salons[id].w, salons[id].n])
  );
}

/**
 * Owes a write of `salons` (from {@link heldSalonNames}) under `account`, THE ACCOUNT THE LIST
 * BELONGS TO - never the one signed in when the write runs. Skipped when that exact set is the one
 * already written. Resolves once the write it scheduled is done or kept.
 */
export async function mirrorChannelNames(
  account: string,
  salons: Record<string, MirroredSalon>
): Promise<void> {
  const who = ownerOf(account);
  if (!who) return;
  if (retired.has(who)) {
    Log.d('ChannelNameMirror', 'the account signed out - its copy is not written again');
    return;
  }
  const signature = signatureOf(salons);
  if (written?.owner === who && written.signature === signature) {
    owed = null;
    return;
  }
  owed = { owner: who, salons, signature };
  await flushChannelNameMirror();
}

/** Hands the owed set to Rust in ONE call; on failure it stays owed for the next write. */
async function writeOwed(): Promise<void> {
  const batch = owed;
  if (!batch) return;
  owed = null;
  try {
    const answer = await invoke<ChannelNamesStored>('store_channel_names', {
      userId: batch.owner,
      salons: batch.salons,
    });
    if (answer.outcome === 'noKey') {
      // KEPT OWED, said on the transition only: a line per change is one its reader learns to skip.
      owed ??= batch;
      if (!keyMissing) {
        keyMissing = true;
        console.warn(
          '[CHANNEL_NAME_MIRROR] no native cache key - nothing written, the set stays owed until the key is readable'
        );
      }
      return;
    }
    if (keyMissing) {
      keyMissing = false;
      Log.i('ChannelNameMirror', 'the native cache key is readable again - the set is written');
    }
    written = { owner: batch.owner, signature: batch.signature };
    Log.d(
      'ChannelNameMirror',
      answer.outcome === 'stored'
        ? `mirrored ${answer.held} salon name(s)`
        : 'no native reader here - nothing mirrored'
    );
  } catch (e) {
    // A newer set, noted while this one failed, wins.
    owed ??= batch;
    console.warn(
      `[CHANNEL_NAME_MIRROR] store failed, the set stays owed for the next write: ${String(e).slice(0, 160)}`
    );
  }
}

/**
 * Writes the owed set, if any. Resolves once it is written (or kept after a failure), including a
 * write already in flight when it was called.
 */
export async function flushChannelNameMirror(): Promise<void> {
  while (inFlight) await inFlight;
  if (!owed) return;
  inFlight = writeOwed().finally(() => {
    inFlight = null;
  });
  await inFlight;
}

/**
 * Removes `userId`'s native copy and drops what was owed for it - a mirror outliving its account is
 * a defect. Only the copy that names `userId` is removed (Rust checks the owner).
 */
export async function forgetChannelNameMirror(userId: string): Promise<void> {
  const who = userId.trim().toLowerCase();
  if (!who || !isMobileTauriRuntime()) return;
  // RETIRED FIRST, synchronously: no write for this account is noted from here on.
  retired.add(who);
  if (owed?.owner === who) owed = null;
  if (written?.owner === who) written = null;
  // A WRITE ALREADY IN FLIGHT LANDS BEFORE THE REMOVAL, never after it.
  while (inFlight) await inFlight;
  try {
    const removed = await invoke<boolean>('forget_channel_names', { userId: who });
    Log.d('ChannelNameMirror', `sign-out: native copy ${removed ? 'removed' : 'absent'}`);
  } catch (e) {
    console.error(
      `[CHANNEL_NAME_MIRROR] the native copy of ${who.slice(0, 8)} was NOT removed: ${String(e)}`
    );
  }
}

/**
 * Opens `account`'s mirror for a new session: a copy its earlier sign-out retired is written again.
 * Called once per signed-in session, before its first {@link mirrorChannelNames}.
 */
export function openChannelNameMirror(account: string): void {
  const who = ownerOf(account);
  if (who) retired.delete(who);
}

// Hiding the app is the last chance before a killed app's pushes read the copy.
onAppScreenChange((onScreen) => {
  if (!onScreen) void flushChannelNameMirror();
});
