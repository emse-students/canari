import type { Conversation } from '$lib/types';
import { graphemes } from '$lib/utils/emoji';
import { stripInvisible } from '$lib/utils/users/visibleText';

/**
 * THE NAME A GROUP INVITE LINK CARRIES, IN ITS `#fragment` (sealed names, step 3, part 1).
 *
 * Principle 1 of the charter (docs/principes.md, "Vos messages sont à vous"): the server must not
 * know what a group is called. An invite card has to name the group BEFORE its reader is a member,
 * and a member's device is the only place that knows the name - so the sharer's device writes it
 * into the link's fragment, which no browser, WebView or unfurler ever sends in a request (owner,
 * 2026-11-17, docs/wiki/protocols/sealed-names.md#decisions-taken-by-the-owner-2026-11-17).
 *
 * The fragment is `name=<form-encoded name>`, so a later field (a community's, step 5) can sit
 * beside it without a new format.
 */

/** The fragment key the name is written under. */
export const INVITE_NAME_FRAGMENT_KEY = 'name';

/**
 * The most code points a card shows of a fragment's name. The fragment is UNTRUSTED - any holder of
 * the token can write any name there - so a pasted megabyte never reaches a card; 100 is the bound
 * the other names a member types carry (`NICKNAME_MAX_LENGTH`).
 */
export const INVITE_NAME_MAX_CODE_POINTS = 100;

/**
 * The name a member's device puts in a group invite link: the row's name ONLY when a frame of the
 * group dated it (`nameAt`, steps 1 and 2) - the members' own word. An undated row may hold a
 * placeholder (a raw id, the Welcome's guess) or nothing, and a guess must never be handed out as
 * the group's name; such a link carries no name, and its card says so.
 */
export function inviteLinkName(
  row: Pick<Conversation, 'name' | 'nameAt' | 'conversationType'> | null | undefined
): string | null {
  if (!row || (row.conversationType ?? 'group') !== 'group') return null;
  if (row.nameAt === undefined) return null;
  const name = row.name.trim();
  return name === '' ? null : name;
}

/** `url` with the group's name in its fragment, or `url` unchanged when there is no name to carry. */
export function withInviteNameFragment(url: string, name: string | null): string {
  if (name === null) return url;
  return `${url}#${new URLSearchParams({ [INVITE_NAME_FRAGMENT_KEY]: name }).toString()}`;
}

/**
 * What a link's fragment says about the group's name:
 * - `{ name }`: the name the link carries, invisible characters stripped (`cut`: it was longer than
 *   {@link INVITE_NAME_MAX_CODE_POINTS} and only its start is kept);
 * - `{ absent: 'no-fragment' }`: a link with no name - minted by a build older than this one, or for
 *   a group no frame has named yet;
 * - `{ absent: 'empty' }`: a fragment whose name is blank once stripped and trimmed.
 */
export type InviteNameRead = { name: string; cut?: true } | { absent: 'no-fragment' | 'empty' };

/**
 * Reads the name from a fragment (`location.hash`, with or without its `#`). Never throws. The
 * fragment is untrusted input: the controls, bidi overrides and zero-width characters a name must
 * not hold are stripped by the one rule names use (`stripInvisible`), then the length is capped.
 */
export function readInviteNameFragment(hash: string): InviteNameRead {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const value = new URLSearchParams(raw).get(INVITE_NAME_FRAGMENT_KEY);
  if (value === null) return { absent: 'no-fragment' };
  const text = stripInvisible(value).trim();
  if (text === '') return { absent: 'empty' };
  // THE CAP IS CUT BY GRAPHEME, never inside one: a code-point cut splits a ZWJ emoji or a flag and
  // leaves a dangling joiner. A grapheme that would cross the bound is left out whole.
  let kept = '';
  let count = 0;
  for (const g of graphemes(text)) {
    const size = Array.from(g).length;
    if (count + size > INVITE_NAME_MAX_CODE_POINTS) return { name: kept.trim(), cut: true };
    kept += g;
    count += size;
  }
  return { name: kept };
}

/** The fragment of `href` (an absolute URL or a path), `''` when it has none or does not parse. */
export function fragmentOf(href: string): string {
  try {
    return new URL(href, 'https://invalid.invalid/').hash;
  } catch {
    return '';
  }
}

/**
 * The name an invite card shows: the fragment's, or `null` when the link carries none - the card
 * then names no group. The server's preview names nothing since sealed names slice C, so a link
 * minted before the name moved to the fragment (`1.7.3`) shows "a group" until it is re-shared
 * (docs/wiki/legacy-compatibility.md, "a group invite link with no name in its fragment").
 */
export function inviteCardName(read: InviteNameRead): string | null {
  return 'name' in read ? read.name : null;
}
