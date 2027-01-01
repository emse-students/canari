/**
 * The gestures that change a community's state on purpose, as one-line calls for their screens
 * (sealed-names, slice E1b): each seals the new state as an `authored` record AFTER the plaintext
 * write succeeded, beside it (E1 is additive: the plaintext stays the readers' authority).
 *
 * A rename and a role label seal EXACTLY what the server's answer to that plaintext write says (the
 * content it produced and the revision it produced, read atomically with the write): sealing the
 * client's own copy against a revision read later would let two concurrent admins fork the record
 * from the plaintext with equal revisions, which nothing detects. A creation seals at revision 0.
 *
 * Fire and forget by design: `writeStateRecord` never rejects and logs every branch, so a gesture
 * that already succeeded is never failed, or delayed, by its sealed twin. Off by default: the write
 * happens only when the server's switch says so.
 */

import { writeStateRecord } from './stateWriter';

/**
 * A community was created (`plainRev` 0: nothing was written before it) or renamed (the name, slug
 * and revision the rename answered with: the slug stays, the revision moved).
 */
export function sealCommunityState(
  workspaceId: string,
  name: string,
  slug: string,
  plainRev = 0
): void {
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'community', workspaceId },
    content: { kind: 'community', name, slug },
    basedOnPlainRev: plainRev,
  });
}

/**
 * A salon was created (`plainRev` 0) or renamed (the revision and name the rename answered with).
 * `channelId` is the salon's database id.
 */
export function sealSalonState(
  workspaceId: string,
  channelId: string,
  name: string,
  plainRev: number
): void {
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'salon', channelId },
    content: { kind: 'salon', name },
    basedOnPlainRev: plainRev,
  });
}

/**
 * A community nickname was written (set, or cleared with `null`): the nickname and the revision the
 * plaintext write ANSWERED with (`rev`), and the membership row's id the answer names. Sealed exactly
 * as that answer says, the way a rename is. An answer without them (a server that predates them) is
 * logged and not sealed: a revision read as 0 would let a stale record outrank the plaintext.
 */
export function sealNicknameState(
  workspaceId: string,
  memberId: string | undefined,
  nickname: string | null,
  plainRev: number | undefined
): void {
  if (!memberId || typeof plainRev !== 'number') {
    console.info(
      '[STATE] a nickname answer without its member or revision: no sealed record is written'
    );
    return;
  }
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'nickname', workspaceId, memberId: memberId.toLowerCase() },
    content: { kind: 'nickname', nickname },
    basedOnPlainRev: plainRev,
  });
}

/** A role label changed: the labels and the revision the label write answered with. */
export function sealRoleLabelsState(
  workspaceId: string,
  labels: Record<string, string>,
  plainRevRoles: number
): void {
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'roles', workspaceId },
    content: { kind: 'roles', labels },
    basedOnPlainRev: plainRevRoles,
  });
}
