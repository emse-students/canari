import { Log } from '$lib/utils/Log';

/**
 * THE MEMBER IDS THE MAIL SCREEN HAS MATCHED TO A SENDER, and nothing else: the one list that lets
 * iOS mirror a face for the new-mail banner without mirroring every face the app draws (review of
 * #5078, blocker 4: a chat face is no mail sender, and a file of it kept unsealed on the device
 * would be a copy nobody asked for).
 *
 * Held in memory for the page's life, filled from the lookup's member answers
 * (`mailSenderFaces.svelte.ts`) and emptied with the native map (`mailFacesMirror.ts`): a block
 * changed here, a chosen sign-out, the account's deletion. Android does not read it (its mirror
 * feeds the chat push as well and is its own decision).
 */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const members = new Set<string>();

/** Notes the member ids a lookup just matched to a sender. */
export function noteMailSenderMembers(ids: Iterable<string>): void {
  let added = 0;
  for (const id of ids) {
    if (id && !members.has(id)) {
      members.add(id);
      added++;
    }
  }
  if (added > 0) Log.d('MAIL-FACE', `${added} mail sender member(s) noted for the iOS face mirror`);
}

/** Whether `id` is a member the Mail screen matched to a sender. */
export function isMailSenderMember(id: string): boolean {
  return members.has(id);
}

/** Forgets every noted member (with the native map's erasure). */
export function clearMailSenderMembers(): void {
  Log.d('MAIL-FACE', `${members.size} mail sender member(s) forgotten`);
  members.clear();
}
