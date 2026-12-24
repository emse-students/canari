import { isRawId } from './rawId';
import { createNativeMirror } from './nativeMirror';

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
  return id
    .trim()
    .replace(/^channel_/, '')
    .toLowerCase();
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

const mirrorOf = createNativeMirror<{ salons: Record<string, MirroredSalon> }>({
  tag: 'ChannelNameMirror',
  prefix: 'CHANNEL_NAME_MIRROR',
  storeCommand: 'store_channel_names',
  forgetCommand: 'forget_channel_names',
  noun: 'salon name',
  signatureOf: ({ salons }) =>
    JSON.stringify(
      Object.keys(salons)
        .sort()
        .map((id) => [id, salons[id].w, salons[id].n])
    ),
});

/**
 * Owes a write of `salons` (from {@link heldSalonNames}) under `account`, THE ACCOUNT THE LIST
 * BELONGS TO - never the one signed in when the write runs. Skipped when that exact set is the one
 * already written. Resolves once the write it scheduled is done or kept.
 */
export const mirrorChannelNames = (
  account: string,
  salons: Record<string, MirroredSalon>
): Promise<void> => mirrorOf.mirror(account, { salons });

/** Writes the owed set, if any; resolves once it is written or kept, a write in flight included. */
export const flushChannelNameMirror = mirrorOf.flush;

/**
 * Removes `userId`'s native copy and drops what was owed for it - a mirror outliving its account is
 * a defect. Only the copy that names `userId` is removed (Rust checks the owner).
 */
export const forgetChannelNameMirror = mirrorOf.forget;

/**
 * Opens `account`'s mirror for a new session: a copy its earlier sign-out retired is written again.
 * Called once per signed-in session, before its first {@link mirrorChannelNames}.
 */
export const openChannelNameMirror = mirrorOf.open;
