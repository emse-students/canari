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
import {
  setNicknameIntentEndedListener,
  writeStateRecord,
  type StateWriteOutcome,
} from './stateWriter';
import {
  deleteWanted,
  getWanted,
  setWanted,
  wantedKey,
  type WantedNickname,
} from './wantedNicknames';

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
    inFlight: false,
    endedDuringFlight: false,
  };
  // THE LATEST ANSWER WINS: a newer edit replaces a wanted one that has not been sealed yet.
  setWanted(wantedKey(workspaceId, member), wanted);
  void sealWantedNickname(wanted);
}

/**
 * Seals a wanted nickname and ends it or keeps it by what the WRITER says, never by a guess:
 *  - `earlier-unended`: an earlier write of this member is still journaled and this one was not even
 *    started. It stays wanted and is sealed when that write ends ({@link resealNicknameAfterEnd}).
 *  - `retry-later`: THIS write's own intent is kept, and the resume owns it, so sealing again would
 *    double it: nothing is kept (a journal that could not save leaves no intent, the remaining gap
 *    named in the wiki).
 *  - anything else: done.
 * One write per entry at a time: `inFlight` is checked before and cleared after, and an end heard
 * meanwhile is remembered (`endedDuringFlight`) and acts ONCE when the write returns
 * `earlier-unended`, so the end that arrives between the writer's check and its answer is not lost.
 * Never a timer, never an unbounded loop: each further attempt needs one more observed end.
 */
async function sealWantedNickname(wanted: WantedNickname): Promise<void> {
  const key = wantedKey(wanted.workspaceId, wanted.memberId);
  if (wanted.inFlight) {
    wanted.endedDuringFlight = true;
    console.debug(
      `[STATE] the wanted nickname of member ${wanted.memberId.slice(0, 8)} is being written, the end is noted`
    );
    return;
  }
  wanted.inFlight = true;
  wanted.endedDuringFlight = false;
  console.debug(`[STATE] sealing the wanted nickname of member ${wanted.memberId.slice(0, 8)}`);
  let outcome: StateWriteOutcome;
  try {
    outcome = await writeStateRecord({
      workspaceId: wanted.workspaceId,
      scope: { kind: 'nickname', workspaceId: wanted.workspaceId, memberId: wanted.memberId },
      content: { kind: 'nickname', nickname: wanted.nickname },
      basedOnPlainRev: wanted.plainRev,
      ...(wanted.userId ? { expectedUserId: wanted.userId } : {}),
    });
  } finally {
    wanted.inFlight = false;
  }
  if (getWanted(key) !== wanted) return; // a newer edit owns the member now
  if (outcome !== 'earlier-unended') {
    if (outcome === 'retry-later') {
      console.info(
        `[STATE] the nickname write of member ${wanted.memberId.slice(0, 8)} is kept by its own intent: the resume owns it`
      );
    }
    deleteWanted(key);
    return;
  }
  if (wanted.endedDuringFlight) {
    console.info(
      `[STATE] an earlier write of member ${wanted.memberId.slice(0, 8)} ended while this one was being written: once more`
    );
    await sealWantedNickname(wanted);
    return;
  }
  console.info(
    `[STATE] the nickname of member ${wanted.memberId.slice(0, 8)} waits for the earlier write to end`
  );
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
  const wanted = getWanted(key);
  if (!wanted) return Promise.resolve();
  if (wanted.userId && wanted.userId !== userId) {
    console.warn('[STATE] a wanted nickname of another account is dropped, not sealed');
    deleteWanted(key);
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
