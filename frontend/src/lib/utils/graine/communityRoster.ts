/**
 * What this device holds of who is in a community and who moderates it (sealed nicknames, N4
 * preparation): the authority check of a nickname record reads it, and the per-write signal path
 * reads ONLY it, so a nickname write costs every peer no roster fetch.
 *
 * No imports on purpose (the sign-out resets it, like the opened nicknames). Filled by the list-level
 * read of a community's nicknames ({@link holdCommunityRoster}), from the community detail answer; an
 * absent roster means UNKNOWN, never "nobody moderates" - the check then fails closed.
 */

/** A community's members and the subset holding a moderation grant, lower-case user ids. */
export interface CommunityRoster {
  moderators: ReadonlySet<string>;
  members: ReadonlySet<string>;
}

const held = new Map<string, CommunityRoster>();

/** Remembers a community's roster, replacing what was held. */
export function holdCommunityRoster(workspaceId: string, roster: CommunityRoster): void {
  held.set(workspaceId.toLowerCase(), roster);
}

/** The roster last read for a community, or undefined when none was (unknown). */
export function heldCommunityRoster(workspaceId: string): CommunityRoster | undefined {
  return held.get(workspaceId.toLowerCase());
}

/** Forgets a community's roster (it left this device). */
export function forgetCommunityRoster(workspaceId: string): void {
  held.delete(workspaceId.toLowerCase());
}

/** Forgets every roster (tests, sign-out). */
export function resetCommunityRoster(): void {
  held.clear();
}
