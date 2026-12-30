import {
  INVITE_NAME_FRAGMENT_KEY,
  inviteCardName,
  readInviteNameFragment,
} from '$lib/mls/groupInviteName';

/**
 * THE NAME A COMMUNITY INVITE LINK CARRIES, beside its admission proof (sealed-names, slice E2b).
 *
 * Principle 1 of the charter: the server must not have to name a community to whoever holds a link.
 * The sharer's device writes the name into the link's `#fragment`, which no request ever sends
 * (owner, 2026-11-17, docs/wiki/protocols/sealed-names.md#decisions-taken-by-the-owner-2026-11-17).
 *
 * The fragment of a community link is the admission proof alone today: a bare base64url grant. A
 * name cannot be APPENDED to it - every build up to `1.12.1` reads the whole fragment as the grant
 * and would join its holder with no past - so the named form is a query string, which cannot be
 * confused with a grant (base64url has no `=`): `g=<grant>&name=<form-encoded name>`.
 *
 * READ at once (a link of either form is understood), WRITTEN only behind
 * {@link COMMUNITY_INVITE_NAME_WRITER_ENABLED}: flipped 2026-12-29, once the floor passed the build
 * that reads the named form, so no build ignorant of it is handed a link it would join without a past.
 */

/** The fragment key the grant is written under in the named form. */
const INVITE_GRANT_FRAGMENT_KEY = 'g';

/**
 * Whether this build writes the named form. ON since the version floor passed the build that
 * reads it (`1.12.2`; floor `1.12.4`, 2026-12-29; `docs/wiki/legacy-compatibility.md`, "a community
 * invite link's named fragment").
 */
export const COMMUNITY_INVITE_NAME_WRITER_ENABLED = true;

/**
 * The fragment a community link carries (no `#`): the grant alone, or the named form when the writer
 * is on and the sharer's device holds a name. A blank name is no name.
 */
export function communityInviteFragment(
  grant: string,
  name: string | null,
  writerEnabled: boolean = COMMUNITY_INVITE_NAME_WRITER_ENABLED
): string {
  const text = name?.trim() ?? '';
  if (!writerEnabled || text === '') {
    console.debug(
      `[INVITE] the community link carries the admission proof alone (writer ${writerEnabled ? 'on, no name' : 'off'})`
    );
    return grant;
  }
  return new URLSearchParams({
    [INVITE_GRANT_FRAGMENT_KEY]: grant,
    [INVITE_NAME_FRAGMENT_KEY]: text,
  }).toString();
}

/** What a community link's fragment holds: the grant to redeem and the name it may carry. */
export interface CommunityInviteFragment {
  /** The bare grant (`''` for a link that carried none), whichever form the link was in. */
  grant: string;
  /** The name for a card, or `null` for a link that names nothing (the bare form). */
  name: string | null;
}

/**
 * Splits a link's fragment (`location.hash` or what a sign-in kept, with or without `#`) into its
 * grant and its name. Never throws. The name is untrusted (any holder of the token can write one):
 * it goes through the same strip-and-cap as a group's ({@link readInviteNameFragment}).
 */
export function readCommunityInviteFragment(fragment: string): CommunityInviteFragment {
  const raw = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (!raw.includes('=')) return { grant: raw, name: null };
  const grant = new URLSearchParams(raw).get(INVITE_GRANT_FRAGMENT_KEY) ?? '';
  return { grant, name: inviteCardName(readInviteNameFragment(raw)) };
}
