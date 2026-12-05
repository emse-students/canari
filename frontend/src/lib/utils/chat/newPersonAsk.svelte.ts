import { SvelteSet } from 'svelte/reactivity';

/**
 * THE GROUPS THIS DEVICE ASKED TO ENTER AS A NEW PERSON (slice 3 of the admission fix-forward,
 * docs/wiki/protocols/admission-fix-forward.md): its served tree held no leaf of the account, so it
 * built no commit and asked a member, whose Add is its only door.
 *
 * A TYPED STATE, read by the conversation's notice: the ordinary waiting line says the add "happens
 * by itself", which is false for a person only a member can let in. Written only by `requestReAdd`
 * on the answer to that ask, and taken down when the group becomes joinable (`cancelReAdd`) or the
 * session starts again. Reactive.
 */
const asked = new SvelteSet<string>();

/** Notes that `groupId` was asked for as a new person (`true`), or no longer is (`false`). */
export function noteAskedAsANewPerson(groupId: string, isAsked: boolean): void {
  if (isAsked) asked.add(groupId);
  else asked.delete(groupId);
}

/** Whether `groupId` waits for a member's Add of this person. Reactive. */
export function isAskedAsANewPerson(groupId: string): boolean {
  return asked.has(groupId);
}

/** Forgets every ask (a new session, tests). */
export function resetAskedAsANewPerson(): void {
  asked.clear();
}
