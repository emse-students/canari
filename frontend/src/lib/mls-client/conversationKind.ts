import { canonicalUserId } from './leafIdentity';
import type { DirectTreeShape } from './leafIdentity';

/**
 * What a conversation IS, as the creator signs it into the MLS group context (extension `0xF1CA`,
 * `mls-core/src/conversation_kind.rs`; design: `docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`).
 * Ids are canonical ({@link canonicalUserId}); a `direct` names its two users.
 */
/** The token the engine's `MlsError::ConversationKindRewrite` carries; the ONE place the TS side names it. */
const KIND_REWRITE_TOKEN = 'CONVERSATION_KIND_REWRITE: ';

/**
 * True when `e` is the engine's refusal of a join or commit whose signed conversation kind differs
 * from the one this device holds. The single classifier shared by every consumer (external join,
 * Welcome), so none of them reads the message on its own.
 */
export function isKindRewriteError(e: unknown): boolean {
  return String(e).includes(KIND_REWRITE_TOKEN);
}

export type ConversationKindSpec = { kind: 'group' } | { kind: 'direct'; users: [string, string] };

/**
 * What a group's signed context says. `absent` is a LEGACY group (no marker): it never means "group",
 * because a pre-marker DM has none either. `unreadable` is a marker this build cannot decode:
 * nothing is claimed from it.
 */
export type ConversationKindReading =
  | { state: 'absent' }
  | { state: 'unreadable' }
  | { state: 'group' }
  | { state: 'direct'; users: [string, string] };

/** The flat form the WASM and Tauri boundaries carry (`["group"]`, `["direct", a, b]`). */
export function kindToParts(spec: ConversationKindSpec): string[] {
  return spec.kind === 'group'
    ? ['group']
    : ['direct', canonicalUserId(spec.users[0]), canonicalUserId(spec.users[1])];
}

/**
 * The marker of a one-to-one between `a` and `b`. Sorted here by UTF-16 code units, which
 * differs from Rust's byte (UTF-8) order above U+FFFF. That is harmless: the order here is cosmetic,
 * because Rust (`DirectUsers::new`) re-sorts by bytes and its encoding is the only wire value.
 */
export function directKind(a: string, b: string): ConversationKindSpec {
  const pair = [canonicalUserId(a), canonicalUserId(b)].sort((x, y) =>
    x < y ? -1 : x > y ? 1 : 0
  );
  return { kind: 'direct', users: [pair[0], pair[1]] };
}

/** Reads the boundary form of {@link ConversationKindReading}: `[]` absent, otherwise the tag first. */
export function readingFromParts(parts: readonly string[]): ConversationKindReading {
  if (parts.length === 0) return { state: 'absent' };
  if (parts.length === 1 && parts[0] === 'group') return { state: 'group' };
  if (parts.length === 3 && parts[0] === 'direct')
    return { state: 'direct', users: [parts[1], parts[2]] };
  // Not a shape Rust writes (`["unreadable"]` included): nothing is claimed from it.
  return { state: 'unreadable' };
}

/** What the tree verdict becomes once the signed marker is read next to it. */
export type MarkedTreeVerdict =
  | { state: 'confirmed'; peer: string }
  | { state: 'third-party' }
  | { state: 'incomplete'; lone?: string }
  | { state: 'unreadable' };

/**
 * THE ONE COMBINATION of the tree and the signed marker, a pure function so the two cannot be
 * weighed differently by two callers.
 *
 * - `absent` / `unreadable` marker: the tree's shape alone (a legacy two-person group stays
 *   indistinguishable from a DM; nothing signed says otherwise).
 * - `group` marker: a group whatever the tree holds (`third-party`).
 * - `direct` marker: a DM only when this account is one of its two users and the tree agrees on the
 *   peer. A tree naming anyone else, or a marker that does not name this account, is a group.
 *   A tree merely MISSING a side stays `incomplete`, as for an unmarked DM.
 */
export function applyConversationKind(
  shape: DirectTreeShape,
  marker: ConversationKindReading,
  userId: string
): MarkedTreeVerdict {
  const treeOnly = (): MarkedTreeVerdict =>
    shape.kind === 'confirmed'
      ? { state: 'confirmed', peer: shape.peer }
      : shape.kind === 'third-party'
        ? { state: 'third-party' }
        : shape.lone === undefined
          ? { state: 'incomplete' }
          : { state: 'incomplete', lone: shape.lone };
  if (marker.state === 'absent' || marker.state === 'unreadable') return treeOnly();
  if (marker.state === 'group') return { state: 'third-party' };
  const me = canonicalUserId(userId);
  const [a, b] = marker.users;
  if (me === '' || (a !== me && b !== me)) return { state: 'third-party' };
  const markedPeer = a === me ? b : a;
  if (shape.kind === 'third-party') return { state: 'third-party' };
  if (shape.kind === 'confirmed') {
    return shape.peer === markedPeer
      ? { state: 'confirmed', peer: markedPeer }
      : { state: 'third-party' };
  }
  if (shape.lone !== undefined && shape.lone !== markedPeer) return { state: 'third-party' };
  return shape.lone === undefined
    ? { state: 'incomplete' }
    : { state: 'incomplete', lone: shape.lone };
}

/**
 * Thrown by `addMember`, `replaceMember` and `addMembersBulk` when a MARKED conversation is asked to
 * admit a device whose KeyPackage does not list the marker's extension type (a package minted before
 * phase 1, or by a build without it; docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md).
 * openmls would refuse that Add with an untyped error, so it is refused BEFORE anything is staged and
 * typed here: a caller reads the cause from the class, never from a message, and no unmarked group
 * is ever created in its place. The device is not at fault and nothing retires it: it joins once it
 * publishes a current package.
 */
export class KeyPackageLacksConversationKindError extends Error {
  constructor(
    readonly userId: string,
    readonly deviceId: string
  ) {
    super(
      `KeyPackage for ${userId}:${deviceId} does not list the conversation-kind type and the group is marked`
    );
    this.name = 'KeyPackageLacksConversationKindError';
  }
}
