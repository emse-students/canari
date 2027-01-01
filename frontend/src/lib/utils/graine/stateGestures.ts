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

import { isGraineReady, requireGraineRuntime } from './runtime';
import { setNicknameIntentEndedListener, writeStateRecord } from './stateWriter';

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
  const member = memberId.toLowerCase();
  const wanted: WantedNickname = {
    workspaceId,
    memberId: member,
    nickname,
    plainRev,
    userId: isGraineReady() ? requireGraineRuntime('seal a nickname').userId : undefined,
  };
  // THE LATEST ANSWER WINS: a newer edit replaces a wanted one that has not been sealed yet.
  wantedNicknames.set(wantedKey(workspaceId, member), wanted);
  void sealWantedNickname(wanted);
}

/** What the latest plaintext answer said a member's nickname is, still to be sealed. */
interface WantedNickname {
  workspaceId: string;
  memberId: string;
  nickname: string | null;
  plainRev: number;
  /** The account that made the edit; a write for another account is refused by the writer. */
  userId?: string;
}

const wantedNicknames = new Map<string, WantedNickname>();
const wantedKey = (workspaceId: string, memberId: string) =>
  `${workspaceId.toLowerCase()}|${memberId.toLowerCase()}`;

/**
 * Seals a wanted nickname. A `retry-later` (an earlier write of the SAME member is still unended, or
 * the transport failed) keeps it wanted: the names have a heal, the nicknames have none, so the
 * re-seal is done from the latest plaintext answer the moment the earlier write ENDS
 * ({@link resealNicknameAfterEnd}), never by a timer and never in a loop. Any other outcome ends it.
 */
async function sealWantedNickname(wanted: WantedNickname): Promise<void> {
  const key = wantedKey(wanted.workspaceId, wanted.memberId);
  console.debug(`[STATE] sealing the wanted nickname of member ${wanted.memberId.slice(0, 8)}`);
  const outcome = await writeStateRecord({
    workspaceId: wanted.workspaceId,
    scope: { kind: 'nickname', workspaceId: wanted.workspaceId, memberId: wanted.memberId },
    content: { kind: 'nickname', nickname: wanted.nickname },
    basedOnPlainRev: wanted.plainRev,
    ...(wanted.userId ? { expectedUserId: wanted.userId } : {}),
  });
  if (wantedNicknames.get(key) !== wanted) return; // a newer edit owns the member now
  if (outcome === 'retry-later') {
    console.info(
      `[STATE] the nickname of member ${wanted.memberId.slice(0, 8)} is kept to be sealed when the earlier write ends`
    );
    return;
  }
  wantedNicknames.delete(key);
}

/**
 * The resume ENDED a nickname write of this member: the wanted nickname, if one waits, is sealed now,
 * from the latest plaintext answer. Exported for the tests; wired below.
 */
export function resealNicknameAfterEnd(
  userId: string,
  workspaceId: string,
  memberId: string
): Promise<void> {
  const key = wantedKey(workspaceId, memberId);
  const wanted = wantedNicknames.get(key);
  if (!wanted) return Promise.resolve();
  if (wanted.userId && wanted.userId !== userId) {
    console.warn('[STATE] a wanted nickname of another account is dropped, not sealed');
    wantedNicknames.delete(key);
    return Promise.resolve();
  }
  console.info(
    `[STATE] the earlier write ended: sealing the wanted nickname of ${memberId.slice(0, 8)}`
  );
  return sealWantedNickname(wanted);
}

setNicknameIntentEndedListener((userId, workspaceId, memberId) => {
  void resealNicknameAfterEnd(userId, workspaceId, memberId);
});

/** Forgets every wanted nickname (tests, sign-out). */
export function resetWantedNicknames(): void {
  wantedNicknames.clear();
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
