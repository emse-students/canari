import { currentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';

/**
 * THE MEMBER IDS THE MAIL SCREEN HAS MATCHED TO A SENDER, and the gate that decides whether a face
 * of one may be kept on the device at all (D13, review of #5078).
 *
 * - THE SET lets iOS mirror a face for the new-mail banner without mirroring every face the app
 *   draws (a chat face is no mail sender). Memory only, for the page's life: filled from the
 *   lookup's member answers (`mailSenderFaces.svelte.ts`), emptied by a forget there (a block
 *   changed here, the reader left), and a member the lookup later answers "no member" for leaves it.
 * - THE GATE ({@link mirrorFacesWanted}): a face of a mail sender is kept on the device ONLY while
 *   the reader's new-mail notification switch is ON, on both platforms. With it off nothing will ever
 *   read these files, and the file names / map entries would be a list of who wrote to a mailbox the
 *   reader opened, for nobody. The switch-off erase therefore cannot be undone by the next Mail
 *   visit: every write asks the gate at the moment it happens.
 * - THE GENERATION: bumped by every erase of the mirrored faces; a store captured under an older
 *   one is dropped by the page and refused by Rust, so a write that began before a sign-out, a
 *   block or the switch off never lands after it.
 */
/**
 * The switch's reader, REGISTERED by `mailSenderFaces.svelte.ts` rather than imported here: this module is
 * reached from `avatarMirror.ts`, which the chat worker's module graph reaches
 * (`workerMlsService.test.ts` pins that graph), and the switch is a rune module a worker must not
 * load. Until it is registered (no Mail screen ran) the gate is shut: nothing is kept.
 */
let switchReader: (userId: string) => boolean = () => false;

/** Registers how the new-mail notification switch of an account is read (`mailSenderFaces.svelte.ts`). */
export function registerMirrorGate(reader: (userId: string) => boolean): void {
  switchReader = reader;
}

// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const members = new Set<string>();
let generation = 0;

/** The current erase generation: capture it BEFORE any await a store goes through. */
export function mailMirrorGeneration(): number {
  return generation;
}

/**
 * Raises the counter to Rust's minimum (`mail_mirror_generation`): the page's counter restarts at 0
 * on every reload (an MLS recovery, a WebContent kill) while Rust's lives as long as the process,
 * so a store sent under 0 would be refused for ever. Never lowers it.
 */
export function seedMailMirrorGeneration(fromRust: number): void {
  if (fromRust > generation) {
    Log.d('MAIL-FACE', `the erase generation is seeded from the native side (${fromRust})`);
    generation = fromRust;
  }
}

/** Starts a new generation (an erase of the mirrored faces) and returns it. */
export function bumpMailMirrorGeneration(): number {
  generation += 1;
  return generation;
}

/**
 * Whether this reader's mail faces may be kept on the device now: signed in, new-mail
 * notifications switched ON. Read at the moment of each write, never cached.
 */
export function mirrorFacesWanted(userId: string | null = currentUserId()): boolean {
  return !!userId && switchReader(userId);
}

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

/** Forgets one member (the lookup answers "no member" for them now). */
export function forgetMailSenderMember(id: string): void {
  if (members.delete(id)) Log.d('MAIL-FACE', 'a mail sender member forgotten');
}

/** Whether `id` is a member the Mail screen matched to a sender AND the gate is open. */
export function isMailSenderMember(id: string): boolean {
  return members.has(id) && mirrorFacesWanted();
}

/** Forgets every noted member (a block changed, the reader left). */
export function clearMailSenderMembers(): void {
  Log.d('MAIL-FACE', `${members.size} mail sender member(s) forgotten`);
  members.clear();
}
