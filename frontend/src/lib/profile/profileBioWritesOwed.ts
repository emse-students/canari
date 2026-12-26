/**
 * THE PROFILE BIO, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 40).
 *
 * A bio is a SET write on one thing per account: the text wanted. One entry, LATEST WINS, and a repeat
 * lands on the same text, so a replay after a kill, a second tab or a flapping link needs no clock.
 * The server is the one that answers a refusal (too long, an account it no longer holds); that ends
 * the entry and is TOLD with the typed text kept, so a refused bio never costs it. An avatar is a
 * file and is not part of this write.
 *
 * The section showing the bio registers a listener ({@link onBioSaved}) for the profile the server
 * answers, also in a page life that replays after a kill.
 */
import { updateMyProfile, type UserProfile } from '$lib/stores/user';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  listOwedWrites,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of the account's bio; there is one per account, its target is {@link BIO_TARGET}. */
export const OWED_PROFILE_BIO = 'profile-bio';
const BIO_TARGET = 'me';

interface ProfileBioPayload {
  bio: string;
}

const listeners = new Set<(profile: UserProfile) => void>();

/** Listens for the profile the server answered to a bio write. Returns the unsubscribe. */
export function onBioSaved(listener: (profile: UserProfile) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Handler of {@link OWED_PROFILE_BIO}: sends the text wanted; a refusal of a CURRENT entry is told. */
export async function deliverProfileBio(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as ProfileBioPayload;
  console.log(`[BIO-OWED] sending the bio (${p.bio.length} chars)`);
  try {
    const profile = await updateMyProfile({ bio: p.bio });
    if (!isOwedEntryCurrent(userId, entry)) {
      console.debug(`[BIO-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
      return;
    }
    for (const listener of listeners) listener(profile);
  } catch (error) {
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[BIO-OWED] ${entry.key} refused: ${String(error)}`);
      showToast(m.profile_bio_not_applied({ text: p.bio }), 'error');
    }
    throw error;
  }
}

/** The member saves this bio: owes it (latest wins) and says how the tap ended. */
export function tapProfileBio(userId: string, bio: string): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_PROFILE_BIO,
    target: BIO_TARGET,
    payload: { bio } satisfies ProfileBioPayload,
  });
}

/** The bio still owed by `userId`, or `null`: shown as the member left it until the server holds it. */
export function owedBio(userId: string): string | null {
  const e = listOwedWrites(userId).find((w) => w.kind === OWED_PROFILE_BIO);
  return e ? (e.payload as ProfileBioPayload).bio : null;
}
