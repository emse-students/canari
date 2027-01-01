import { channelService } from '$lib/services/ChannelService';
import { refusalCode } from '$lib/utils/apiRefusal';
import { NICKNAME_ACTOR_MUTED } from '$lib/utils/users/nicknameRules';
import { isBlockedWith, USER_BLOCKED_CODE } from '$lib/users/blocks';
import {
  applyNickname,
  boundedNicknameAt,
  communityNicknameScope,
  dropNickname,
  nicknameEntries,
  nicknameEntry,
  nicknameSupersedes,
  restateMirroredScope,
} from '$lib/utils/users/conversationNicknames.svelte';
import { NICKNAME_TOO_LONG, normalizeNickname } from '$lib/utils/users/nicknameRules';
import { sealNicknameState } from '$lib/utils/graine/stateGestures';
import {
  checkCarriedText,
  holdOpenedNicknames,
  openedNicknamesMark,
  heldNicknameIdentity,
  heldNicknameStatement,
  heldOpenedNicknames,
  heldUserOfMember,
  mergeOpenedNickname,
  noteNicknameIdentity,
  noteNicknameStatement,
  resolveNickname,
  type CarriedTextCheck,
  type OpenedNicknames,
} from '$lib/utils/graine/openedNicknames';
import { readOpenedNicknames } from '$lib/utils/graine/nicknameReader';
import { authorizeOpenedNicknames, readCommunityRoster } from '$lib/utils/graine/nicknameAuthority';
import {
  heldCommunityRoster,
  holdCommunityRoster,
  type CommunityRoster,
} from '$lib/utils/graine/communityRoster';
import {
  beginListRead,
  eventCounterNow,
  isCurrentListRead,
  markNicknameEvent,
  sayDivergenceOnce,
  touchedSince,
} from '$lib/utils/graine/nicknameListState';
import { mayNameMember } from './nicknamePermission';

/**
 * Where a nickname is being changed: an MLS room (its register's scope and the sender of its silent
 * frame), or a community (its id and the viewer's moderation DECISION).
 */
export type NicknamePlace =
  | {
      kind: 'group';
      /** The MLS group id - the register's scope. */
      scope: string;
      /** Queues the `nickname` frame (`setConversationNickname`); false = the queue refused it. */
      send: (userId: string, nickname: string | null, at: number) => Promise<boolean>;
    }
  | { kind: 'community'; workspaceId: string; canModerate: boolean };

/**
 * What one change came to - each a sentence on the screen, none read out of a message:
 * `saved`; `too_long` (the profile's limit); `not_allowed` (no moderation grant, community);
 * `blocked` (a block stands between viewer and member); `not_member`; `not_queued` (the durable queue
 * refused the frame: nothing changed, here or elsewhere); `superseded` (a statement this device
 * holds is dated later than this change could be, so it would lose everywhere - nothing is sent);
 * `failed` (no answer).
 */
export type NicknameOutcome =
  | 'saved'
  | 'too_long'
  | 'not_allowed'
  | 'blocked'
  | 'muted'
  | 'not_member'
  | 'not_queued'
  | 'superseded'
  | 'failed';

/**
 * Sets - or, with an empty value, clears - `targetId`'s nickname in `place`, from the screen.
 *
 * In this order, each step a FACT asked before anything is changed: the value against the
 * profile's limits; the rule (`mayNameMember`); a block between the two people (`block-status`,
 * which the server re-checks in a community and which nothing else can check in a group). Then, in a
 * group, the frame is QUEUED FIRST and the register moved only once the queue took it - one instant
 * for both - so a refused frame leaves no local name the other members will never see. In a
 * community the server's answer is what the register takes.
 */
export async function saveNickname(
  place: NicknamePlace,
  viewerId: string,
  targetId: string,
  raw: string
): Promise<NicknameOutcome> {
  const viewer = viewerId.trim().toLowerCase();
  const target = targetId.trim().toLowerCase();
  const normalized = normalizeNickname(raw);
  if (!normalized.ok) return 'too_long';
  const nickname = normalized.value;
  const standing =
    place.kind === 'community'
      ? { inCommunity: true, canModerate: place.canModerate }
      : { inCommunity: false, canModerate: false };
  if (!mayNameMember(standing, { isSelf: viewer === target, isReset: nickname === null })) {
    console.warn(`[NICKNAME] not sent: the viewer may not name ${target.slice(0, 8)} here`);
    return 'not_allowed';
  }
  if (viewer !== target) {
    try {
      if (await isBlockedWith(target)) {
        console.info(`[NICKNAME] not sent: a block stands with ${target.slice(0, 8)}`);
        return 'blocked';
      }
    } catch (e) {
      // A failure to ASK is not an answer: nothing is sent on a guess.
      console.warn(
        `[NICKNAME] not sent: block status of ${target.slice(0, 8)} unknown: ${String(e)}`
      );
      return 'failed';
    }
  }

  if (place.kind === 'group') {
    // DATED TO WIN, AND CHECKED TO WIN BEFORE IT IS SENT (review of #3177). A held entry may be dated
    // ahead of this clock (a peer's, up to the server's time plus the skew), so the change is dated
    // just past it; peers bound that date by their server time, and the local apply is bounded the
    // same way, by the best server time this device has - its own clock at the send. A change that
    // would still lose is not sent and not called saved.
    const now = Date.now();
    const held = nicknameEntry(place.scope, target);
    const at = Math.max(now, (held?.at ?? 0) + 1);
    const local = { nickname, setBy: viewer, at: boundedNicknameAt(at, now), verified: true };
    if (held && !nicknameSupersedes(local, held)) {
      console.warn(
        `[NICKNAME] not sent: a statement about ${target.slice(0, 8)} dated ${held.at} outranks this change (bounded to ${local.at})`
      );
      return 'superseded';
    }
    const queued = await place.send(target, nickname, at);
    if (!queued) return 'not_queued';
    if (!applyNickname(place.scope, target, local)) {
      // Something newer landed while the frame was being queued: the frame is out, but this device
      // already shows a later statement, and the screen says so rather than "saved".
      console.warn(
        `[NICKNAME] ${target.slice(0, 8)}: a newer statement landed during the send - this change does not show`
      );
      return 'superseded';
    }
    console.info(
      `[NICKNAME] ${target.slice(0, 8)} ${nickname === null ? 'reset' : 'renamed'} in ${place.scope.slice(0, 8)}…`
    );
    return 'saved';
  }

  try {
    const entry = await channelService.setCommunityNickname(place.workspaceId, target, nickname);
    markNicknameEvent(place.workspaceId, entry.userId);
    applyNickname(communityNicknameScope(place.workspaceId), entry.userId, entry);
    // Beside the plaintext write, after it answered (off by default: the writer asks the server).
    sealNicknameState(place.workspaceId, entry.memberId, entry.nickname, entry.rev);
    console.info(
      `[NICKNAME] ${target.slice(0, 8)} ${nickname === null ? 'cleared' : 'set'} in community ${place.workspaceId.slice(0, 8)}`
    );
    return 'saved';
  } catch (e) {
    const code = refusalCode(e);
    console.warn(`[NICKNAME] community write refused (${code ?? 'no code'}): ${String(e)}`);
    if (code === NICKNAME_TOO_LONG) return 'too_long';
    if (code === 'NICKNAME_REQUIRES_MODERATION') return 'not_allowed';
    if (code === USER_BLOCKED_CODE) return 'blocked';
    if (code === NICKNAME_ACTOR_MUTED) return 'muted';
    if (code === 'NICKNAME_TARGET_NOT_MEMBER') return 'not_member';
    return 'failed';
  }
}

// A COMMUNITY'S LIST IS THE SERVER'S WHOLE REGISTER, and it must be able to CLEAR: a member who left,
// or whose membership was created afresh (its `nicknameSetAt` NULL), is absent from it, and the entry
// this device held for them goes. But an event that arrived WHILE the list was in flight is newer
// than the list, so what it touched is kept: each event bumps the member's mark, and a drop needs a
// mark not newer than the list's start. Ordering by a counter, never by a clock.
// The marks and the read sequences live in `nicknameListState.ts`, which a community leaving the
// device ends (`forgetWorkspaceRepairState`).

/**
 * Reads a community's list into its register: each entry applied by date, and every member the list
 * does not name dropped unless a live event touched them since the read began (see above). Returns
 * false when it could not be read; the register keeps what it held, and that is said here.
 */
export async function loadCommunityNicknames(workspaceId: string): Promise<boolean> {
  const startedAt = eventCounterNow();
  // ONE SEQUENCE PER READ: two reads may overlap (a reconnect while the screen opens one), and the
  // answer of the older must never overwrite the newer's - it is dropped when a later read began.
  const seq = beginListRead(workspaceId);
  let entries: Awaited<ReturnType<typeof channelService.listCommunityNicknames>>;
  // The sealed records are read beside the list but NEVER gate it: the list is applied the moment it
  // answers (with the records a previous read held), and the records re-resolve it on completion. A
  // failure or a stall of theirs leaves the plaintext (said by the reader).
  // The merge mark is taken BEFORE the records request starts: a one-member merge made after it
  // (the signal path) is newer than this read's answer and must survive its hold.
  const mergeMark = openedNicknamesMark();
  const recordsRead = readOpenedNicknames(workspaceId);
  try {
    entries = await channelService.listCommunityNicknames(workspaceId);
  } catch (e) {
    console.warn(
      `[NICKNAME] nicknames of community ${workspaceId.slice(0, 8)} unreadable - names show as profiles until the next read: ${String(e)}`
    );
    return false;
  }
  if (!isCurrentListRead(workspaceId, seq)) {
    console.debug(
      `[NICKNAME] list of community ${workspaceId.slice(0, 8)} superseded by a later read - dropped`
    );
    return true;
  }
  const scope = communityNicknameScope(workspaceId);
  const named = new Set<string>();
  for (const entry of entries) {
    named.add(entry.userId.trim().toLowerCase());
    applyResolved(scope, workspaceId, entry, heldOpenedNicknames(workspaceId));
  }
  let dropped = 0;
  for (const held of nicknameEntries(scope)) {
    if (named.has(held.userId)) continue;
    if (touchedSince(workspaceId, held.userId, startedAt)) continue;
    if (dropNickname(scope, held.userId)) dropped++;
  }
  if (dropped > 0) {
    console.info(
      `[NICKNAME] ${dropped} nickname(s) of community ${workspaceId.slice(0, 8)} no longer on the server - dropped`
    );
  }
  // The notifications' copy outlives this in-memory register across launches: it is restated whole,
  // so what the list no longer names leaves it too (`restateMirroredScope`).
  restateMirroredScope(scope);
  const read = await recordsRead;
  if (!read || !isCurrentListRead(workspaceId, seq)) return true;
  // WHO MAY HAVE WRITTEN IT (N4 preparation): only records whose minter was the member resetting or a
  // current moderator are applied; the others leave the plaintext naming the member.
  // The roster is READ here but HELD only once this read is still current (below): a community that
  // left the device while the read was in flight must not get its roster back.
  let fetchedRoster: CommunityRoster | null = null;
  const opened = await authorizeOpenedNicknames(workspaceId, read, entries, async () => {
    fetchedRoster = await readCommunityRoster(workspaceId);
    return fetchedRoster;
  });
  // THE SAME SEQUENCE GUARDS THE HOLD: an older overlapping read must never overwrite the snapshot a
  // newer one holds (it would hand the event path records older than the register).
  if (!isCurrentListRead(workspaceId, seq)) {
    console.debug(
      `[NICKNAME] community ${workspaceId.slice(0, 8)}: the read is no longer current (a later read, or the community left), nothing is held`
    );
    return true;
  }
  if (fetchedRoster) holdCommunityRoster(workspaceId, fetchedRoster);
  const held = holdOpenedNicknames(workspaceId, opened, mergeMark);
  for (const entry of entries) applyResolved(scope, workspaceId, entry, held);
  restateMirroredScope(scope);
  return true;
}

/** Applies the `nickname` a `workspace.updated` event carries, to the community's register. */
export function applyCommunityNicknameEvent(workspaceId: string, raw: unknown): void {
  const entry = raw as { userId?: unknown } | null;
  if (!workspaceId || !entry || typeof entry.userId !== 'string') {
    console.error(
      `[NICKNAME] a workspace.updated nickname names nobody (community ${workspaceId.slice(0, 8) || 'none'}) - lost`
    );
    return;
  }
  markNicknameEvent(workspaceId, entry.userId);
  applyResolved(
    communityNicknameScope(workspaceId),
    workspaceId,
    entry as Parameters<typeof applyResolved>[2],
    heldOpenedNicknames(workspaceId)
  );
}

/**
 * Applies one server statement (a list entry or the entry of a `workspace.updated` event) through the
 * sealed-nickname rule ({@link resolveNickname}): the opened record names the member where its
 * `basedOnPlainRev` is at or above the entry's revision, the plaintext otherwise. The plaintext is
 * still written and still the fallback; only WHICH text a reader shows moves to the device (N3).
 */
function applyResolved(
  scope: string,
  workspaceId: string,
  entry: Parameters<typeof applyNickname>[2] & {
    userId: string;
    rev?: number;
    memberId?: string;
  },
  opened: OpenedNicknames | undefined
): void {
  if (entry.memberId && typeof entry.rev === 'number') {
    noteNicknameIdentity(workspaceId, entry.userId, { memberId: entry.memberId, rev: entry.rev });
  }
  // Kept whole, so a one-member re-resolve (the record-written signal) judges the same statement.
  noteNicknameStatement(workspaceId, entry as Parameters<typeof noteNicknameStatement>[1]);
  const verdict = resolveNickname(
    { nickname: entry.nickname, rev: entry.rev, memberId: entry.memberId },
    opened
  );
  if (verdict.source === 'plaintext') {
    applyNickname(scope, entry.userId, entry);
    return;
  }
  if (verdict.diverges) {
    const key = `${entry.memberId}|${entry.rev}`;
    if (sayDivergenceOnce(workspaceId, key)) {
      console.warn(
        `[NICKNAME] member ${String(entry.memberId).slice(0, 8)}: the sealed record at revision ${entry.rev} says something other than the plaintext of that revision - the record is shown`
      );
    }
    // The register keeps ONE text per version and ranks a tie by the text itself, so a record that
    // differs from a plaintext this device already held at the same date would lose to it on one
    // device and win on another. The held text of that same version is released first.
    const held = nicknameEntry(scope, entry.userId);
    if (held && held.at === entry.at && held.setBy === entry.setBy) {
      dropNickname(scope, entry.userId);
    }
  }
  applyNickname(scope, entry.userId, { ...entry, nickname: verdict.nickname });
}

/**
 * What a moderator's device concludes of a reported nickname's text, or null when there is nothing
 * to check: only a text the REPORTER carried (`textSource` `reporter`, the server could not check it)
 * is compared with the record this device opened for the member (N3). A text the server held itself
 * needs no comparison.
 */
export function checkReportedNickname(
  workspaceId: string,
  item: { userId: string; nickname: string | null; textSource?: 'server' | 'reporter' | null }
): CarriedTextCheck | null {
  if (item.textSource !== 'reporter' || item.nickname === null) return null;
  const identity = heldNicknameIdentity(workspaceId, item.userId);
  const check = checkCarriedText(
    item.nickname,
    { nickname: item.nickname, rev: identity?.rev, memberId: identity?.memberId },
    heldOpenedNicknames(workspaceId)
  );
  console.info(
    `[NICKNAME] report of ${item.userId.slice(0, 8)}: the carried text is ${check.verdict}${check.verdict === 'unchecked' ? ` (${check.why})` : ''}`
  );
  return check;
}

/** Per community: a nickname re-read in flight, and whether one more is owed (see below). */
const nicknameRefreshRuns = new Map<string, { queued: boolean }>();

/**
 * Re-reads a community's nicknames, and with them its sealed records, when the server SIGNALLED a
 * nickname record was written (`workspace.state.written`, `kind: 'nickname'`, N4 preparation): a
 * nickname is sealed after its plaintext write answered, so nothing else tells this device a record
 * now exists. COALESCED like the names' re-read: one read in flight per community and at most one
 * queued, so a burst of writes costs two reads, not one each. Never throws; not awaited by callers.
 */
export async function refreshCommunityNicknames(workspaceId: string, why: string): Promise<void> {
  const running = nicknameRefreshRuns.get(workspaceId);
  if (running) {
    running.queued = true;
    console.debug(
      `[NICKNAME] ${why}: a re-read of community ${workspaceId.slice(0, 8)} is running, one more is queued`
    );
    return;
  }
  const run = { queued: false };
  nicknameRefreshRuns.set(workspaceId, run);
  try {
    do {
      run.queued = false;
      console.info(
        `[NICKNAME] ${why}: re-reading the nicknames of community ${workspaceId.slice(0, 8)}`
      );
      await loadCommunityNicknames(workspaceId);
    } while (run.queued);
  } catch (e) {
    console.warn(`[NICKNAME] re-read of community ${workspaceId.slice(0, 8)} failed: ${String(e)}`);
  } finally {
    nicknameRefreshRuns.delete(workspaceId);
  }
}

/** Per community and member: a one-record re-read in flight, and whether one more is owed. */
const memberRefreshRuns = new Map<string, { queued: boolean }>();

/**
 * The record-written signal names ONE member: reads that member's record only (`?memberId=`), judges
 * its writer against the HELD roster (no fetch). A verdict that roster cannot make FINAL (unknown
 * roster, a writer it does not list, or one it lists without a grant: all possibly stale) merges
 * NOTHING and takes ONE coalesced list-level read, the only path that fetches a roster and judges
 * for good. Otherwise it merges it into the held snapshot and re-resolves that member's
 * register entry from the last plaintext statement. Cost of a write to each peer: one request of
 * one row, one signature check, no roster fetch, no list read. A member this device has no
 * identity or statement for (their first nickname, announced before the plaintext event arrived)
 * takes ONE coalesced list-level read instead, which learns them. Coalesced per member. Never throws.
 */
export async function refreshMemberNickname(
  workspaceId: string,
  memberId: string,
  why: string
): Promise<void> {
  const key = `${workspaceId.toLowerCase()}|${memberId.toLowerCase()}`;
  const running = memberRefreshRuns.get(key);
  if (running) {
    running.queued = true;
    console.debug(
      `[NICKNAME] ${why}: a re-read of member ${memberId.slice(0, 8)} is running, one more is queued`
    );
    return;
  }
  const run = { queued: false };
  memberRefreshRuns.set(key, run);
  try {
    do {
      run.queued = false;
      await refreshMemberOnce(workspaceId, memberId, why);
    } while (run.queued);
  } catch (e) {
    console.warn(`[NICKNAME] re-read of member ${memberId.slice(0, 8)} failed: ${String(e)}`);
  } finally {
    memberRefreshRuns.delete(key);
  }
}

async function refreshMemberOnce(
  workspaceId: string,
  memberId: string,
  why: string
): Promise<void> {
  const userId = heldUserOfMember(workspaceId, memberId);
  const statement = userId ? heldNicknameStatement(workspaceId, userId) : undefined;
  if (!userId || !statement) {
    console.info(
      `[NICKNAME] ${why}: member ${memberId.slice(0, 8)} is not known here yet, the list is read instead`
    );
    await refreshCommunityNicknames(workspaceId, why);
    return;
  }
  console.info(`[NICKNAME] ${why}: re-reading the record of member ${memberId.slice(0, 8)}`);
  const read = await readOpenedNicknames(workspaceId, undefined, memberId);
  if (!read) return; // said by the reader: the held snapshot and the plaintext stay
  let stale = false;
  const authorized = await authorizeOpenedNicknames(
    workspaceId,
    read,
    [{ userId, memberId }],
    async () => heldCommunityRoster(workspaceId),
    {
      held: true,
      onStale: () => {
        stale = true;
      },
    }
  );
  if (stale) {
    // NO VERDICT against a HELD roster is final: no roster held yet, a writer it does not list, or one
    // it lists without a grant, each may be stale. ONE coalesced list-level read fetches a fresh
    // roster and judges every record again, and nothing is merged meanwhile.
    console.info(
      `[NICKNAME] ${why}: the record of member ${memberId.slice(0, 8)} cannot be approved by the roster held (none, or its writer not a moderator in it), the list is read for a fresh one`
    );
    await refreshCommunityNicknames(workspaceId, why);
    return;
  }
  const record = authorized.get(memberId.toLowerCase()) ?? null;
  const opened = mergeOpenedNickname(workspaceId, memberId, record);
  const scope = communityNicknameScope(workspaceId);
  applyResolved(scope, workspaceId, statement as Parameters<typeof applyResolved>[2], opened);
  restateMirroredScope(scope);
}
