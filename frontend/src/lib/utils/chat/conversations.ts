/**
 * Plain async helpers for conversation loading, de-duplication, and archive
 * persistence. These are pure functions that accept state by reference so they
 * work with Svelte 5's $state without requiring a specific composable wrapper.
 */
import { swallowed } from '$lib/utils/swallowed';
import { clearConversationControlRefusals } from './controlRefusals.svelte';
import { SvelteMap } from 'svelte/reactivity';
import { m } from '$lib/paraglide/messages';
import { startVisibleStopwatch } from '$lib/utils/visibleClock';
import { confirmEnding, recordRekey } from './endedConversations';
import { announceConversationRetired } from './conversationRetiredEvents';
import { appendLog } from '$lib/utils/sessionLog';
import { recordConversationMove } from './conversationMoves';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import type { IStorage, ConversationMeta } from '$lib/db';
import {
  mapStoredMessagesToChatMessages,
  readHistoryStreamCursor,
  replayConversationHistory,
  retroactivelyResolveHexIds,
  type MlsReplayCommit,
} from './history';
import { withMlsBulkIngest } from '$lib/mls-client/mlsBulkIngest';
import { HISTORY_BATCH_MAX_GROUPS } from '$lib/mls-client/mlsDeliveryApi';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { isSuspendedFailure } from '$lib/utils/suspensionEpoch';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { buildUserGroupSyncIndex } from './groupSyncEligibility';
import { holdsGroupState } from './groupUsability';
import { readGroupUserRoster } from './groupLifecycle';
import {
  directTreeVerdict,
  lacksEvidenceOfGroup,
  reconfirmDirectRowFromTree,
  withoutPlaceholderMark,
  type DirectReconfirmOutcome,
} from './directTree';
import { migrateFromLocalStorage } from '../migration';
import type { IMlsService } from '$lib/mlsService';
import type {
  ChatMessage,
  Conversation,
  ConversationLifecycle,
  ConversationType,
} from '$lib/types';
import {
  getUserDisplayNameSync,
  peekUserDisplayName,
  resolveUserDisplayName,
} from '$lib/utils/users/displayName';
import { foldForSearch } from '$lib/utils/textFold';
import { isStaleMemberName, unnamedGroupLabelOf } from './groupTreeMembers';
import { nameRankFields, type NameRank } from './groupName';
import { forgetGroupReconciliation } from './historyReconcile';
import { mergeMessagePage } from './messageMerge';
import { countingReadPoint, derivedUnreadCount } from './readState';
import { readHeldForServerTime } from './serverClock';
import { isNoticeRow, messageTime } from './messageOrder';
import { isChannelConversationId } from './channelCrypto';
import { isRawId } from './rawId';
import { HistoryReplayMeter } from './historyReplayMeter';
import { primeIdentities } from '$lib/utils/users/primeIdentities';
import { classifyExitFailure, logBestEffortGroupDeleteFailure } from './pendingGroupExits';
import { PENDING_MUTATION_LIMITS } from './pendingMutations';
import { settlePendingFor } from './pendingMutationStore';
import { conversationRowWritesSettled } from './conversationRowWrites';
import { announceGroupRekeyed, announceGroupRemoved, type RekeyOutcome } from './groupFollowers';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/** Why a restore stopped asking the server part-way: the connectivity store saw the link drop. */
class LinkDroppedMidPassError extends Error {
  constructor() {
    super('the link was seen to drop while the pass was running');
    this.name = 'LinkDroppedMidPassError';
  }
}

/** Re-exported: callers read the raw-id test from here; it lives low in the graph (`rawId.ts`). */
export { isRawId };

/** True when `value` is the persisted direct-conversation key (`userId::peerId`). */
export function isCanonicalDirectKey(value: string): boolean {
  return value.includes('::');
}

/**
 * Extracts the peer's user ID from a DM group name formatted as `"userA::userB"`.
 * Returns `null` when the name does not match the pattern (i.e. for named group chats).
 */
export function parseDirectPeerFromName(rawName: string, userId: string): string | null {
  const parts = rawName
    .split('::')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const current = userId.toLowerCase();
  const unique = [...new Set(parts)];
  return unique.find((p) => p !== current) ?? null;
}

/** Canonical direct-conversation group name for a peer: `self::peer` (both lowercased). */
export function canonicalDirectName(userId: string, peerId: string): string {
  return `${userId.toLowerCase()}::${peerId.toLowerCase()}`;
}

/**
 * Projects a live conversation onto the metadata row persisted for it.
 *
 * One place, because the row is written WHOLE: a caller that built it by hand and forgot a field
 * would silently erase that field - and one of them is now the conversation's entire read state.
 *
 * @param id Key under which the conversation is held (equals the MLS group id).
 * @param userId Current user, used to build the canonical `self::peer` name of a direct chat.
 */
export function toConversationMeta(
  id: string,
  convo: Conversation,
  userId: string
): ConversationMeta {
  return {
    id,
    name:
      (convo.conversationType ?? 'group') === 'direct'
        ? canonicalDirectName(userId, convo.directPeerId ?? convo.contactName)
        : convo.name,
    lifecycle: convo.lifecycle,
    // The ordering key, so the sidebar sort order survives DB reloads: the newest real message,
    // else the seed (a conversation created on this device is seeded with its creation moment,
    // the one local-clock value here), else `startedAt`, else 0.
    updatedAt: conversationRecency(convo),
    readWatermarks: convo.readWatermarks,
    serverReadWatermarks: convo.serverReadWatermarks,
    historyFloor: convo.historyFloor,
    startedAt: convo.startedAt,
    // The admission instant, written once by the Welcome path: persisted so every reload keeps it.
    ...(convo.admittedAt !== undefined ? { admittedAt: convo.admittedAt } : {}),
    // The server's floor under that key, persisted on its own so a reload keeps it a floor whatever
    // page of the history is loaded - `updatedAt` alone is read back only while no message is.
    ...(convo.serverLastMessageAt !== undefined
      ? { serverLastMessageAt: convo.serverLastMessageAt }
      : {}),
    // DURABLE, so a cold-start stub keeps its tier (`conversationHasActivity`): loaded messages say
    // it (a real one: true, notices alone: false), a stub that settled nothing keeps what it was
    // read with.
    ...((conversationActivityFromMessages(convo) ?? convo.hasRealMessage) === undefined
      ? {}
      : { hasRealMessage: conversationActivityFromMessages(convo) ?? convo.hasRealMessage }),
    ...(convo.nameAt !== undefined ? { nameAt: convo.nameAt } : {}),
    ...nameRankFields(convo),
    ...(convo.nameSync !== undefined ? { nameSync: convo.nameSync } : {}),
    // A number when this session knows it; absent otherwise, which the store reads as "keep what
    // the row holds", never as 0: the store migration wrote it, and only it.
    ...(typeof convo.localReadSeed === 'number' ? { localReadSeed: convo.localReadSeed } : {}),
    imageMediaId: convo.imageMediaId ?? null,
    // The picture's key material and date are written with its id, so a restart still opens it.
    ...(convo.imageRef ? { imageRef: convo.imageRef } : {}),
    ...(convo.imageAt !== undefined ? { imageAt: convo.imageAt } : {}),
    awaitingAdmission: convo.awaitingAdmission === true,
    ...(convo.neutralPlaceholder === true ? { neutralPlaceholder: true as const } : {}),
    // "Mes notes" says what it is on its row: nothing else there could (no peer, no name).
    ...(convo.conversationType === 'self' ? { kind: 'self' as const } : {}),
  };
}

/**
 * The title of "Mes notes": the account's OWN name followed by a localized suffix, "Prenom NOM
 * (Notes)" (owner, 2026-11-25). `ownName` is the one resolver's, the one a DM peer gets: a caller that
 * redraws reads it reactively (`userDisplayName`) so a late or renamed profile repaints the title.
 */
export function selfConversationTitle(ownName: string, userId: string): string {
  // The RAW name only: a caller's reactive read may still be empty on its first frame, and the
  // title must never be built from a title (a doubled suffix) or from nothing (" (Notes)").
  const name = ownName.trim() || getUserDisplayNameSync(userId);
  if (name === m.user_unknown_label() && !selfTitleWithoutNameAsked) {
    selfTitleWithoutNameAsked = true;
    warnIfOwnNameIsMissing(userId);
  }
  return m.conversation_self_named({ name });
}

/** Asked once per session: the question has one answer, and a line per row per frame would be noise. */
let selfTitleWithoutNameAsked = false;

/** Test seam: the next title drawn without a name asks again. */
export function resetSelfTitleNameAskForTests(): void {
  selfTitleWithoutNameAsked = false;
}

/**
 * Says so when "Mes notes" really HAS no own name to carry - waiting for the FACT, never for a draw.
 *
 * A title drawn before the own profile is in the name cache is the ordinary first frame of a load:
 * the lookup is already out and the reactive caller repaints when it lands. Warning at that draw
 * accused a normal loading moment (owner web log `1.8.3`, two W lines, each followed by the name
 * resolving). What IS a defect is the answer: no user id at all, or a profile that resolved and
 * still names nobody. So the lookup is awaited and only those are said; a lookup that got no answer
 * is said by the name resolver itself, once, as the link it is.
 */
function warnIfOwnNameIsMissing(userId: string): void {
  if (!userId) {
    console.warn('[SELF] "Mes notes" titled without a real own name: no user id');
    return;
  }
  void resolveUserDisplayName(userId).then(
    (resolved) => {
      // `null` is "could not find out", which the resolver has already said where it failed.
      if (resolved === m.user_unknown_label()) {
        console.warn(
          '[SELF] "Mes notes" titled without a real own name: the own profile answered with none'
        );
      }
    },
    (e: unknown) => {
      console.warn(`[SELF] the own name for "Mes notes" could not be resolved: ${String(e)}`);
    }
  );
}

/**
 * Whether a search `query` is one of the words "Mes notes" has always answered to ("notes", "mes
 * notes", "my notes"), kept as aliases beside the user's own name now in its title.
 */
export function matchesSelfConversationAlias(query: string): boolean {
  const q = foldForSearch(query.trim());
  // Two characters at least: a one-letter query would surface the row for every word typed.
  if (q.length < 2) return false;
  return m
    .conversation_self_search_aliases()
    .split('|')
    .some((alias) => foldForSearch(alias).includes(q));
}

/**
 * Every label "Mes notes" answers to in a search: its title (the own name and the suffix), then the
 * words it has always answered to ("notes", "mes notes", "my notes"). The universal search's
 * Discussions section ranks the row against these (`search/wiring.ts`).
 */
export function selfConversationLabels(title: string): string[] {
  return [title, ...m.conversation_self_search_aliases().split('|')];
}

/**
 * The identity of "Mes notes", the account's conversation with itself (server `kind: 'self'`). No
 * `directPeerId`, ever: every peer path keys on it and has nothing to find here. The label is the
 * reader's own language, drawn at render (`resolveConversationListPresentation`), so the row keeps
 * no name of its own.
 */
export function selfConversationIdentity(): ConversationIdentity {
  return { conversationType: 'self', contactName: '', displayName: '' };
}

/**
 * `existing` RE-TYPED as "Mes notes", everything it carries kept (messages, marks, dates): the row of a
 * self group this device was handed while it could not read the server's `kind` - a Welcome whose
 * group read failed builds an ordinary `group` row - put right as soon as the kind is known.
 */
export function retaggedAsSelf(existing: Conversation): Conversation {
  return buildConversationRow({
    id: existing.id,
    lifecycle: existing.lifecycle,
    identity: selfConversationIdentity(),
    existing,
  });
}

/**
 * `existing` RE-TYPED as the GROUP the server says it is, everything it carries kept (messages, marks,
 * dates) except the peer it never had: a row a build before 2026-09-21 typed `direct` from a push that
 * could not say "group" (`placeholderIdentityForPushEntry`). Persisted as `self::sender`, such a row
 * read back as a 1:1 with that sender at every boot, and no seam ever asked the server again - so a
 * group sat in the list under one member's name, with no member list and no group panel (owner, iOS
 * `1.8.5`, 2026-12-03).
 *
 * The name becomes the group's id, the placeholder the list draws by the members' first names
 * (`unnamedGroupLabelOf`) and the label repair replaces with the server's name when there is one: the
 * row's old name is a uuid pair, never a name anyone chose.
 */
export { retypedAsGroup } from './directTree';

/**
 * Whether `row` is held as a 1:1 although the server lists its group as a GROUP - the one fact that
 * decides it ({@link retypedAsGroup}). "Mes notes" is never one (`kind: 'self'` is `isGroup: false`).
 */
export function isGroupHeldAsDirect(
  row: Pick<Conversation, 'conversationType'>,
  server: { isGroup?: boolean; kind?: string }
): boolean {
  return server.isGroup === true && server.kind !== 'self' && row.conversationType === 'direct';
}

/**
 * The live "Mes notes" row this device holds, as `[key, row]`, or `null`. A tombstone (`removed`)
 * is not it: a deleted notes conversation is replaced by the next one, never revived.
 */
export function findSelfConversation(
  conversations: ReadonlyMap<string, Conversation>
): readonly [string, Conversation] | null {
  for (const entry of conversations) {
    if (entry[1].conversationType === 'self' && entry[1].lifecycle !== 'removed') return entry;
  }
  return null;
}

/**
 * Whether a record may stand in for "the conversation with that peer" - the ONE question every
 * de-duplication site asks, answered in one place.
 *
 * A `removed` record is a TOMBSTONE: deleted by a peer, an exclusion, or a local deletion the
 * server has not answered yet. It stays in the store until a MANUAL deletion (rules 2 and 4), so it
 * is not absent - and both de-dup sites matched it like any other conversation with that peer.
 *
 * REPORTED BY THE USER 2026-08-23, and it is the whole of this predicate: *"une conversation 1v1
 * avec quelqu'un [qui] avait ete en attente de suppression locale sur cet appareil ... a fait
 * barrage a la reception de la nouvelle conversation avec ce pair"*. **A record that exists only to
 * be removed must not be able to refuse its own replacement.** The two sites failed differently and
 * the second is the worse of the two: discovery merely declined to create the new conversation
 * ({@link ensureConversationForServerGroup}), while {@link mergeDirectConversationDuplicates} then picked
 * the most RECENT of the group as canonical and deleted the others - locally AND on the server - so
 * a tombstone newer than the fresh group took the fresh group's messages and destroyed the group
 * for BOTH parties.
 *
 * A tombstone therefore takes no part in either: it keeps its own row and its own messages, and it
 * cannot be a merge target or a merge source.
 */
export function canRepresentThePeer(record: { lifecycle: ConversationLifecycle }): boolean {
  return record.lifecycle !== 'removed';
}

/**
 * Resolves the peer userId of a direct conversation authoritatively.
 *
 * The group `name` is only a hint: legacy groups can carry a malformed name
 * (self-only, `self::self`, or empty) which makes {@link parseDirectPeerFromName} return
 * `null` and previously produced a "conversation with yourself". When the name is unusable
 * we fall back to the server-side user membership (`getGroupUserMembers`) and pick the sole
 * member that is not the current user - the actual MLS roster is the source of truth.
 *
 * Returns `null` only when the peer genuinely cannot be determined (transport failure, or a
 * roster that transiently contains just this user, e.g. mid re-add). Callers must treat a
 * null result as "unknown yet" and retry later rather than inventing a self peer.
 */
export async function resolveDirectPeerId(
  mlsService: Pick<IMlsService, 'getGroupUserMembers'>,
  groupId: string,
  rawName: string,
  userId: string,
  log?: (msg: string) => void
): Promise<string | null> {
  return (await resolveDirectPeer(mlsService, groupId, rawName, userId, log)).peer;
}

/**
 * What {@link resolveDirectPeer} found, and whether the server ANSWERED for it: a `null` peer with
 * `answered: true` is a roster that names no other member, or any status code below 500 (the 403
 * "no seat", a 404, a 401: a status is an ANSWER, and a refusal that persists must escalate); with
 * `answered: false` the roster read failed at the transport or with a 5xx, which says nothing about
 * the group and must never be counted as one more pass of a peer that stays unresolved.
 *
 * `roster` is set only when the answer says something definite about the group's members:
 * `self-alone` (the API returned a roster holding this account and nobody else) or `not-a-member`
 * (its 403 `NOT_A_MEMBER`). Any other refusal (an expired token whose renewal failed, an edge page)
 * is counted as an answer and says nothing about the roster.
 */
export type DirectPeerResolution = {
  peer: string | null;
  answered: boolean;
  roster?: 'self-alone' | 'not-a-member';
};

/**
 * {@link resolveDirectPeerId} with the typed answer: the roster read is classified AT THE READ by
 * [`readGroupUserRoster`] (members / not-a-member / refused / unreadable), never from a message.
 */
export async function resolveDirectPeer(
  mlsService: Pick<IMlsService, 'getGroupUserMembers'>,
  groupId: string,
  rawName: string,
  userId: string,
  log?: (msg: string) => void
): Promise<DirectPeerResolution> {
  const self = userId.toLowerCase();
  const fromName = parseDirectPeerFromName(rawName, userId);
  if (fromName && fromName !== self) return { peer: fromName, answered: true };

  const say = log ?? (() => {});
  const roster = await readGroupUserRoster(mlsService, groupId, say);
  if (roster.kind === 'unreadable') {
    say(
      `[DM_PEER] ${groupId.slice(0, 8)}... roster not answered - the peer stays unknown, uncounted`
    );
    return { peer: null, answered: false };
  }
  if (roster.kind === 'not-a-member' || roster.kind === 'refused') {
    say(
      `[DM_PEER] ${groupId.slice(0, 8)}... roster refused this account - no peer, and the server answered`
    );
    return {
      peer: null,
      answered: true,
      ...(roster.kind === 'not-a-member' ? { roster: 'not-a-member' as const } : {}),
    };
  }
  const peer = roster.members.map((m) => m.userId.toLowerCase()).find((u) => u !== self) ?? null;
  if (peer) {
    say(
      `[DM_PEER] ${groupId.slice(0, 8)}... peer resolved from roster: ${peer.slice(0, 8)}... (name was malformed)`
    );
  } else {
    say(`[DM_PEER] ${groupId.slice(0, 8)}... roster has no peer yet - deferring`);
  }
  // An EMPTY roster is not "this account alone": it names nobody, this account included.
  const selfAlone = !peer && roster.members.length > 0;
  return { peer, answered: true, ...(selfAlone ? { roster: 'self-alone' as const } : {}) };
}

/** Number of messages loaded from local DB on first display. Older messages load on scroll-up. */
export const INITIAL_MESSAGES_PAGE = 60;

/**
 * Resolves the conversations-map key for a MLS `groupId`.
 * Most entries use `groupId` as the key; legacy direct rows may use `userId::peerId`.
 */
export function findConversationKeyByGroupId(
  conversations: Map<string, Conversation>,
  groupId: string
): string | undefined {
  if (conversations.has(groupId)) return groupId;
  for (const [key, convo] of conversations) {
    if (convo.id === groupId) return key;
  }
  return undefined;
}

/**
 * Whether the row of `groupId` is retired as removed (`lifecycle: 'removed'`). A missing row is
 * NOT a yes: the row of a distribution group, or one a cold start has not loaded yet, is absent
 * without this device having left anything. What a live call reads to know it was removed.
 */
export function isGroupRowRemoved(
  conversations: Map<string, Conversation>,
  groupId: string
): boolean {
  const key = findConversationKeyByGroupId(conversations, groupId);
  return key !== undefined && conversations.get(key)?.lifecycle === 'removed';
}

/**
 * Erases a stale member name from a group's stored row (`isStaleMemberName`): the name an older
 * build wrote there before sealed names, which every cold start has since recognised, ignored and
 * reported again. The row is repaired ONCE, and only while it still holds exactly that undated name -
 * a name the members gave since (dated), or one written meanwhile, is never touched.
 *
 * The name is detected on the STORED meta as often as on the live row (held lists, a stub the page
 * has not hydrated), so the erase reaches the store itself: erasing the in-memory row alone left the
 * stored copy untouched whenever the two had parted, and the line came back at every page load
 * (8 times in 4 days on one phone, 1.10.1).
 *
 * @returns whether anything was changed, live row or stored row
 */
export async function eraseStaleStoredName(params: {
  conversations: Map<string, Conversation>;
  groupId: string;
  /** The stale text that was recognised. */
  name: string;
  saveConversation?: (key: string) => Promise<void>;
  /** The store, to repair a stored row the live map does not carry or no longer mirrors. */
  storage?: Pick<IStorage, 'getConversation' | 'clearStaleConversationName'>;
}): Promise<boolean> {
  const { conversations, groupId, name, saveConversation, storage } = params;
  const tag = `[GROUP_LABEL] ${groupId.slice(0, 8)}...`;
  const stale = name.trim();
  const key = findConversationKeyByGroupId(conversations, groupId);
  const convo = key === undefined ? undefined : conversations.get(key);

  if (key !== undefined && convo && convo.nameAt == null && convo.name.trim() === stale) {
    conversations.set(key, { ...convo, name: '' });
    console.debug(`${tag} stale stored name erased`);
    await saveConversation?.(key).catch((err: unknown) =>
      console.warn(`${tag} the erased name was not saved: ${String(err)}`)
    );
    return true;
  }

  // The live row has nothing to erase (no row, a dated name, or a name it already replaced): the
  // stored copy may still hold the stale text, and it is what the next page load reads.
  if (!storage) {
    console.debug(
      `${tag} no undated stale name left to erase (row: ${convo ? 'live' : 'none'}, no store)`
    );
    return false;
  }
  try {
    if (key !== undefined && convo && saveConversation) {
      // The live row is the truth: when the store still holds the stale text, persisting the live
      // row carries its newer name over it. The read only decides whether that save is needed.
      const stored = await storage.getConversation(groupId);
      if (!stored || stored.nameAt != null || (stored.name ?? '').trim() !== stale) {
        console.debug(`${tag} no undated stale name left to erase (live row kept)`);
        return false;
      }
      await saveConversation(key);
    } else {
      // No live row to carry: the store checks and clears in ONE atomic step, so a rename landing
      // meanwhile survives (a read here followed by a write would revert it).
      if (!(await storage.clearStaleConversationName(groupId, stale))) {
        console.debug(`${tag} no undated stale name left to erase (row: none)`);
        return false;
      }
    }
  } catch (err) {
    console.warn(`${tag} the stale stored name was not erased: ${String(err)}`);
    return false;
  }
  console.debug(
    `${tag} stale stored name erased from the store (live row: ${convo ? 'kept' : 'none'})`
  );
  return true;
}

/**
 * Whether `convo` is a DIRECT conversation with `peer` (already lower-cased), whatever its lifecycle.
 *
 * The identity half of {@link findDirectConversationByPeer}, exported for the one question that
 * must see a tombstone: a caller saying in its log that a retired DM with this peer was LEFT APART.
 */
export function isDirectConversationWith(convo: Conversation, peer: string): boolean {
  if ((convo.conversationType ?? 'group') !== 'direct') return false;
  return (convo.directPeerId ?? convo.contactName).toLowerCase() === peer;
}

/**
 * The key and row of the LIVE direct conversation with `peerId`, or `undefined`.
 *
 * THE ONE PREDICATE A DUPLICATE-GROUP MERGE RE-KEYS ON (`setupMessageHandler`, the Welcome of a DM
 * whose peer already has a row): the row is moved to the key of the group just joined. A send made
 * under the old key follows it by asking the same question (`handleSendChat`), so the two cannot
 * disagree about which row a DM is.
 *
 * A TOMBSTONE IS NOT A CANDIDATE - {@link canRepresentThePeer}, the rule the startup merge
 * ({@link mergeDirectConversationDuplicates}) and discovery already applied. This finder did not,
 * and the two paths disagreed: a DM the peer had DELETED (kept here `removed`, with its "a supprime
 * cette conversation" line) was adopted by the Welcome of the next DM with that peer, its stored rows
 * moved onto the new group - carrying proofs that name the old one, so every device that received
 * them in a history bundle marked them "non verifie". Decided by the owner on 2026-11-10: a deleted
 * private conversation is never carried into a new one. The retired row keeps its own entry, as
 * after any deletion.
 */
export function findDirectConversationByPeer(
  conversations: Map<string, Conversation>,
  peerId: string
): [string, Conversation] | undefined {
  const peer = peerId.toLowerCase();
  for (const entry of conversations) {
    if (canRepresentThePeer(entry[1]) && isDirectConversationWith(entry[1], peer)) return entry;
  }
  return undefined;
}

/**
 * Retires a conversation: marks the row `removed` and forgets everything else keyed by its group.
 *
 * THIS IS THE ONLY PLACE `lifecycle: 'removed'` MAY BE WRITTEN, and that is the substance of it.
 * Five separate paths used to write it inline - a peer deleting the group, a `groupDeleted` system
 * message, being excluded from the group, discovery finding the group gone server-side, and a
 * re-add attempt discovering the same - so wiring the awaiting-history cleanup into ONE of them
 * fixed one fifth of the defect and shipped looking complete. Enumerating the callers of a helper
 * is not enumerating the writers of a state.
 *
 * The row deliberately SURVIVES this - that is the whole point of `removed`, so the UI can explain
 * the absence rather than silently dropping a conversation - which is exactly what keeps anything
 * else keyed by the group reachable. The pending-history banner was that: it kept claiming, over a
 * conversation that no longer exists anywhere, that a history bundle was on its way, because every
 * path that clears the claim waits for an answer nobody will ever send.
 *
 * The forget happens BEFORE the persist is awaited: a save that is slow or rejected must not be
 * able to leave the marker behind.
 *
 * @returns whether anything changed - false when the row is absent or already retired
 */
export async function retireConversation(params: {
  conversations: Map<string, Conversation>;
  /** The conversations-map key. Use {@link markConversationDeletedRemotely} when you only have the group id. */
  key: string;
  /** The MLS group id, which is what the group-keyed leftovers are keyed by. */
  groupId: string;
  saveConversation?: (key: string) => Promise<void>;
  /** Extra fields to merge into the row, for callers that repair it in the same write. */
  patch?: Partial<Conversation>;
  /**
   * The ending is CONFIRMED by positive evidence (a Remove commit, an announced exclusion, a
   * deletion the server reported): the row's notifications are then taken down. Left unset for a
   * miss, which a Welcome may still undo - a stale notice is the safer error.
   */
  confirmed?: boolean;
}): Promise<boolean> {
  const { conversations, key, groupId, saveConversation, patch, confirmed } = params;
  const convo = conversations.get(key);
  if (!convo) return false;
  // Confirmed BEFORE the already-removed return: discovery and the Remove commit race, and the
  // outcome must not depend on which one wins. A patched id (recovery) is confirmed too.
  // NO `await` MAY SIT between `confirmEnding` and the `conversations.set` below: the watcher
  // reads a confirmation at the next look and drops it, so a look between the two would consume
  // the fact before the row says `removed` (pinned by conversationEndingsWatch.svelte.test.ts).
  if (confirmed) {
    confirmEnding(convo.id);
    if (patch?.id) confirmEnding(patch.id);
  }
  if (convo.lifecycle === 'removed') return false;
  conversations.set(key, { ...convo, ...patch, lifecycle: 'removed' });
  forgetGroupReconciliation(groupId);
  clearConversationControlRefusals(groupId);
  // Told BEFORE the save is awaited, and after the row says `removed`: a group call re-reads this
  // row to learn it was removed (`conversationRetiredEvents.ts`).
  announceConversationRetired(groupId, appendLog);
  await saveConversation?.(key).catch(swallowed('CONVERSATIONS', 'saving a removed row'));
  return true;
}

/**
 * The STORED row of a conversation this device deleted, recreated `removed` to hold a reply typed in
 * a notification for it (`adoptOrphanedMirrorEntries`, owner 2026-11-22): the reply is shown as not
 * sent, with its Delete, instead of staying native for ever.
 *
 * Built HERE because this file is the only writer of `lifecycle: 'removed'` (see
 * {@link retireConversation}). Nothing is forgotten with it: there is no live row to retire, and the
 * deletion already took everything keyed by the group. The `removed` lifecycle is also what keeps
 * the store's "deleted here" mark (`clearDeletedMark`), since the stub is the deletion's own trace.
 */
export function deletedConversationStub(id: string, updatedAt: number): ConversationMeta {
  return { id, name: m.chat_deleted_conversation_name(), lifecycle: 'removed', updatedAt };
}

/**
 * Records that this device holds no usable MLS state for the group and is WAITING to be let back
 * in - the disposition for a removal this device itself asked for.
 *
 * `pending` is not a new state invented here: it is what `normalizeConversationLifecycle` already
 * calls the safest reading of a row it cannot classify, "triggers a recovery, never a purge nor a
 * send", and what `decideAbsentGroupFate` already treats as a placeholder rather than as an
 * exclusion. A device between the Remove half and the Add half of its own re-admission is exactly
 * that, and it is the one thing `removed` must not be used for.
 *
 * WHY NOT SIMPLY LEAVE THE ROW `active`. Two readers would then be wrong instead of one. `active`
 * says the local group is usable and it is not - the Remove has merged - and `removed` says the
 * membership is over and it is not either. It is also what unblocks the retry: `requestReAdd`
 * returns early on `lifecycle === 'removed'`, so writing that during a re-admission stranded the
 * group for good if the Welcome never arrived - the repair could not be asked for a second time.
 *
 * A row already `removed` is left alone. That is a real exclusion this device recorded from a
 * different, authoritative path, and a re-add in flight is not evidence against it.
 *
 * @returns whether anything changed
 */
export async function markAwaitingReAdmission(params: {
  conversations: Map<string, Conversation>;
  key: string;
  saveConversation?: (key: string) => Promise<void>;
}): Promise<boolean> {
  const { conversations, key, saveConversation } = params;
  const convo = conversations.get(key);
  if (!convo || convo.lifecycle !== 'active') return false;
  // A row that was active was admitted: it is never read as a never-admitted ask again.
  conversations.set(key, { ...convo, lifecycle: 'pending', awaitingAdmission: false });
  await saveConversation?.(key).catch(swallowed('CONVERSATIONS', 'saving a pending row'));
  return true;
}

/**
 * Removes a conversation OUTRIGHT - the row and everything keyed by its group.
 *
 * The other way a conversation can end, and the reason this exists beside {@link retireConversation}
 * rather than inside it: retiring KEEPS the row so the UI can explain the absence, purging does
 * not. Both must forget the group-keyed leftovers, and only one of them used to.
 *
 * Found by measuring rather than by reading: after clearing five peer-deleted conversations through
 * "Supprimer localement", the awaiting-history markers for two of them were still in
 * `localStorage`, now pointing at conversations that no longer existed. The single-writer test
 * guarding `retireConversation` could not have caught it - this path never writes
 * `lifecycle: 'removed'`, it deletes the row instead, so it was never a writer of the state that
 * test watches. Two exits, two seams, one cleanup.
 *
 * The state it forgets is in memory now rather than in `localStorage`, so an orphan can no longer
 * outlive a session - but the seam stays, because the rule it enforces is about lifetimes and not
 * about where the value happens to live.
 *
 * @returns whether a row was actually removed
 */
export async function purgeConversation(params: {
  conversations: Map<string, Conversation>;
  key: string;
  /** The MLS group id. Falls back to the row's own id when the caller only holds the key. */
  groupId?: string;
  deleteStored?: (key: string) => Promise<void>;
}): Promise<boolean> {
  const { conversations, key, deleteStored } = params;
  const convo = conversations.get(key);
  const groupId = params.groupId ?? convo?.id;
  if (groupId) {
    forgetGroupReconciliation(groupId);
    clearConversationControlRefusals(groupId);
  }
  // THE MAP FIRST, THEN THE WRITES IN FLIGHT, THEN THE STORE (`conversationRowWrites.ts`). Cleared
  // first, the store was refilled by a batch write that had asked the map before this removal and
  // inserted after the clear - rows of a removed conversation, back at the next restore. Out of the
  // map first, no new write starts; the ones already registered land before the clear, which takes
  // them.
  const removed = conversations.delete(key);
  // THE QUEUED ENTRIES OF THE GROUP GO WITH IT, on this remover's own evidence (the group id it is
  // removing): one left held would ask for a re-add of a row that is gone at every flush. AFTER the
  // map delete (the removal is visible at once, which the writes' ordering relies on), before the wait.
  await announceGroupRemoved(groupId || key);
  await conversationRowWritesSettled(key);
  await deleteStored?.(key).catch(swallowed('CONVERSATIONS', 'deleting a stored row'));
  return removed;
}

/**
 * Retires the conversation carrying `groupId`, for callers that hold the group id rather than the
 * map key. Synchronous by design: its callers are event handlers whose return value is a boolean.
 */
export function markConversationDeletedRemotely(
  conversations: Map<string, Conversation>,
  groupId: string,
  userId: string,
  saveConversation?: (key: string) => Promise<void>
): boolean {
  const key = findConversationKeyByGroupId(conversations, groupId);
  if (!key) return false;
  const convo = conversations.get(key);
  if (!convo) return false;
  if (convo.lifecycle === 'removed') {
    confirmEnding(convo.id);
    return false;
  }
  void retireConversation({ conversations, key, groupId, saveConversation, confirmed: true });
  return true;
}

// ---------- Archive persistence ----------

/** Returns the localStorage key used to store the set of archived conversation IDs for a user. */
export function archiveStorageKey(uid: string): string {
  return ACCOUNT_KEY.archivedConversations(uid);
}

/** Saves the current set of archived conversation IDs for a user to localStorage. */
export function persistArchivedConversations(uid: string, ids: string[]) {
  localStorage.setItem(archiveStorageKey(uid), JSON.stringify([...new Set(ids)]));
}

// ---------- Direct-conversation identity ----------

/**
 * Infers whether a conversation is a 1-to-1 direct conversation or a group by
 * inspecting the conversation name and optional ID.
 *
 * Supported naming patterns:
 * - `"alice::bob"` - canonical direct conversation format.
 * - `"alice & bob"` - legacy two-participant format.
 * - `metaId` starts with `"dm_"` - explicit DM marker.
 *
 * Returns the conversation type, the contact name to display, and the peer's user ID
 * (`directPeerId`) for direct conversations.
 */
export function deriveConversationIdentity(
  metaName: string,
  userId: string,
  metaId?: string
): {
  conversationType: 'direct' | 'group';
  contactName: string;
  displayName: string;
  directPeerId?: string;
} {
  const normalizedName = metaName.trim();
  const currentUser = userId.toLowerCase();

  if (normalizedName.includes('::')) {
    const parts = normalizedName
      .split('::')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    const unique = [...new Set(parts)];
    const peer = unique.find((p) => p !== currentUser);
    if (peer) {
      return {
        conversationType: 'direct',
        contactName: peer,
        displayName: peer,
        directPeerId: peer,
      };
    }
  }

  if (normalizedName.includes(' & ')) {
    const participants = normalizedName
      .split(' & ')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    if (participants.length === 2 && participants.includes(currentUser)) {
      const peer = participants.find((p) => p !== currentUser) || participants[0];
      return {
        conversationType: 'direct',
        contactName: peer,
        displayName: peer,
        directPeerId: peer,
      };
    }
  }

  if (metaId?.startsWith('dm_')) {
    const peer = normalizedName.toLowerCase();
    if (peer && peer !== currentUser) {
      return {
        conversationType: 'direct',
        contactName: peer,
        displayName: peer,
        directPeerId: peer,
      };
    }
  }

  return { conversationType: 'group', contactName: normalizedName, displayName: normalizedName };
}

/** What a site KNOWS about who a conversation is with - the shape {@link deriveConversationIdentity} returns. */
export interface ConversationIdentity {
  /** Omit when the site cannot tell; the builder then reads the id and falls back to `group`. */
  conversationType?: ConversationType;
  contactName: string;
  displayName: string;
  directPeerId?: string;
}

/** The one description of a conversation row, from which {@link buildConversationRow} makes it. */
export interface ConversationRowSpec {
  /** The map key AND `Conversation.id` - the MLS group id, or `channel_<id>` for a channel. */
  id: string;
  /** The only thing every site genuinely decides for itself. */
  lifecycle: ConversationLifecycle;
  identity: ConversationIdentity;
  /**
   * The row being replaced, when the site is refreshing rather than discovering.
   *
   * WHAT IT CARRIES IS PRESERVED, AND THAT IS NOT A CONVENIENCE. Six of the thirteen sites read an
   * existing row for one field and dropped the rest by rebuilding around it; one of them reset
   * `messages` to `[]` on every workspace hydration, which is a channel going blank in front of a
   * user who was reading it.
   */
  existing?: Conversation;
  /** Explicit `null` means "this conversation has no avatar"; absent means "this site does not know". */
  imageMediaId?: string | null;
  lastMessageAt?: number;
  /** See {@link Conversation.serverLastMessageAt}; absent keeps `existing`'s. */
  serverLastMessageAt?: Conversation['serverLastMessageAt'];
  /** See {@link Conversation.hasRealMessage}; absent keeps `existing`'s. */
  hasRealMessage?: Conversation['hasRealMessage'];
  readWatermarks?: Conversation['readWatermarks'];
  serverReadWatermarks?: Conversation['serverReadWatermarks'];
  historyFloor?: Conversation['historyFloor'];
  startedAt?: Conversation['startedAt'];
  /** See {@link Conversation.admittedAt}; absent keeps `existing`'s. */
  admittedAt?: Conversation['admittedAt'];
  /** See {@link Conversation.nameAt}; absent keeps `existing`'s. */
  nameAt?: Conversation['nameAt'];
  /** The rank of the spec's `nameAt` (`NameRank`); read only beside it, whose rank it is. */
  nameRank?: NameRank;
  /** See {@link Conversation.nameSync}; absent keeps `existing`'s. */
  nameSync?: Conversation['nameSync'];
  /** See {@link Conversation.localReadSeed}; only a number is carried, absent keeps `existing`'s. */
  localReadSeed?: Conversation['localReadSeed'];
  /** See {@link Conversation.imageRef}; read only beside `imageAt` or an unchanged `imageMediaId`. */
  imageRef?: Conversation['imageRef'];
  /** See {@link Conversation.imageAt}; a spec carrying it dates the picture it names. */
  imageAt?: Conversation['imageAt'];
  /** See {@link Conversation.awaitingAdmission}; absent keeps what `existing` holds. */
  awaitingAdmission?: Conversation['awaitingAdmission'];
  /** See {@link Conversation.neutralPlaceholder}; `false` CLEARS it, absent keeps what `existing` holds. */
  neutralPlaceholder?: boolean;
}

/**
 * Builds the conversation row for a group this device has just learnt about.
 *
 * **THIRTEEN PLACES WROTE THIS OBJECT OUT BY HAND, AND THE TYPE HAS TWELVE FIELDS.** Boot restore,
 * server discovery, the Welcome handler's early placeholder, the same handler's finished row, the
 * `onWelcomeProcessed` fallback in `sessionAuth`, group creation, DM creation, the existing-server-DM
 * path, the FCM in-memory merge, three channel builders in `useChannelWorkspaces` and one more in
 * `ChatBackgroundService`. Every one of them agreed on `messages: []` and `mlsStateHex: null`, and
 * disagreed about everything else - which is how a field can be declared, read, and never written.
 *
 * **`conversationType: 'channel'` was never written by anything.** All four channel builders left it
 * undefined, so every reader's `conversationType ?? 'group'` classified a channel as a group. The
 * cost is not cosmetic: the sidebar tile has a `#` branch that could not render, "add members",
 * "rename" and "set an avatar" are each gated on `!== 'group'` with the comment *"DMs and channels
 * cannot be invaded"* - and channels could. The id settles it here, once, for every site.
 *
 * **The site decides the LIFECYCLE and the IDENTITY, and nothing else.** Those are the two things
 * that genuinely differ: a discovery placeholder is `pending` because no Welcome has landed, a
 * created group is `active` because this device built it. Both travel as data. The defaults, the
 * preservation of an existing row and the channel verdict are the same everywhere, so they are
 * written once.
 *
 * An optional is either carried or ABSENT - never written as `undefined`. A reader that defaults
 * `imageMediaId ?? null` and one that checks `'imageMediaId' in convo` must see the same row.
 */
export function buildConversationRow(spec: ConversationRowSpec): Conversation {
  const { id, lifecycle, identity, existing } = spec;
  const isChannel = isChannelConversationId(id);
  const conversationType = isChannel ? 'channel' : (identity.conversationType ?? 'group');
  // `??` WOULD BE WRONG HERE. `imageMediaId: null` is a site SAYING this conversation has no
  // avatar, and `null ?? existing` silently restores the one it was replacing.
  // A DATED PICTURE IS NOT A SITE'S TO REPLACE, as a dated name is not: once an MLS frame stated this
  // group's picture, only a later statement changes it (`groupImage.ts`). A site rebuilding the row
  // from the server's list carries an undated id (null for an encrypted picture), which it beats by
  // definition - so the id, key material and date are kept TOGETHER from `existing`.
  const keepsDatedImage =
    conversationType === 'group' && spec.imageAt === undefined && existing?.imageAt !== undefined;
  const imageMediaId = keepsDatedImage
    ? existing?.imageMediaId
    : spec.imageMediaId !== undefined
      ? spec.imageMediaId
      : existing?.imageMediaId;
  const sameImage = (imageMediaId ?? null) === (existing?.imageMediaId ?? null);
  const imageRef = keepsDatedImage
    ? existing?.imageRef
    : (spec.imageRef ?? (sameImage ? existing?.imageRef : undefined));
  const imageAt =
    conversationType === 'group'
      ? (spec.imageAt ?? (keepsDatedImage || sameImage ? existing?.imageAt : undefined))
      : undefined;
  const lastMessageAt = spec.lastMessageAt ?? existing?.lastMessageAt;
  const serverLastMessageAt = spec.serverLastMessageAt ?? existing?.serverLastMessageAt;
  const hasRealMessage = spec.hasRealMessage ?? existing?.hasRealMessage;
  const readWatermarks = spec.readWatermarks ?? existing?.readWatermarks;
  const serverReadWatermarks = spec.serverReadWatermarks ?? existing?.serverReadWatermarks;
  const historyFloor = spec.historyFloor ?? existing?.historyFloor;
  const startedAt = spec.startedAt ?? existing?.startedAt;
  const admittedAt = spec.admittedAt ?? existing?.admittedAt;
  // A DATED NAME IS NOT A SITE'S TO REPLACE. Once an MLS frame stated this group's name, only a later
  // statement changes it (`groupName.ts`); a site rebuilding the row from the server's list or a
  // placeholder carries an undated name, which it beats by definition. Groups only - a DM's or a
  // channel's name is never dated.
  const keepsDatedName =
    conversationType === 'group' && spec.nameAt === undefined && existing?.nameAt !== undefined;
  const nameAt = conversationType === 'group' ? (spec.nameAt ?? existing?.nameAt) : undefined;
  // The RANK goes with the date it qualifies: from the spec when the spec dates the name, from
  // `existing` when its date is kept.
  const nameRank: NameRank =
    nameAt === undefined
      ? {}
      : nameRankFields({ nameAt, ...(spec.nameAt !== undefined ? spec.nameRank : existing) });
  const name = keepsDatedName && existing ? existing.name : identity.displayName;
  const nameSync = conversationType === 'group' ? (spec.nameSync ?? existing?.nameSync) : undefined;
  const awaitingAdmission = spec.awaitingAdmission ?? existing?.awaitingAdmission;
  const neutralPlaceholder = spec.neutralPlaceholder ?? existing?.neutralPlaceholder === true;
  // A number, or nothing: the seed is written by the STORE MIGRATION (SQLite v20, IndexedDB 14), and a save that
  // states nothing keeps it (`saveConversation`).
  const localReadSeed =
    typeof spec.localReadSeed === 'number' ? spec.localReadSeed : existing?.localReadSeed;
  const directPeerId = identity.directPeerId ?? existing?.directPeerId;

  return {
    id,
    contactName: identity.contactName,
    name,
    messages: existing?.messages ?? [],
    lifecycle,
    mlsStateHex: null,
    unreadCount: existing?.unreadCount ?? 0,
    conversationType,
    ...(directPeerId ? { directPeerId } : {}),
    ...(imageMediaId !== undefined ? { imageMediaId } : {}),
    ...(imageRef ? { imageRef } : {}),
    ...(imageAt !== undefined ? { imageAt } : {}),
    ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
    ...(serverLastMessageAt !== undefined ? { serverLastMessageAt } : {}),
    ...(hasRealMessage !== undefined ? { hasRealMessage } : {}),
    ...(readWatermarks !== undefined ? { readWatermarks } : {}),
    ...(serverReadWatermarks !== undefined ? { serverReadWatermarks } : {}),
    ...(historyFloor !== undefined ? { historyFloor } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(admittedAt !== undefined ? { admittedAt } : {}),
    ...(nameAt !== undefined ? { nameAt } : {}),
    ...nameRank,
    ...(nameSync !== undefined ? { nameSync } : {}),
    ...(typeof localReadSeed === 'number' ? { localReadSeed } : {}),
    ...(awaitingAdmission === true ? { awaitingAdmission } : {}),
    ...(neutralPlaceholder ? { neutralPlaceholder: true as const } : {}),
  };
}

export interface ConversationListPresentation {
  conversationType: 'direct' | 'group' | 'self';
  contactId: string;
  displayName: string;
  /**
   * `false` when `displayName` is only the "unknown user" placeholder because the peer's profile
   * was not in the cache yet.
   *
   * The distinction is not cosmetic. This function is synchronous and the display-name cache is a
   * plain module Map, so warming it re-renders nothing: a row computed on a cold cache keeps the
   * placeholder for as long as the row exists. A consumer that cannot tell the placeholder from a
   * real name therefore has no reason to prefer its own asynchronously resolved value, and shows
   * "unknown user" forever - which is exactly what the whole DM list did after any client-side
   * navigation into `/chat`. Same trap `peekUserDisplayName` documents for persisted text.
   */
  displayNameResolved: boolean;
  /**
   * `true` when the group has no name of its own and `displayName` is the members-first-names label:
   * its avatar then draws member faces (`GroupAvatar`, `unnamed`) rather than the generic icon.
   */
  unnamedGroup?: boolean;
}

/**
 * Resolves sidebar / mini-panel row data from a conversation record.
 * Prefer stored `conversationType` / `directPeerId` - re-parsing `conv.name` alone
 * breaks after MLS reload when `name` is only the peer UUID (no `::` key).
 */
export function resolveConversationListPresentation(
  input: {
    id: string;
    name: string;
    contactName: string;
    conversationType?: ConversationType;
    directPeerId?: string;
    /** Persisted IndexedDB name (often `userId::peerId` for DMs). */
    metaName?: string;
    /** Previously resolved label to keep across reloads. */
    fallbackDisplayName?: string;
    /**
     * When a frame of the group dated its name (`Conversation.nameAt`). REQUIRED, so a caller that
     * forgets it fails to compile (it once dropped a dated name in the header): `null` means the
     * stored name is undated and may be a member's name an older build wrote, never shown.
     */
    nameAt: number | null;
  },
  userId: string
): ConversationListPresentation {
  // "Mes notes" is drawn in the reader's language, never from a name: it has none.
  if (input.conversationType === 'self') {
    return {
      conversationType: 'self',
      // THE ACCOUNT ITSELF, never the group id: a consumer draws this id as a USER (the row's
      // avatar), and the group id asked the profile service for a user that does not exist - one
      // `[DISPLAYNAME] no such user` per load (owner web log `1.8.3`, 55bf2f2e). The sidebar and
      // the pickers already draw "Mes notes" with the reader's own avatar.
      contactId: userId,
      displayName: selfConversationTitle('', userId),
      displayNameResolved: true,
    };
  }
  const metaName = input.metaName?.trim();
  const identity = deriveConversationIdentity(metaName || input.name, userId, input.id);
  const conversationType = input.conversationType ?? identity.conversationType;

  if (conversationType === 'direct') {
    const peerRaw =
      input.directPeerId ??
      identity.directPeerId ??
      (input.contactName && !isCanonicalDirectKey(input.contactName)
        ? input.contactName
        : undefined) ??
      identity.contactName;
    if (!peerRaw?.trim()) {
      // Stale/partial row during route switch or MLS reload - avoid throwing on .toLowerCase().
      return {
        conversationType: 'group',
        contactId: input.id,
        displayName: input.fallbackDisplayName?.trim() || input.name.trim() || 'Discussion',
        displayNameResolved: true,
      };
    }
    const peerId = peerRaw.toLowerCase();

    const rawName = input.name.trim();
    const needsResolve =
      isCanonicalDirectKey(rawName) ||
      !rawName ||
      rawName.toLowerCase() === peerId ||
      isRawId(rawName);

    const fallback =
      input.fallbackDisplayName &&
      !isCanonicalDirectKey(input.fallbackDisplayName) &&
      input.fallbackDisplayName.toLowerCase() !== peerId
        ? input.fallbackDisplayName
        : undefined;

    // `peek` never invents a label, so `known` is the answer only when there really is one.
    const known = needsResolve ? (peekUserDisplayName(peerId) ?? fallback?.trim() ?? '') : rawName;
    return {
      conversationType: 'direct',
      contactId: peerId,
      // Still the placeholder when nothing is known, so consumers that only read `displayName`
      // keep rendering a label rather than a blank row.
      displayName: known || getUserDisplayNameSync(peerId, fallback),
      displayNameResolved: Boolean(known),
    };
  }

  // ONLY STORED NAMES CAN BE STALE: `fallbackDisplayName` is a label already resolved by this code,
  // not a name read off a row, so it is never filtered.
  for (const [candidate, stored] of [
    [input.name, true],
    [input.fallbackDisplayName, false],
    [metaName, true],
  ] as const) {
    const trimmed = candidate?.trim();
    if (
      trimmed &&
      stored &&
      input.nameAt === null &&
      !isChannelConversationId(input.id) &&
      isStaleMemberName(input.id, trimmed)
    ) {
      continue;
    }
    if (trimmed && !isRawId(trimmed) && !isCanonicalDirectKey(trimmed)) {
      return {
        conversationType: 'group',
        contactId: input.id,
        displayName: trimmed,
        displayNameResolved: true,
      };
    }
  }

  // `fb` is the row's STORED name (never the resolved `fallbackDisplayName`), so the stale test applies.
  const fb = input.name.trim();
  // A GROUP WITH NO NAME IS DRAWN BY ITS MEMBERS' FIRST NAMES (owner, 2026-11-17), read from this
  // device's own copy of the tree and its own name cache - nothing is stored or sent, and the label
  // follows who joins and leaves (`groupTreeMembers.ts`). A salon is never unnamed.
  const membersLabel = isChannelConversationId(input.id)
    ? null
    : unnamedGroupLabelOf(input.id, userId);
  return {
    conversationType: 'group',
    contactId: input.id,
    // The last resort, and the ONE place the word is written now that the Welcome handler's early
    // placeholder no longer invents it: a raw id is not a name, and saying "Groupe" is the honest
    // answer while the tree is unread or holds nobody else. Through Paraglide because it reaches a
    // reader's screen - a `.ts` util is not an exemption, it is just where nothing reminds you.
    displayName:
      membersLabel ??
      (fb && !isRawId(fb) && !(input.nameAt === null && isStaleMemberName(input.id, fb))
        ? fb
        : m.conversation_unnamed_group()),
    displayNameResolved: true,
    // TRUE WHETHER OR NOT THE TREE IS READ YET: the flag says "this group has no name of its own",
    // never "its label already exists" - a row built before the read (a held list, a search hit)
    // would otherwise keep the generic icon until the next rebuild. `GroupAvatar` derives the faces
    // reactively and draws the icon while there are none.
    unnamedGroup: !isChannelConversationId(input.id),
  };
}

/**
 * The account ids the conversation list will draw a face and a name for: the peer of every direct
 * row and the reader's own (the Notes row). Taken through {@link resolveConversationListPresentation},
 * the function the sidebar draws its tiles with, so the two cannot name different people.
 *
 * BEST EFFORT, NOT A PROMISE: a direct row with no `directPeerId` yet (a legacy row awaiting the DM
 * repair below) is derived from its name when that is enough, and otherwise still asks for itself
 * once the repair has named its peer. Whoever is missed here costs the request it would have cost.
 */
export function directPeerIdsOf(rows: Iterable<Conversation>, userId: string): string[] {
  const ids = new Set<string>();
  for (const convo of rows) {
    // A group's presentation reads its member tree for a label: not worth it for a row that names
    // nobody here.
    if (convo.conversationType === 'group' || isChannelConversationId(convo.id)) continue;
    const { conversationType, contactId } = resolveConversationListPresentation(
      {
        id: convo.id,
        name: convo.name,
        contactName: convo.contactName,
        conversationType: convo.conversationType,
        directPeerId: convo.directPeerId,
        nameAt: convo.nameAt ?? null,
      },
      userId
    );
    if (conversationType === 'direct' || conversationType === 'self') ids.add(contactId);
  }
  return [...ids];
}

// ---------- De-duplication ----------

/**
 * Moves every stored message of conversation `fromId` it can open onto `toId`.
 *
 * THE ONE MOVE OF A DUPLICATE 1:1's ROWS, used by the boot-time merge
 * ({@link mergeDirectConversationDuplicates}) and by a Welcome that re-keys a held DM onto the group
 * just joined (`upsertConversation`). The Welcome used to move only the messages ON SCREEN: a
 * conversation restored as a stub (phase 1 of {@link loadExistingConversations}, its page not yet
 * read) carried none, so nothing moved and its rows stayed stored under the group the peer had
 * already merged away - every scoped read of the joined group then met them as rows of another
 * conversation, until the next boot's merge (2026-11-12, dev web).
 *
 * AN EXPLICIT MOVE (`moveMessages`): a stored message is keyed by `(conversation, id)`, so moving a
 * row is deleting its old key and writing its new one - in ONE atomic step, the ciphertext and every
 * field (proofs, reactions, a tombstone) carried as stored. A write never moves a row, and the scoped
 * compare-and-set (`mergeMessages`) never changes one's conversation. A row `toId` already holds
 * under the same id (a bundle or a replayed copy of the joined group stored first) is the same
 * message: `fromId`'s copy is UNITED onto it - its tombstone, edit, proofs and reactions kept - and
 * then removed (`messageMove.ts`). A row this device cannot open is not moved and is counted in
 * `left`.
 *
 * THE MUTATIONS WAITING UNDER `fromId` GO WITH ITS ROWS. A deletion, edit or reaction kept under
 * `fromId` (`pendingMutations`, its message not there yet) waits for a message that will now arrive
 * under `toId`; left behind, nothing would ever settle it. Each entry this device opens is kept again
 * under `toId` (its tags are per conversation) and removed from `fromId`; the caller settles the
 * carried ids against what `toId` holds (`settlePendingFor`), as for the moved rows.
 *
 * WHAT IT DOES NOT CARRY, STATED AS IT IS: from the read to the write, a deletion (or edit) of one of
 * `fromId`'s messages handled by its group is written over by the body read here; and `fromId`'s read
 * watermarks stay with it. Both callers run it while `fromId` is out of the reactive map, so no shown
 * path writes to it.
 *
 * THE OUTBOX ENTRIES QUEUED FOR `fromId` MOVE TOO, but not here: this announces the re-key
 * ({@link announceGroupRekeyed}) and the outbox, whose LEADER tab alone may move entries, makes the
 * atomic storage move ({@link IStorage.moveOutboxEntries}: `conversationId` rewritten, the held clock
 * cleared, order kept) and what follows it (a reel take's sends, the native mirror, the flush); a
 * follower tab records the owed re-key and hands the move to the leader. NOTHING HERE WAITS ON A SEND
 * LANE - this runs inside the inbound drain (the Welcome) and at the restore, which a lane's first
 * step waits for, and the lane re-validates its entry against the store before it sends.
 * Redone from durable state: the owed re-key (`owedRekeys.ts`) outlives a failure, and the next flush
 * of the leader repeats the move.
 *
 * @returns the ids of the rows now under `toId` (moved, or already held there), how many rows stayed
 *   under `fromId` because they did not open, the message ids of the waiting mutations carried to
 *   `toId`, and `outbox`: how the entries' move ended ({@link RekeyOutcome}) - a caller about to
 *   DELETE `fromId` must keep it unless it is `followed`
 */
export async function moveDirectConversationRows(
  fromId: string,
  toId: string,
  storage: IStorage,
  deviceKeyB64: string
): Promise<{ moved: string[]; left: number; carried: string[]; outbox: RekeyOutcome }> {
  // Only the rows this device opens move: one it cannot open stays, counted in `left`.
  const source = await storage.getMessages(fromId, deviceKeyB64);
  const move = await storage.moveMessages(
    fromId,
    toId,
    source.map((m) => m.id),
    deviceKeyB64
  );
  const left = await storage.countMessages(fromId);
  const carried = await carryPendingMutations(fromId, toId, storage, deviceKeyB64);
  const outbox = await announceGroupRekeyed(fromId, toId);
  logRekeyOutcome(fromId, toId, outbox);
  return { moved: [...move.moved, ...move.alreadyThere], left, carried, outbox };
}

/** One line saying, truthfully, how the queued entries' follow of a re-key ended. */
function logRekeyOutcome(fromId: string, toId: string, outcome: RekeyOutcome): void {
  if (outcome === 'followed') return;
  const pair = `${fromId.slice(0, 8)}... -> ${toId.slice(0, 8)}...`;
  const says: Record<Exclude<RekeyOutcome, 'followed'>, string> = {
    forwarded:
      'this tab does not lead the outbox - the leader tab moves the entries (owed, durable)',
    'storage-failed':
      'the queued entries were NOT moved (the storage refused) - they stay under the old group, owed for the next flush',
    'follow-failed':
      "the queued entries MOVED but a take's sends or the mirror did not follow - owed for the next flush",
    unfollowed: 'no outbox is registered in this page - the queued entries were not moved',
  };
  const line = `[DM_MOVE] ${pair}: ${says[outcome]}`;
  if (outcome === 'forwarded') console.log(line);
  else console.error(line);
}

/**
 * Keeps every mutation waiting under `fromId` again under `toId`, then removes it from `fromId` - in
 * that order, so a failure between the two leaves a copy, never nothing (settling twice changes
 * nothing). Best-effort like the rest of the move: a failure is said and the entries stay where they
 * were. Returns the message ids carried.
 */
async function carryPendingMutations(
  fromId: string,
  toId: string,
  storage: IStorage,
  deviceKeyB64: string
): Promise<string[]> {
  try {
    const { entries } = await storage.getPendingMutationsOf(fromId, deviceKeyB64);
    if (entries.length === 0) return [];
    for (const entry of entries) {
      await storage.putPendingMutation(
        { ...entry, conversationId: toId },
        PENDING_MUTATION_LIMITS,
        deviceKeyB64
      );
    }
    await storage.deletePendingMutations(entries, deviceKeyB64);
    console.log(
      `[DM_MOVE] ${entries.length} mutation(s) waiting under ${fromId.slice(0, 8)}... carried to ${toId.slice(0, 8)}...`
    );
    return [...new Set(entries.map((e) => e.messageId))];
  } catch (e) {
    console.error(
      `[DM_MOVE] the mutations waiting under ${fromId.slice(0, 8)}... were NOT carried to ${toId.slice(0, 8)}... - they stay there:`,
      e
    );
    return [];
  }
}

/**
 * Whether group `a` ranks before group `b` in a crossed 1:1 pair: the lower id.
 *
 * The one fact every device of both people holds identically about two groups (design note in
 * [history-reconciliation](../../../../../docs/wiki/protocols/history-reconciliation.md#a-crossed-11-pair-the-lower-id-is-never-deleted-2026-11-12)).
 * It decides which group the boot merge may NEVER delete, not which one a device keeps.
 */
export function isPreferredDirectGroup(a: string, b: string): boolean {
  return a.toLowerCase() < b.toLowerCase();
}

/**
 * What the boot merge does with a crossed 1:1 pair (two or more DM groups for the same peer).
 *
 * `fold`: every other group moves into `survivor` and is deleted. `hold`: nothing is decided, every
 * row and every group stays.
 */
export type CrossedPairDecision =
  | { action: 'fold'; survivor: ConversationMeta }
  | { action: 'hold'; recent: ConversationMeta; lowest: ConversationMeta };

/**
 * Decides a crossed 1:1 pair: fold ONLY when this device's recency keeps the LOWEST group id.
 *
 * The rule kept from before is recency - the newest `updatedAt` - which is what a Welcome re-key
 * agrees with and what a 1.6.6-1.6.10 peer still runs. Recency is local, so two peers could each
 * keep a different group and delete the other's choice on the server: both groups gone. Restricting
 * the delete to groups that rank AFTER the one kept means the lowest id is never deleted by a client
 * running this rule, so two such clients can no longer lose both. A tie counts as keeping the lowest
 * id: a row re-keyed by a Welcome carries its old row's `updatedAt`, and the lower id is the one
 * answer both sides of a tie compute alike.
 *
 * When recency keeps a HIGHER id, nothing is decided: both rows and both groups stay, so every
 * frame of a held group still has a row to land on. The cost is a second row for the same person,
 * until a message in the lower group makes it the more recent (owner, 2026-11-12: accepted).
 */
export function decideCrossedPair(metas: readonly ConversationMeta[]): CrossedPairDecision {
  const lowest = metas.reduce((a, b) => (isPreferredDirectGroup(b.id, a.id) ? b : a));
  const recent = metas.reduce((a, b) =>
    b.updatedAt > a.updatedAt || (b.updatedAt === a.updatedAt && isPreferredDirectGroup(b.id, a.id))
      ? b
      : a
  );
  return recent.id === lowest.id
    ? { action: 'fold', survivor: lowest }
    : { action: 'hold', recent, lowest };
}

/**
 * The held-back pairs already reported this session, so a restore - which runs several times per
 * session - says each one once. Keyed by account and pair, so a switch of account reports again.
 */
const reportedHeldPairs = new Set<string>();

/** The rows already reported as no fold candidate this session, said once each, as {@link reportedHeldPairs}. */
const reportedNonCandidates = new Set<string>();

/**
 * What the server's list says each group of `userId` is: `'direct'` for a 1:1 (`isGroup: false`, not
 * "Mes notes"), `'group'` for anything else it lists - or `null` when the list did not answer. A fold's
 * server delete is gated on `'direct'` ONLY: an allowlist, so a row the list does not name (an empty
 * answer, a membership read mid-change) is never deleted on a guess.
 */
async function serverKindsOf(
  mlsService: Pick<IMlsService, 'getUserGroups'>,
  userId: string,
  pairCount: number,
  log: (msg: string) => void
): Promise<ReadonlyMap<string, 'direct' | 'group'> | null> {
  try {
    const rows = await mlsService.getUserGroups(userId);
    return new Map(
      rows.map((r) => [
        r.groupId,
        r.isGroup === false && r.kind !== 'self' ? ('direct' as const) : ('group' as const),
      ])
    );
  } catch (e) {
    log(
      `[DM_MERGE] ${pairCount} candidate pair(s) held this boot - the server's list did not answer, and a fold deletes a group the server must confirm is a 1:1: ${String(e).slice(0, 120)}`
    );
    return null;
  }
}

/**
 * Folds every crossed 1:1 pair this device may fold ({@link decideCrossedPair}) into one
 * conversation, and normalises direct-conversation names to `"userId::peer"` for consistent future
 * detection.
 *
 * A fold moves each other group's rows into the survivor ({@link moveDirectConversationRows}), then
 * deletes that group ON THE SERVER, then its row locally. In that order so that a group whose
 * server delete was refused or got no answer keeps its row: the server still routes its frames
 * here, and a frame for a held group with no row is refused `absent-conversation` until something
 * creates one - which discovery never does for a second DM of a loaded peer. The next boot retries
 * the fold, which moves nothing more and deletes again. A delete the server answers `already-gone`
 * (the 403 `NOT_A_MEMBER` every delete after the first receives, since the tombstone purges every
 * seat) routes nothing any more, so the row goes locally too.
 *
 * Returns the deduplicated, normalised list of `ConversationMeta` objects.
 */
export async function mergeDirectConversationDuplicates(
  convMetas: ConversationMeta[],
  userId: string,
  deviceKeyB64: string,
  storage: IStorage,
  log: (msg: string) => void,
  mlsService: Pick<
    IMlsService,
    | 'deleteGroupOnServer'
    | 'getUserGroups'
    | 'getGroupMemberIdentities'
    | 'getConversationKind'
    | 'getLocalGroups'
  >
): Promise<ConversationMeta[]> {
  const directByPeer = directRowsByPeer(convMetas, userId);

  // A FOLD DELETES A GROUP ON THE SERVER, SO IT IS GATED ON THE SERVER'S OWN WORD THAT IT IS A 1:1.
  // The candidates above are read off a stored NAME, and a group an older build typed `direct` from a
  // push is stored `self::sender` - the same name as the real 1:1 with that sender (owner, iOS
  // `1.8.5`, 2026-12-03). Asked only when a pair exists; only a row the list names a 1:1 may fold,
  // and no answer folds nothing this boot.
  const pairs = [...directByPeer.entries()].filter(([, metas]) => metas.length > 1);
  const serverKinds =
    pairs.length > 0 ? await serverKindsOf(mlsService, userId, pairs.length, log) : null;

  // NO LOCAL GROUP LIST, NO FOLD: an empty answer (state not loaded yet at boot) makes every candidate
  // look unheld, and a fold decided without any tree is the one this rule exists to refuse.
  const localGroupsLoaded = serverKinds ? mlsService.getLocalGroups().length > 0 : false;
  if (serverKinds && !localGroupsLoaded) {
    const emptyKey = `${userId.toLowerCase()}|no-local-groups`;
    if (!reportedNonCandidates.has(emptyKey)) {
      reportedNonCandidates.add(emptyKey);
      log(
        `[DM_MERGE] ${pairs.length} candidate pair(s) held this boot - this device lists no local group state yet, and a fold needs each candidate's tree`
      );
    }
  }

  const mergedAway = new Set<string>();
  for (const [pairPeer, candidates] of localGroupsLoaded ? pairs : []) {
    const serverDirect = candidates.filter((m) => serverKinds!.get(m.id) === 'direct');
    // THE TREE IS THE SECOND WITNESS (review of #5363): the server's list and a stored name are the
    // same server's word, so a fold - which moves rows and deletes a group on the server - also
    // requires each HELD candidate's own MLS tree to be this account plus THIS peer. A tree that is
    // not confirmed (third-party, incomplete, unreadable) keeps its row out of the fold.
    const metas: ConversationMeta[] = [];
    for (const m of serverDirect) {
      // A candidate this device does NOT hold has no tree to witness it, so it is NEVER a fold
      // candidate (review of #5363, round 6): as a survivor it would take the real 1:1's rows and
      // delete the real 1:1 on the server, on the server's word alone. It keeps its row.
      if (!holdsGroupState(mlsService, m.id)) {
        const unheldKey = `${userId.toLowerCase()}|${m.id}|unheld`;
        if (!reportedNonCandidates.has(unheldKey)) {
          reportedNonCandidates.add(unheldKey);
          log(
            `[DM_MERGE] ${m.id.slice(0, 8)}... is listed as a 1:1 with ${pairPeer.slice(0, 8)}... but this device holds no state for it - no tree to confirm the peer, not a fold candidate`
          );
        }
        continue;
      }
      const verdict = await directTreeVerdict(mlsService, m.id, userId);
      if (verdict.state === 'confirmed' && verdict.peer === pairPeer) {
        metas.push(m);
      } else {
        const treeKey = `${userId.toLowerCase()}|${m.id}|tree|${verdict.state}`;
        if (!reportedNonCandidates.has(treeKey)) {
          reportedNonCandidates.add(treeKey);
          log(
            `[DM_MERGE] ${m.id.slice(0, 8)}... is listed as a 1:1 with ${pairPeer.slice(0, 8)}... but its tree does not confirm that peer (${verdict.state}) - not a fold candidate`
          );
        }
      }
    }
    for (const m of candidates) {
      const kind = serverKinds!.get(m.id);
      const reportKey = `${userId.toLowerCase()}|${m.id}`;
      if (kind === 'direct' || reportedNonCandidates.has(reportKey)) continue;
      reportedNonCandidates.add(reportKey);
      log(
        kind === 'group'
          ? `[DM_MERGE] ${m.id.slice(0, 8)}... is stored as a 1:1 but the server lists it as a group - not a fold candidate (discovery re-types it)`
          : `[DM_MERGE] ${m.id.slice(0, 8)}... is stored as a 1:1 but the server's list does not name it - not a fold candidate until it does`
      );
    }
    if (metas.length < 2) continue;
    const decision = decideCrossedPair(metas);
    if (decision.action === 'hold') {
      const pairKey = `${userId.toLowerCase()}|${metas
        .map((m) => m.id)
        .sort()
        .join('|')}`;
      if (!reportedHeldPairs.has(pairKey)) {
        reportedHeldPairs.add(pairKey);
        log(
          `[DM_MERGE] ${metas.length} DM groups for one peer kept as they are: the most recent here (${decision.recent.id.slice(0, 8)}...) is not the lowest id (${decision.lowest.id.slice(0, 8)}...), which is the only one this device may fold into`
        );
      }
      continue;
    }
    const survivor = decision.survivor;
    for (const loser of metas) {
      if (loser.id === survivor.id) continue;
      const pair = `${loser.id.slice(0, 8)}... -> ${survivor.id.slice(0, 8)}...`;
      try {
        // The move and its window: {@link moveDirectConversationRows} takes the loser's rows AND the
        // mutations waiting under it to the survivor. One landing after that carry, handled by the
        // loser's group, finds no row there, is kept under the loser, and `deleteConversation`
        // below removes it; this boot-time merge runs once per loser, before its conversation is
        // shown.
        const { moved, left, carried, outbox } = await moveDirectConversationRows(
          loser.id,
          survivor.id,
          storage,
          deviceKeyB64
        );
        // Nothing is shown yet at boot: what waits for the moved rows - carried with them, or kept
        // under the survivor already - settles against the store alone.
        const lookFor = [...new Set([...moved, ...carried])];
        if (lookFor.length > 0) {
          await settlePendingFor(
            {
              storage,
              deviceKey: () => deviceKeyB64,
              conversations: new Map(),
              messageReactions: new ReactionsByConversation(),
              log,
            },
            survivor.id,
            lookFor
          );
        }
        if (left > 0) {
          log(
            `[DM_MERGE] ${left} row(s) of ${loser.id.slice(0, 8)}... do not open with this device's key - deleted with the duplicate, as they could never be shown`
          );
        }
        // THE LOSER IS NEVER DELETED WHILE ENTRIES MAY STILL BE QUEUED FOR IT: the server delete and
        // the row's removal end its group for good, and a message the member wrote there would be lost
        // with it. The rows and entries that did move stay moved; the next boot redoes the rest.
        if (outbox !== 'followed') {
          log(
            `[DM_MERGE] ${pair} ${moved.length} row(s) moved, the duplicate KEPT: its queued messages are not all moved (${outbox}) - the next boot retries`
          );
          continue;
        }
        let serverAnswer = 'deleted on the server';
        try {
          await mlsService.deleteGroupOnServer(loser.id);
        } catch (e) {
          // THE SERVER'S 403 `NOT_A_MEMBER` IS AN ANSWER, AND IT IS THE END STATE: the delete's
          // tombstone purges every seat, so every delete after the first - the peer's, this user's
          // other device, this device killed between the two deletes - is answered it. Keeping the
          // row for it would keep a dead group's row for ever and retry on every boot. Only a
          // refusal or no answer at all keeps the row ({@link classifyExitFailure}).
          if (classifyExitFailure(e) !== 'already-gone') {
            logBestEffortGroupDeleteFailure(loser.id, e, 'merged duplicate 1:1');
            log(
              `[DM_MERGE] ${pair} ${moved.length} row(s) moved, the row KEPT: the server delete failed and its frames still need a row - the next boot retries`
            );
            continue;
          }
          serverAnswer = 'the server had already deleted it';
        }
        await storage.deleteConversation(loser.id);
        recordRekey(loser.id);
        // And rows held under the loser's key this page are routed by this FACT (review of #4054).
        recordConversationMove(loser.id, survivor.id);
        mergedAway.add(loser.id);
        log(`[DM_MERGE] ${pair} merged, ${moved.length} row(s) moved, ${serverAnswer}`);
      } catch (error) {
        log(`[DM_MERGE] ${pair} merge error - the next boot retries it: ${String(error)}`);
      }
    }
  }

  if (mergedAway.size === 0) return convMetas;
  const merged = convMetas.filter((meta) => !mergedAway.has(meta.id));

  // Normalize direct-conversation names for future consistent detection.
  const normalizedMetas: ConversationMeta[] = [];
  for (const meta of merged) {
    const identity = deriveConversationIdentity(meta.name, userId, meta.id);
    if (identity.conversationType !== 'direct' || !identity.directPeerId) {
      normalizedMetas.push(meta);
      continue;
    }
    const normalizedDirectName = `${userId.toLowerCase()}::${identity.directPeerId.toLowerCase()}`;
    if (meta.name === normalizedDirectName) {
      normalizedMetas.push(meta);
      continue;
    }
    try {
      const updatedMeta = { ...meta, name: normalizedDirectName };
      await storage.saveConversation(updatedMeta);
      normalizedMetas.push(updatedMeta);
    } catch (e) {
      log(`[WARN] Direct-conversation normalization failed ${meta.id}: ${String(e)}`);
      normalizedMetas.push(meta);
    }
  }

  return normalizedMetas;
}

// ---------- Full conversation load ----------

/** All dependencies required by `loadExistingConversations`. */
export interface LoadConversationsContext {
  userId: string;
  deviceKeyB64: string;
  storage: IStorage;
  mlsService: IMlsService;
  /** Reactive map populated by the load: rebuilt by the local half, merged into by the network half. */
  conversations: SvelteMap<string, Conversation>;
  /** Shared reactions map, updated while loading messages. */
  messageReactions: ReactionsByConversation;
  archivedConversationIds: string[];
  historyBaseUrl: string;
  log: (msg: string) => void;
  /** Called when the archived-ID set is pruned to remove stale entries. */
  onArchivedIdsChange: (ids: string[]) => void;
  /**
   * The one conversation whose in-memory page survives the rebuild's prune of non-salon rows - the notification
   * landing's target, drawn from the local store before the session was up. Null keeps none.
   */
  preserveMessagesOf?: string | null;
  /**
   * Receives the conversations whose archive replay this pass SKIPPED because the server got no
   * answer and the link is known down. The restore runs only at boot and on a Welcome, so without
   * an owner these archives would wait for the conversation's next open - days, on a phone, against
   * a mailbox that keeps 14. The owner replays them on the next reconnect (`useConversations`).
   */
  onArchiveReplaysSkipped?: (conversationIds: string[]) => void;
  /**
   * False once the session that asked the load has ended (its restore generation was retired). The
   * load re-reads it before every write that follows an await, so a late load writes nothing.
   * Absent: always current.
   */
  isCurrent?: () => boolean;
}

/**
 * The row a stored conversation is restored as, before any of its messages are read.
 *
 * Shared by the startup restore's Phase 1 and the notification landing's local preview, so the
 * conversation drawn before the session is up is the row the restore then rebuilds - one
 * derivation, never two that could disagree about its name or its type.
 *
 * @param prev what the map already held for this id (UI fields kept across a reload), if anything
 */
export function restoredConversationRow(
  meta: ConversationMeta,
  userId: string,
  prev?: Pick<
    Conversation,
    'name' | 'imageMediaId' | 'imageRef' | 'imageAt' | 'conversationType' | 'directPeerId'
  >
): Conversation {
  // "MES NOTES" IS READ FROM ITS ROW, NEVER FROM ITS NAME: it has none, and a legacy 1:1 with a
  // malformed self-only name would parse the same way.
  if (meta.kind === 'self') {
    return buildConversationRow({
      id: meta.id,
      lifecycle: meta.lifecycle,
      identity: selfConversationIdentity(),
      imageMediaId: null,
      lastMessageAt: meta.updatedAt,
      readWatermarks: meta.readWatermarks,
      serverReadWatermarks: meta.serverReadWatermarks,
      historyFloor: meta.historyFloor,
      startedAt: meta.startedAt,
      admittedAt: meta.admittedAt,
      serverLastMessageAt: meta.serverLastMessageAt,
      hasRealMessage: meta.hasRealMessage ?? true,
      localReadSeed: meta.localReadSeed,
    });
  }
  const identity = deriveConversationIdentity(meta.name, userId, meta.id);
  const resolvedName =
    prev?.name &&
    prev.name.trim() &&
    prev.name !== identity.displayName &&
    identity.conversationType === 'group'
      ? prev.name
      : identity.conversationType === 'direct' && identity.directPeerId
        ? identity.directPeerId
        : identity.displayName;
  return buildConversationRow({
    id: meta.id,
    lifecycle: meta.lifecycle,
    identity: {
      conversationType: prev?.conversationType ?? identity.conversationType,
      contactName:
        identity.conversationType === 'direct' && identity.directPeerId
          ? identity.directPeerId
          : identity.contactName,
      displayName: resolvedName,
      directPeerId: prev?.directPeerId ?? identity.directPeerId,
    },
    // The id, its key material and its date come from ONE side: the live row when it holds a picture
    // (it may be newer than the store's), the stored row otherwise.
    ...(prev?.imageMediaId
      ? { imageMediaId: prev.imageMediaId, imageRef: prev.imageRef, imageAt: prev.imageAt }
      : {
          imageMediaId: meta.imageMediaId ?? null,
          imageRef: meta.imageRef,
          imageAt: meta.imageAt,
        }),
    // Seed from DB so the sidebar can sort before messages are loaded.
    lastMessageAt: meta.updatedAt,
    // The conversation-level state, restored from the row it was written to. This seed is the
    // mirror of `toConversationMeta` and has to carry everything that projection writes: a field
    // persisted but never read back is worse than one that was never stored, because the write
    // succeeds and the value is silently absent for the rest of the session - the unread recount
    // below would then count messages this user has already read on another device.
    readWatermarks: meta.readWatermarks,
    serverReadWatermarks: meta.serverReadWatermarks,
    historyFloor: meta.historyFloor,
    startedAt: meta.startedAt,
    admittedAt: meta.admittedAt,
    serverLastMessageAt: meta.serverLastMessageAt,
    hasRealMessage: meta.hasRealMessage ?? true,
    nameAt: meta.nameAt,
    nameRank: nameRankFields(meta),
    nameSync: meta.nameSync,
    localReadSeed: meta.localReadSeed,
    awaitingAdmission: meta.awaitingAdmission,
    neutralPlaceholder: meta.neutralPlaceholder === true,
  });
}

/**
 * The list presentation of a STORED row (no live map yet), through the SAME derivation the live
 * rows take: {@link restoredConversationRow} reads `kind` before any name parsing, then
 * {@link resolveConversationListPresentation} draws it. A surface that parsed `meta.name` itself
 * typed "Mes notes" as a group and drew it with a group id and group initials, never the account's
 * own photo (owner, 2026-12-01, home "Discussions" widget).
 */
export function resolveStoredConversationPresentation(
  meta: ConversationMeta,
  userId: string
): ConversationListPresentation {
  const row = restoredConversationRow(meta, userId);
  return resolveConversationListPresentation(
    {
      id: row.id,
      name: row.name,
      contactName: row.contactName,
      conversationType: row.conversationType,
      directPeerId: row.directPeerId,
      metaName: meta.name,
      nameAt: meta.nameAt ?? null,
    },
    userId
  );
}

/**
 * THE UNREAD COUNT A LOAD ASSIGNS to a DM or group row: derived from the saved read point over the
 * messages the row holds ({@link derivedUnreadCount}), never from what arrived in this session.
 *
 * `unreadCount` is not persisted; the read marks are. Counting "not held before this replay" lost a
 * message stored by an earlier session (a push stored at a resume, then the process died): the next
 * cold start found it held, counted 0, and the badge was gone with nothing read (owner, Android
 * 1.6.9, 2026-11-11). The marks are what says "read", so they are all the count is taken from.
 *
 * Over the rows HELD - the stored page (`INITIAL_MESSAGES_PAGE`) merged with what arrived live -
 * so a conversation with more unread messages than one page counts one page's worth: a lower bound,
 * over the rows the open thread first draws. See chat.md, "A DM's unread count is derived from
 * its read point at every load (2026-11-11)".
 *
 * A ROW THAT IS NOT `active` DERIVES 0: a removed or pending conversation can take no read mark
 * (the receipt effect refuses it), so nothing could ever clear a badge given to it.
 */
function bootUnreadCount(
  id: string,
  convo: Pick<
    Conversation,
    'messages' | 'readWatermarks' | 'serverReadWatermarks' | 'localReadSeed' | 'lifecycle'
  >,
  userId: string
): {
  count: number;
  /** How many messages the row held when it was counted (said by the census, once per row). */
  held: number;
  source: ReturnType<typeof countingReadPoint>['source'];
  inactive?: true;
} {
  if (convo.lifecycle !== 'active') {
    // NO LINE PER ROW: it was said twice per removed conversation on every boot (stored page, then
    // replay). The decision is counted into the ONE census line (`inactive`) by its caller.
    return { count: 0, held: convo.messages.length, source: 'none', inactive: true };
  }
  const userNorm = userId.toLowerCase();
  const point = countingReadPoint(convo, userNorm);
  const count = derivedUnreadCount(convo, userNorm);
  // NO LINE HERE: this runs twice per row (stored page, then replay), so a line here was said twice.
  // The per-row debug line is said ONCE, by the census loop, over the count the badge keeps.
  return { count, held: convo.messages.length, source: point.source };
}

/**
 * What the LOCAL half of the load ({@link loadLocalConversations}) leaves for its network half
 * ({@link loadNetworkConversations}), which depends on it as DATA, never as a race that heals.
 */
export interface LocalLoadResult {
  /** The ids this pass gave a stub AND a stored page: the network half does not read them again first. */
  seeded: Set<string>;
  /** Direct rows sharing a peer, NOT written: the fold needs the MLS tree (design 2.3). */
  heldBack: Set<string>;
  /** Each row's LAST derived unread count, by id; the census line is summed from it after phase 2. */
  published: Map<string, ReturnType<typeof bootUnreadCount>>;
}

/** What the local half reads: no `mlsService`, no server, by type. */
export type LocalLoadContext = Pick<
  LoadConversationsContext,
  | 'userId'
  | 'deviceKeyB64'
  | 'storage'
  | 'conversations'
  | 'messageReactions'
  | 'log'
  | 'preserveMessagesOf'
  | 'isCurrent'
>;

/** The two halves' shared knobs, beside {@link LoadConversationsContext}. */
export interface LocalLoadOptions {
  /**
   * Awaited BEFORE the store is read or anything written: the notification landing's preview, so it
   * lands before the map is rebuilt (`landingPreviewOrder.test.ts`). Never rejects.
   */
  after?: Promise<void> | null;
}

/**
 * The direct rows of one peer, by peer id: the rows a crossed-pair fold may act on. A TOMBSTONE IS NOT
 * A CANDIDATE ({@link canRepresentThePeer}); only rows with a derivable peer are listed.
 */
function directRowsByPeer(
  convMetas: readonly ConversationMeta[],
  userId: string
): Map<string, ConversationMeta[]> {
  const directByPeer = new Map<string, ConversationMeta[]>();
  for (const meta of convMetas) {
    // A TOMBSTONE IS NOT A CANDIDATE - {@link canRepresentThePeer}. Left in, it competes for the
    // survivor, and the other row is deleted locally AND on the server: a conversation the user
    // has just started, destroyed for both parties by the reconciler.
    if (!canRepresentThePeer(meta)) continue;
    const identity = deriveConversationIdentity(meta.name, userId, meta.id);
    if (identity.conversationType !== 'direct' || !identity.directPeerId) continue;
    const peer = identity.directPeerId.toLowerCase();
    const list = directByPeer.get(peer) ?? [];
    list.push(meta);
    directByPeer.set(peer, list);
  }
  return directByPeer;
}

/**
 * The ids the local phase must NOT write: every direct row that shares its peer with another. The fold
 * needs the MLS tree to rule on the pair, so the list shows one row or none for that peer - never two -
 * until the network phase has ruled. A hold-back hides nothing for good: {@link loadNetworkConversations}
 * writes every row the fold returns, and a held-back id already on the map is kept by the prune.
 */
function foldCandidateIds(convMetas: readonly ConversationMeta[], userId: string): Set<string> {
  const held = new Set<string>();
  for (const metas of directRowsByPeer(convMetas, userId).values()) {
    if (metas.length > 1) for (const meta of metas) held.add(meta.id);
  }
  return held;
}

/** True when a message holds the same value in every field (dates by instant, objects by content). */
function sameMessage(a: ChatMessage, b: ChatMessage): boolean {
  if (a === b) return true;
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const x = left[key];
    const y = right[key];
    if (Object.is(x, y)) continue;
    if (x instanceof Date && y instanceof Date && x.getTime() === y.getTime()) continue;
    if (
      typeof x === 'object' &&
      typeof y === 'object' &&
      x !== null &&
      y !== null &&
      !(x instanceof Date) &&
      JSON.stringify(x) === JSON.stringify(y)
    ) {
      continue;
    }
    return false;
  }
  return true;
}

/** True when two message lists hold the same messages in the same order, field for field. */
function messagesUnchanged(before: readonly ChatMessage[], after: readonly ChatMessage[]): boolean {
  return before.length === after.length && before.every((m, i) => sameMessage(m, after[i]));
}

/** One conversation's newest stored page, decrypted and mapped (no MLS, WebCrypto only). */
function readStoredPageOf(
  ctx: Pick<LoadConversationsContext, 'storage' | 'deviceKeyB64' | 'userId'>,
  id: string,
  meter?: HistoryReplayMeter
) {
  const read = async () =>
    retroactivelyResolveHexIds(
      mapStoredMessagesToChatMessages(
        await ctx.storage.getMessagesPage(id, ctx.deviceKeyB64, INITIAL_MESSAGES_PAGE),
        ctx.userId
      ),
      ctx.storage,
      id,
      ctx.deviceKeyB64
    );
  return meter ? meter.time('stored', read, id) : read();
}

/**
 * Assigns a row its derived unread count. FIRST as soon as its stored page is read - before its replay,
 * so a badge never waits for the network (a slow link held it for the whole replay) - and again
 * after the replay over what it added. The count is derived from the marks and the rows held,
 * and rows are only ever added, so the second call raises it for what the replay brought and
 * lowers it only for a mark the replay brought.
 */
function publishBootCountOf(
  ctx: Pick<LoadConversationsContext, 'conversations' | 'userId'>,
  published: Map<string, ReturnType<typeof bootUnreadCount>>,
  id: string,
  when: 'stored page' | 'replay' | 'failed load'
): void {
  const row = ctx.conversations.get(id);
  if (!row) {
    console.debug(
      `[RESTORE] ${id.slice(0, 8)} left the conversation map before its count (${when}) - nothing to publish`
    );
    return;
  }
  const derived = bootUnreadCount(id, row, ctx.userId);
  // THE CONVERSATION BEING READ BEFORE ANY SERVER TIME: its mark could not move, so the marks
  // held still say "unread" - counting from them would put the badge back on a thread the reader
  // has open. It stays at its in-memory count until the clock arrives and the mark lands.
  if (readHeldForServerTime(ctx.userId, id)) {
    console.debug(
      `[RESTORE] ${id.slice(0, 8)} is being read with no server time yet - badge kept at ${row.unreadCount ?? 0} (${when}), derived ${derived.count} not applied`
    );
    published.set(id, { ...derived, count: row.unreadCount ?? 0 });
    return;
  }
  published.set(id, derived);
  if ((row.unreadCount ?? 0) !== derived.count) {
    ctx.conversations.set(id, { ...row, unreadCount: derived.count });
  }
}

/**
 * The LOCAL half of the startup load: the store read, the row stubs and each row's stored page. It makes
 * NO network call and NO `mlsService` call (design
 * [local-ready-boot-design](../../../../../docs/wiki/frontend/local-ready-boot-design.md) 2.3), so the
 * list may draw from it at `localReady`, before MLS is ready.
 *
 * - It AWAITS `opts.after` first (the landing preview), so the preview lands before the map is rebuilt.
 * - It HOLDS BACK the fold candidates ({@link foldCandidateIds}): their rows are written by the network
 *   half once the fold has ruled. A held-back id already on the map joins `kept`, never the prune.
 * - It writes the map ONCE per session and never clears it, and only while `ctx.isCurrent()`: a load
 *   that resolves after its session ended writes nothing (it would draw the previous account's rows
 *   into the next). Returns `null` then.
 */
export async function loadLocalConversations(
  ctx: LocalLoadContext,
  opts: LocalLoadOptions = {}
): Promise<LocalLoadResult | null> {
  const isCurrent = ctx.isCurrent ?? (() => true);
  ctx.log('[RESTORE] local load starting (no network, no MLS)');
  if (opts.after) await opts.after;
  if (!isCurrent()) {
    ctx.log('[RESTORE] local load dropped - its session ended before it read the store');
    return null;
  }
  await migrateFromLocalStorage(ctx.userId, ctx.deviceKeyB64, ctx.storage, ctx.log);

  // WHAT THE MAP HELD WHEN THE STORE WAS READ, so the prune below can tell a row the read could not
  // have seen from one storage no longer holds. Taken before the read, in the same tick as its call.
  const rowsBeforeRead = new Set(ctx.conversations.keys());
  const convMetas = await ctx.storage.getConversations();
  if (!isCurrent()) {
    ctx.log('[RESTORE] local load dropped - its session ended while it read the store');
    return null;
  }
  const heldBack = foldCandidateIds(convMetas, ctx.userId);
  const localMetas = convMetas.filter((meta) => !heldBack.has(meta.id));
  if (heldBack.size > 0) {
    ctx.log(
      `[RESTORE] ${heldBack.size} direct row(s) sharing a peer are held back until the fold has ruled`
    );
  }

  // Preserve in-memory UI fields (avatars, resolved names) across reload - they are
  // not stored in ConversationMeta and would otherwise flash away on every login.
  const snapshot = new SvelteMap<
    string,
    Pick<
      Conversation,
      'name' | 'imageMediaId' | 'imageRef' | 'imageAt' | 'conversationType' | 'directPeerId'
    >
  >();
  for (const [key, conv] of ctx.conversations.entries()) {
    snapshot.set(key, {
      name: conv.name,
      imageMediaId: conv.imageMediaId,
      imageRef: conv.imageRef,
      imageAt: conv.imageAt,
      conversationType: conv.conversationType,
      directPeerId: conv.directPeerId,
    });
  }

  // THE LANDING TARGET KEEPS THE PAGE ALREADY ON SCREEN (F1, 2026-10-12). A notification landing
  // draws its conversation from the local store before the session is up, and this rebuild runs
  // after it: without this, the thread the reader is looking at went blank at the prune below and
  // stayed blank until Phase 2 reached it behind two network round trips. Only that one row, and
  // only until Phase 2 merges the same stored page into it. A salon is never the target
  // here: its row is kept whole by the prune.
  const keptPage =
    ctx.preserveMessagesOf && !isChannelConversationId(ctx.preserveMessagesOf)
      ? ctx.conversations.get(ctx.preserveMessagesOf)?.messages
      : undefined;

  // THE RESTORE REPLACES THE ROWS IT OWNS, AND A SALON'S ROW IS NOT ONE OF THEM. The community load
  // writes salon rows without persisting them, so storage holds a salon only once something saved
  // it. This used to `clear()` the whole map: a restore that ran after the community load (the login
  // path awaits the socket first; `onWelcomeProcessed` restores mid-session) erased every salon
  // storage lacked while the sidebar still listed it, and the selection watchdog then deselected
  // every tap on one - lit, never opened, until a restart (`restoreKeepsSalonRows.test.ts`). A
  // salon row in memory is the community load's, kept with its messages; a stale one is pruned by
  // that load, never by this one.
  //
  // NOR IS A ROW WRITTEN AFTER THE STORE WAS READ. The read cannot have seen it, so its absence from
  // `localMetas` says nothing about it - and the restore awaits between that read and this prune,
  // during which the inbound pipeline keeps running. A Welcome redelivered for a group the push service
  // joined in the background writes its row exactly there at a cold start (backlog, "A group joined in
  // the background has no conversation row at cold start"); deleting it here sent every frame of the
  // group back to `absent-conversation`, and its own `saveConversation`, reading the map, then saved
  // nothing. Such a row is newer than anything the read returned, so it is kept like a salon's: whole,
  // with only what it lacks seeded from storage below.
  //
  // NOR IS A HELD-BACK FOLD CANDIDATE: it is absent from `localMetas` by design, not because the
  // store lost it, so a row of one already on the map (the landing target, an open thread, a previous
  // restore's) joins `kept` - the prune would hide a legitimate row until the network half ran.
  const kept = new Set<string>();
  let keptSalons = 0;
  for (const key of Array.from(ctx.conversations.keys())) {
    if (isChannelConversationId(key)) {
      kept.add(key);
      keptSalons++;
    } else if (heldBack.has(key)) {
      kept.add(key);
      ctx.log(
        `[RESTORE] kept ${key.slice(0, 8)}... - a fold candidate held back until the network half rules, never pruned`
      );
    } else if (!rowsBeforeRead.has(key)) {
      kept.add(key);
      ctx.log(
        `[RESTORE] kept ${key.slice(0, 8)}... - its row was written after the store was read, which therefore could not hold it`
      );
    } else ctx.conversations.delete(key);
  }
  if (keptSalons > 0) {
    ctx.log(`[RESTORE] kept ${keptSalons} salon row(s) the community load owns`);
  }
  ctx.messageReactions.clear();

  // Phase 1 - fast, immediately usable conversation stubs.
  for (const meta of localMetas) {
    if (kept.has(meta.id)) {
      // KEPT, BUT STILL SEEDED: the community load builds a cold row with none of the state this
      // device persisted for the salon, and skipping the stored row outright would drop it for the
      // session - the read watermarks behind "Lu par" and the unread recount, the history floor,
      // the sort key. What the live row already carries wins; only what it lacks is read back.
      // Absent stays absent, never `undefined` (the `buildConversationRow` contract).
      const live = ctx.conversations.get(meta.id);
      if (live) {
        const lastMessageAt = live.lastMessageAt ?? meta.updatedAt;
        const readWatermarks = live.readWatermarks ?? meta.readWatermarks;
        const serverReadWatermarks = live.serverReadWatermarks ?? meta.serverReadWatermarks;
        const historyFloor = live.historyFloor ?? meta.historyFloor;
        const startedAt = live.startedAt ?? meta.startedAt;
        const admittedAt = live.admittedAt ?? meta.admittedAt;
        const serverLastMessageAt = Math.max(
          live.serverLastMessageAt ?? 0,
          meta.serverLastMessageAt ?? 0
        );
        const hasRealMessage = live.hasRealMessage ?? meta.hasRealMessage;
        ctx.conversations.set(meta.id, {
          ...live,
          ...(hasRealMessage !== undefined ? { hasRealMessage } : {}),
          ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
          ...(readWatermarks !== undefined ? { readWatermarks } : {}),
          ...(serverReadWatermarks !== undefined ? { serverReadWatermarks } : {}),
          ...(historyFloor !== undefined ? { historyFloor } : {}),
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(admittedAt !== undefined ? { admittedAt } : {}),
          ...(serverLastMessageAt > 0 ? { serverLastMessageAt } : {}),
        });
      }
      continue;
    }
    const row = restoredConversationRow(meta, ctx.userId, snapshot.get(meta.id));
    ctx.conversations.set(
      meta.id,
      keptPage && meta.id === ctx.preserveMessagesOf ? { ...row, messages: keptPage } : row
    );
  }
  ctx.log(`[RESTORE] ${ctx.conversations.size} conversation row(s) seeded locally`);

  // Phase 1b - each row's newest stored page, before any network: the list's last messages and
  // badges come from here. WebCrypto with the device key, no WASM. Checked against the session
  // before EVERY write, as the reads await.
  const published = new Map<string, ReturnType<typeof bootUnreadCount>>();
  const seeded = new Set<string>();
  for (const meta of localMetas) {
    if (isChannelConversationId(meta.id)) continue;
    try {
      const msgs = await readStoredPageOf(ctx, meta.id);
      if (!isCurrent()) {
        ctx.log('[RESTORE] local load stopped - its session ended while it read the stored pages');
        return null;
      }
      const existing = ctx.conversations.get(meta.id);
      if (existing && msgs.length > 0) {
        // MERGED, NEVER ASSIGNED (`mergeMessagePage`): the rows are seeded before this read, so a
        // message delivered live since then is already on the row and is not in this page.
        ctx.conversations.set(meta.id, {
          ...existing,
          messages: mergeMessagePage(existing.messages, msgs),
        });
        // Restore reactions into the shared map, under this conversation
        for (const m of msgs) {
          if (m.reactions && m.reactions.length > 0) {
            ctx.messageReactions.set(meta.id, m.id, m.reactions);
          }
        }
      }
      // THE STORED PAGE'S COUNT IS PUBLISHED NOW, online or not: the replay can take seconds on a
      // slow link, and the badge of what this device already holds must not wait for it.
      publishBootCountOf(ctx, published, meta.id, 'stored page');
      seeded.add(meta.id);
    } catch (e) {
      ctx.log(`[WARN] Local stored page failed ${meta.id}: ${String(e)}`);
      // A load whose session ended speaks for nobody: no count for a map that is the next one's.
      if (isCurrent()) publishBootCountOf(ctx, published, meta.id, 'failed load');
    }
  }
  ctx.log(`[RESTORE] local load done: ${seeded.size} stored page(s) read`);
  return { seeded, heldBack, published };
}

/**
 * The full startup load, in one call: {@link loadLocalConversations} then
 * {@link loadNetworkConversations}. The session's boot runs the two halves at different moments
 * (`localReady`, then `mlsReady`); a restore mid-session and the tests use this composition.
 */
export async function loadExistingConversations(ctx: LoadConversationsContext) {
  const local = await loadLocalConversations(ctx);
  if (!local) return;
  await loadNetworkConversations(ctx, local);
}

/**
 * The NETWORK/WASM half of the startup load, on what the local half left (`local`): the fold of the
 * crossed 1:1 pairs, the server's group list, the history batch and the replay of every conversation.
 *
 * Phase 1 - rows: reads the store again, folds the crossed pairs ({@link mergeDirectConversationDuplicates}),
 * and WRITES EVERY META THE FOLD RETURNS that the map lacks (both rows of a kept pair, a row the push
 * service saved since the local read) BEFORE any network step can throw, so a failure never hides a
 * legitimate row. A fold failure is rethrown after that write.
 *
 * Phase 2 (serialised): For each conversation, stored messages are decrypted and
 * loaded, then remote history is replayed via the MLS service. Serialised execution
 * is required because the WASM MLS client is not concurrency-safe.
 *
 * The merge REMOVES NOTHING but what the fold merged away, and never reads the server's answer as a
 * reason to keep a row. It also prunes stale archived IDs and reclassifies DMs via `getUserGroups`.
 */
export async function loadNetworkConversations(
  ctx: LoadConversationsContext,
  local: LocalLoadResult
) {
  const isCurrent = ctx.isCurrent ?? (() => true);
  ctx.log('[RESTORE] network load starting');
  const convMetas = await ctx.storage.getConversations();
  let mergedConvMetas = convMetas;
  let foldFailure: { error: unknown } | null = null;
  try {
    mergedConvMetas = await mergeDirectConversationDuplicates(
      convMetas,
      ctx.userId,
      ctx.deviceKeyB64,
      ctx.storage,
      ctx.log,
      ctx.mlsService
    );
  } catch (e) {
    // THE FOLD FAILED: every row the store holds is still written below, then the failure is
    // rethrown - a fold that throws never hides a legitimate row.
    foldFailure = { error: e };
    console.error('[RESTORE] the fold of crossed 1:1 pairs threw - rows are written unfolded:', e);
  }

  if (!isCurrent()) {
    ctx.log('[RESTORE] network load stopped - its session ended before it wrote its rows');
    return;
  }
  // EVERY META THE FOLD RETURNED, FIRST: a row the map lacks is written now (a held-back candidate,
  // a row saved since the local read). A held-back id the fold merged AWAY leaves the map (the
  // fold deleted its store row; nothing else prunes it any more).
  const mergedIds = new Set(mergedConvMetas.map((meta) => meta.id));
  for (const id of local.heldBack) {
    if (!mergedIds.has(id) && ctx.conversations.has(id)) {
      ctx.conversations.delete(id);
      ctx.log(`[RESTORE] ${id.slice(0, 8)}... was folded into its twin - its row left the map`);
    }
  }
  let writtenHere = 0;
  for (const meta of mergedConvMetas) {
    if (isChannelConversationId(meta.id) || ctx.conversations.has(meta.id)) continue;
    ctx.conversations.set(meta.id, restoredConversationRow(meta, ctx.userId));
    writtenHere++;
  }
  if (writtenHere > 0) {
    ctx.log(`[RESTORE] ${writtenHere} row(s) written by the network half (held back or new)`);
  }
  if (foldFailure) throw foldFailure.error;

  const validConversationIds = new Set(mergedConvMetas.map((meta) => meta.id.toLowerCase()));
  const prunedArchivedIds = ctx.archivedConversationIds.filter((id) =>
    validConversationIds.has(id)
  );
  if (prunedArchivedIds.length !== ctx.archivedConversationIds.length) {
    ctx.onArchivedIdsChange(prunedArchivedIds);
    persistArchivedConversations(ctx.userId, prunedArchivedIds);
  }

  // EVERY ROW THIS RESTORE WILL CREATE EXISTS NOW, so a frame refused for lack of one can be asked
  // for again here rather than after phase 2 - the message a notification opened the app for used
  // to wait for every conversation's history replay. Phase 2 is safe against what this delivers
  // because each of its writes below MERGES into the row instead of replacing it, and each archive
  // replay waits for this pull at its barrier (see `notifyConversationRowsSeeded`).
  ctx.log(`[RESTORE] ${ctx.conversations.size} conversation row(s) seeded - history follows`);
  ctx.mlsService.notifyConversationRowsSeeded();
  // ONE ASK FOR EVERY PERSON THE LIST NAMES, now that the whole list exists: the tiles would each
  // ask for their own peer as they mount, and did so in ten separate turns (ten `users/batch`, ten
  // `avatar-presence`, owner's console 2026-11-09). Synchronous with the seeding above, so the
  // coalescers see one turn.
  primeIdentities(directPeerIdsOf(ctx.conversations.values(), ctx.userId), 'restore');
  // HOW LONG THE HISTORY TAKES, said where it ends (the census): nothing said it, and the owner's web
  // log `1.8.3` had it only as the gap between two lines - 17 to 112 s after a load
  // (docs/wiki/backlog.d/boot-render-and-load-performance.md).
  const historyWatch = startVisibleStopwatch();
  const replayMeter = new HistoryReplayMeter();

  // Phase 2 - decrypt stored messages + replay remote history.
  // Serialised (not parallel) because replayConversationHistory calls the shared
  // WASM MLS client which is not safe to invoke concurrently.
  //
  // The whole phase runs in one bulk-ingest window: replays defer their disk writes and a
  // single encrypted checkpoint is flushed at the end; the per-conversation progress markers
  // (stream cursor / seen hashes) are committed by the helper only once a checkpoint that
  // started after the last replay LANDED, so they never run ahead of the persisted ratchet.
  const pendingCommits: MlsReplayCommit[] = [];
  await withMlsBulkIngest(
    ctx.mlsService,
    async () => {
      /**
       * THE SERVER GOT NO ANSWER THIS PASS, AND EVERY REPLAY BELOW WOULD ASK IT AGAIN.
       *
       * Set by the first transport failure of the pass (the group list, then the batch) and read by
       * every conversation after it, so the archive replay is skipped rather than sent: a replay
       * reads its own first page and takes the mailbox barrier, which pulls. Measured on production
       * (`1.5.1`, a phone at a cold start with no network): the batch got no answer, then 125
       * per-group history reads and 125 mailbox pulls left in one second, all of them failing - 306
       * `[HISTORY] no answer` and 327 `[PENDING] ... got no answer` lines for one absent link.
       *
       * ONLY WHILE THE LINK IS KNOWN DOWN (`connectivity.isOffline`), not on one failure alone: a
       * single deadline on a slow but working link is a slow moment, and skipping every replay of
       * the pass on it would be a regression against the per-group path it used to take.
       *
       * WHAT IS OWED, AND TO WHOM. The frames queued for this device come with the reconnect's pull
       * (`initializeConnection` pulls after every connect, and the barrier does not pull while the
       * link is down - `BaseMlsService.settleBarrier`). The skipped archives are handed to
       * `ctx.onArchiveReplaysSkipped`, which replays them on the next reconnect - this pass runs
       * only at boot and on a Welcome. The LOCAL half of this pass - the stored page, the DM repair -
       * still runs. An ANSWER (a refused chunk, a 4xx/5xx for one group) is not this: the group's
       * own replay still reads its own page.
       */
      let unreachable: unknown = null;
      /** A transport failure while the link is KNOWN down: the pass stops asking the server. */
      // A request the app's suspension cut says nothing about the link (`suspensionEpoch.ts`).
      const linkDown = (e: unknown): boolean =>
        isTransportFailure(e) && !isSuspendedFailure(e) && connectivity.isOffline;
      let serverGroupIndex = null;
      try {
        const groups = await replayMeter.time('groups', () =>
          ctx.mlsService.getUserGroups(ctx.userId)
        );
        serverGroupIndex = buildUserGroupSyncIndex(groups);
      } catch (e) {
        // A link known down is said once, by the `[CATCHUP]` line below, with what it stops.
        if (linkDown(e)) unreachable = e;
        else if (isSuspendedFailure(e))
          ctx.log(
            "[CATCHUP] getUserGroups was cut by the app's suspension - DM/group classification from the local cache"
          );
        else
          ctx.log(
            `[WARN] getUserGroups unavailable - DM/group classification from the local cache: ${String(e)}`
          );
      }

      const replayMetas = mergedConvMetas.filter((m) => !isChannelConversationId(m.id));
      let batchFirstPages: Map<string, import('$lib/mls-client/historyTypes').HistoryPage> =
        new Map();
      /**
       * WHICH ROWS THIS PASS WALKS, decided once: the replay walks no other
       * (`replayConversationHistory`), so a page primed for one is fetched to be dropped.
       *
       * - A row at `lifecycle: 'removed'` is not replayed - its group is gone and what is on disk is
       *   all there will ever be (the same predicate `loadDiscussionHistory` applies on an open).
       * - While the held set is unknown (`heldGroupsKnown`: the listing failed), absence proves
       *   nothing and walking would consume every frame refused, so NO replay runs this pass - said
       *   once, here, at a level that accuses.
       * - Otherwise only the groups this device holds.
       */
      const heldKnown = ctx.mlsService.heldGroupsKnown();
      if (!heldKnown && replayMetas.length > 0) {
        console.error(
          `[CATCHUP] held: unknown - the group listing failed; the archive replay of ${replayMetas.length} conversation(s) is not run this pass (nothing fetched, nothing consumed)`
        );
      }
      const isRemovedRow = (meta: ConversationMeta): boolean =>
        (ctx.conversations.get(meta.id)?.lifecycle ?? meta.lifecycle) === 'removed';
      const walks = (meta: ConversationMeta): boolean =>
        heldKnown && !isRemovedRow(meta) && holdsGroupState(ctx.mlsService, meta.id);
      const primedMetas = replayMetas.filter(walks);
      if (unreachable === null && primedMetas.length > 0 && ctx.mlsService.fetchHistoryBatch) {
        try {
          const fetchBatch = ctx.mlsService.fetchHistoryBatch.bind(ctx.mlsService);
          batchFirstPages = await replayMeter.time('batch', () =>
            fetchBatch(
              primedMetas.map((meta) => ({
                groupId: meta.id,
                afterStreamId: readHistoryStreamCursor(ctx.userId, meta.id),
              }))
            )
          );
          // Naming the request count, not "1 request": the list is chunked at
          // HISTORY_BATCH_MAX_GROUPS, and a gap between asked and primed is a refused chunk.
          const requests = Math.ceil(primedMetas.length / HISTORY_BATCH_MAX_GROUPS);
          ctx.log(
            `[CATCHUP] batch history: ${batchFirstPages.size}/${primedMetas.length} group(s) ` +
              `primed in ${requests} request(s), ${replayMetas.length - primedMetas.length} not ` +
              `asked (not held or removed)`
          );
        } catch (e) {
          // Only a transport failure is thrown (`fetchHistoryBatch`). On a link known down the pass
          // stops; on a link not known down (one deadline on a slow link) each group reads its own
          // page, as it always could; anything else is a defect of the batch itself, accused.
          if (linkDown(e)) unreachable = e;
          else if (isSuspendedFailure(e))
            console.info(
              "[CATCHUP] batch history was cut by the app's suspension - each group reads its own page"
            );
          else if (isTransportFailure(e))
            console.warn(
              `[CATCHUP] batch history got no answer on a link not known down - each group reads its own page: ${String(e)}`
            );
          else console.error('[CATCHUP] batch history threw - each group reads its own page:', e);
        }
      }
      /**
       * ONE LINE FOR THE WHOLE PASS, naming what is owed next - not one per conversation - and the
       * archives handed to the reconnect. Said once: before the loop when the first questions got no
       * answer, or at the conversation where the link was seen to drop.
       */
      const skipArchiveReplays = (skipped: typeof replayMetas, why: unknown): void => {
        console.warn(
          `[CATCHUP] the server got no answer - the archive replay of ${skipped.length} ` +
            "conversation(s) is skipped this pass: the mailbox is owed to the reconnect's pull, " +
            `the archives to the next reconnect: ${String(why)}`
        );
        ctx.onArchiveReplaysSkipped?.(skipped.map((m) => m.id));
      };
      if (unreachable !== null && replayMetas.length > 0)
        skipArchiveReplays(replayMetas, unreachable);

      // THE UNREAD CENSUS OF THIS LOAD, said in ONE line after the loop (per row at debug only): the
      // rows the local half already counted are in the same map.
      const published = local.published;
      const publishBootCount = (id: string, when: 'stored page' | 'replay' | 'failed load'): void =>
        publishBootCountOf(ctx, published, id, when);
      /** One conversation's newest stored page, decrypted and mapped - timed as the `stored` phase. */
      const readStoredPage = (id: string) => readStoredPageOf(ctx, id, replayMeter);

      for (const meta of mergedConvMetas) {
        // A SALON'S STORED PAGE IS KEPT (F4 of community-open-budget): it is the copy its next open
        // draws before the server page, which replaces it (`loadChannelHistory`). It used to be
        // erased here at every boot, which is what made a salon's first open network-only.
        if (isChannelConversationId(meta.id)) continue;
        // THE LINK DROPPED MID-PASS. The checks above ran before the first replay; a replay that gets
        // no answer tells the connectivity store (its history read swallows the failure into an empty
        // page, so the store is the only place the pass can learn of it). Without this the remaining
        // N conversations each asked a dead link (45 and 36 `[HISTORY] no answer` lines in a minute,
        // owner's log), one dead request and one warn per group. The same stop as above, taken at the
        // first conversation that finds the link known down; this one and the rest are owed.
        if (unreachable === null && connectivity.isOffline) {
          unreachable = new LinkDroppedMidPassError();
          const from = replayMetas.findIndex((r) => r.id === meta.id);
          // A meta absent from the list is not owed to anyone's reconnect by a slice(-1).
          skipArchiveReplays(from >= 0 ? replayMetas.slice(from) : [], unreachable);
        }
        replayMeter.noteKind(
          meta.id,
          ctx.conversations.get(meta.id)?.conversationType === 'direct' ? 'direct' : 'group'
        );
        try {
          // THE DIRECT-ROW INVARIANT FIRST, for EVERY direct row of a held group (not only a row
          // with an empty or self peer): the tree decides its type and peer, so a row the server's
          // name drew as a DM for a foreign group is put right at the next boot.
          let reconfirmed: DirectReconfirmOutcome = 'not-applicable';
          if (!isChannelConversationId(meta.id)) {
            reconfirmed = await replayMeter.time(
              'repair',
              () =>
                reconfirmDirectRowFromTree(
                  ctx.mlsService,
                  ctx.conversations,
                  meta.id,
                  ctx.userId,
                  ctx.log,
                  async (key) => {
                    const row = ctx.conversations.get(key);
                    // The persisted name of a DM is its canonical `self::peer` key, never the bare
                    // peer id (that reads back as a group): `toConversationMeta`, as every site.
                    if (row) {
                      await ctx.storage.saveConversation({
                        ...meta,
                        ...toConversationMeta(key, row, ctx.userId),
                      });
                    }
                  }
                ),
              meta.id
            );
          }
          const existingConvo = ctx.conversations.get(meta.id);
          if (existingConvo && !isChannelConversationId(meta.id) && serverGroupIndex) {
            const row = serverGroupIndex.byGroupId.get(meta.id);
            // "Mes notes" is `isGroup: false` with no peer by design: never a DM to repair.
            if (row?.isGroup === false && row.kind !== 'self') {
              // Repair a DM whose peer identity is corrupted: either misclassified as a group,
              // or stored as direct but with a missing/self peer (legacy self-only group name).
              // The joined MLS tree (directTreeVerdict) confirms the type and the peer.
              const self = ctx.userId.toLowerCase();
              const currentPeer = (existingConvo.directPeerId ?? '').toLowerCase();
              // A ROW THAT IS A REAL GROUP IS NEVER PROMOTED here (round 10): a two-member tree is
              // the same as a 1:1's, and the server's flag is the server's word. Only a row with no
              // local evidence of a group (`lacksEvidenceOfGroup`) is a candidate; a direct row with
              // a missing or self peer is already a DM and is repaired as before.
              const isDirectRow = (existingConvo.conversationType ?? 'group') === 'direct';
              const promotable = isDirectRow || lacksEvidenceOfGroup(existingConvo);
              const promoKey = `${ctx.userId.toLowerCase()}|${meta.id}|named-group`;
              if (!promotable && !reportedNonCandidates.has(promoKey)) {
                reportedNonCandidates.add(promoKey);
                ctx.log(
                  `[RESTORE] ${meta.id} is listed as a 1:1 but its row carries no placeholder marker - not re-typed (the tree never promotes)`
                );
              }
              const needsRepair =
                promotable && (!isDirectRow || !currentPeer || currentPeer === self);
              if (needsRepair && reconfirmed !== 'retyped') {
                // THE TREE DECIDES TYPE AND PEER, never the server's name (review of #5363): the
                // server's `isGroup` flag and the stored name only make the row a candidate. A
                // `foreign` tree changes nothing; an unreadable one leaves the row for a later pass.
                const verdict = await replayMeter.time(
                  'repair',
                  () => directTreeVerdict(ctx.mlsService, meta.id, ctx.userId),
                  meta.id
                );
                const peer = verdict.state === 'confirmed' ? verdict.peer : null;
                if (!peer) {
                  ctx.log(
                    `[RESTORE] DM repair of ${meta.id} left as it is - its tree does not confirm a 1:1 (${verdict.state})`
                  );
                }
                // RE-READ AFTER THE AWAIT: a live delivery may have written this row while the tree
                // was being read, and spreading the copy read before it would erase that message.
                const latest = ctx.conversations.get(meta.id);
                if (!latest) {
                  // Every swallowed branch logs: the row left the map while its roster was asked
                  // (a leave, a delete or an account switch), so there is nothing left to repair.
                  ctx.log(
                    `[RESTORE] DM repair skipped for ${meta.id} - the conversation vanished while its tree was read`
                  );
                } else if (
                  peer &&
                  peer !== self &&
                  // THE MARKER IS RE-EVALUATED ON THE ROW AS IT STANDS NOW: a name statement or a
                  // Welcome may have landed during the tree read and cleared it.
                  ((latest.conversationType ?? 'group') === 'direct' ||
                    lacksEvidenceOfGroup(latest))
                ) {
                  ctx.conversations.set(
                    meta.id,
                    withoutPlaceholderMark({
                      ...latest,
                      conversationType: 'direct',
                      directPeerId: peer,
                      contactName: peer,
                      name: peer,
                    })
                  );
                  const normalizedName = canonicalDirectName(ctx.userId, peer);
                  if (meta.name !== normalizedName) {
                    await ctx.storage.saveConversation({
                      ...withoutPlaceholderMark(meta),
                      name: normalizedName,
                    });
                  }
                } else if (peer && peer !== self) {
                  ctx.log(
                    `[RESTORE] DM repair of ${meta.id} skipped - the row gained group evidence while its tree was read`
                  );
                }
              }
            }
          }

          // THE STORED PAGE WAS READ AND MERGED BY THE LOCAL HALF for every row it wrote; a row this
          // half wrote itself (held back by the fold, or saved since) is read here, as it always was.
          // A SEEDED ROW IS READ AGAIN WHEN THE REPLAY IS SKIPPED (the link is down): nothing below
          // reloads it, and a message stored since `localReady` (another tab, a native drain) would
          // stay off the list. With a replay, its own reload below covers it.
          const seededRow = local.seeded.has(meta.id);
          const msgs = seededRow && unreachable === null ? [] : await readStoredPage(meta.id);
          const existing = ctx.conversations.get(meta.id);
          if (existing && msgs.length > 0) {
            // MERGED, NEVER ASSIGNED (`mergeMessagePage`): the rows are seeded before this read, so a
            // message delivered live since then is already on the row and is not in this page.
            const merged = mergeMessagePage(existing.messages, msgs);
            // A seeded row is written only when the page brought something (design 2.4).
            if (!seededRow || !messagesUnchanged(existing.messages, merged)) {
              ctx.conversations.set(meta.id, { ...existing, messages: merged });
            }

            // Restore reactions into the shared map, under this conversation
            for (const m of msgs) {
              if (m.reactions && m.reactions.length > 0) {
                ctx.messageReactions.set(meta.id, m.id, m.reactions);
              }
            }
          }
          // THE STORED PAGE'S COUNT IS PUBLISHED NOW, online or not (the local half did it for its rows).
          if (!local.seeded.has(meta.id)) publishBootCount(meta.id, 'stored page');
          // The archive is owed elsewhere (said once, above the loop).
          if (unreachable !== null) continue;
          // Fetch from network → decrypt → save to DB (no direct UI update). A row this pass does not
          // walk (removed, or the held set unknown - said above) reaches the reload below unreplayed;
          // an unheld group is answered by the replay itself, in its own line.
          const commit =
            !heldKnown || isRemovedRow(meta)
              ? undefined
              : await replayMeter.time(
                  'replay',
                  () =>
                    replayConversationHistory({
                      onWalkPhase: (phase, ms) => replayMeter.addWalkPhase(phase, ms),
                      mlsService: ctx.mlsService,
                      id: meta.id,
                      contactName: meta.id,
                      userId: ctx.userId,
                      deviceKey: () => ctx.deviceKeyB64,
                      storage: ctx.storage,
                      getConversation: (name) => ctx.conversations.get(name),
                      setConversation: (name, next) => ctx.conversations.set(name, next),
                      saveConversation: async (name) => {
                        const convo = ctx.conversations.get(name);
                        if (convo)
                          await ctx.storage.saveConversation(
                            toConversationMeta(name, convo, ctx.userId)
                          );
                      },
                      messageReactions: ctx.messageReactions,
                      log: ctx.log,
                      primedFirstPage: batchFirstPages.get(meta.id),
                    }),
                  meta.id
                );
          // A COMMIT EXISTS ONLY WHEN THE WALK FETCHED A NON-EMPTY PAGE (`fetchedAnyPage`): its
          // absence on a walked row is "nothing new", the share the replay's cost is judged against.
          if (walks(meta)) replayMeter.noteWalked(commit !== undefined);
          if (commit) pendingCommits.push(commit);
          // Reload from DB after network sync so display reflects new messages
          const refreshedMsgs = await readStoredPage(meta.id);
          const current = ctx.conversations.get(meta.id);
          if (current) {
            // DERIVED FROM THE READ POINT, NEVER FROM "ARRIVED DURING THIS REPLAY" (2026-11-11). That
            // proxy counted a message only in the session that STORED it: once a push or a resume had
            // stored it, the next cold start found it held and the badge was gone, nothing read
            // (`bootUnreadCount`).
            //
            // COUNTED OVER THE MERGED LIST, NOT OVER THE PAGE. The page is one window of the store and
            // a message delivered live while the replay ran is not in it, so counting the page alone
            // both dropped that message from the display and then wrote a badge that did not include
            // it - the same stale read, once as a loss and once as an undercount.
            const mergedMessages = mergeMessagePage(current.messages, refreshedMsgs);
            // THE PAGE SETTLES THE TIER (`conversationHasActivity`): a legacy meta is restored as
            // "has history" so nothing sinks at a cold start, and only a page that really comes back
            // EMPTY, with no server fact of a frame either, says the room is empty.
            const settledEmpty =
              mergedMessages.length === 0 && (current.serverLastMessageAt ?? 0) === 0;
            // ONLY A CHANGED ROW IS WRITTEN (design 2.4): the local half already drew this page, so a
            // row the replay brought nothing to is left as it is - a wholesale `set` per row would
            // re-trigger every tile's reactive read for nothing.
            const emptyChanged = settledEmpty && current.hasRealMessage !== false;
            if (emptyChanged || !messagesUnchanged(current.messages, mergedMessages)) {
              ctx.conversations.set(meta.id, {
                ...current,
                messages: mergedMessages,
                ...(settledEmpty ? { hasRealMessage: false } : {}),
              });
            }
            publishBootCount(meta.id, 'replay');
            for (const m of refreshedMsgs) {
              if (m.reactions && m.reactions.length > 0) {
                ctx.messageReactions.set(meta.id, m.id, m.reactions);
              }
            }
          }
        } catch (e) {
          replayMeter.noteFailed();
          ctx.log(`[WARN] Conversation load failed ${meta.id}: ${String(e)}`);
          // The rows already held still say what is unread: a failed replay must not leave the
          // badge at the 0 every row starts at - that is the defect this count replaces.
          publishBootCount(meta.id, 'failed load');
        }
      }
      const census = { seeded: 0, withBadge: 0, total: 0, inactive: 0 };
      // WHICH rows carry a badge, by the short id every other line uses: a census saying "1 with a
      // badge" could not be matched to a conversation, so a stuck badge could not be traced.
      const badged: string[] = [];
      for (const [id, { count, held, source, inactive }] of published.entries()) {
        if (count > 0) {
          badged.push(id.slice(0, 8));
          // Per row at DEBUG, once per boot: the count the badge keeps (the replay's, else the page's).
          console.debug(
            `[RESTORE] ${id.slice(0, 8)} unread ${count} of ${held} held, read point: ${source}`
          );
        }
        if (inactive) census.inactive += 1;
        if (source === 'seed') census.seeded += 1;
        if (count > 0) {
          census.withBadge += 1;
          census.total += count;
        }
      }
      ctx.log(
        `[RESTORE] unread census: ${census.seeded} conversation(s) counted from the upgrade's local read seed, ` +
          `${census.withBadge} with a badge, ${census.total} unread in all, ` +
          `${census.inactive} removed or pending (they take no mark)` +
          `${badged.length > 0 ? `, badged: ${badged.join(' ')}` : ''} - the history replay of ` +
          `${published.size} conversation(s) took ${Math.round(historyWatch.visibleMs())} ms on screen` +
          `, ${Math.round(historyWatch.hiddenMs())} ms hidden`
      );
      // WHERE THAT TIME WENT, in a line of its own so the census keeps its shape (the entry
      // `boot-render-and-load-performance` waits on this reading).
      ctx.log(replayMeter.summary());
      // Nothing to commit is said as `undefined`, so the helper owes no checkpoint for it.
      return pendingCommits.length > 0 ? pendingCommits : undefined;
    },
    (commits) => {
      for (const commit of commits) commit();
    }
  );
}

/**
 * THE ONE SIDEBAR ORDERING KEY: the sent time of the conversation's newest message, in ms.
 *
 * A SYSTEM NOTICE IS NOT ACTIVITY, A CALL RECORD IS ({@link isNoticeRow}).
 * User, 2026-10-27: "X a ajoute un appareil" moved the conversation up the list. Only real messages count, and a conversation holding notices alone keeps the
 * position of its seed, which no notice ever advances ({@link advanceLastMessageAt}), then of its
 * creation (`startedAt`), then 0 - never the arrival time of a notice.
 *
 * Read from the message list whenever there is one, and only otherwise from the persisted seed
 * (`lastMessageAt`, which loads before the messages do). It used to be the seed alone, kept up to
 * date by two of the ~ten writers that replace `messages` - history replay, channel history, stored
 * pages and the like never touched it - and the seed was also written from `Date.now()`
 * (`toConversationMeta`, DM name repair), a local arrival clock that `Math.max` then made permanent.
 * Two devices holding the same messages therefore ordered them differently. `messages` is kept
 * sorted by `compareMessageOrder` (sent time first), so its last element IS the newest.
 *
 * **AND NEVER BELOW WHAT THE SERVER SAYS (2026-11-24).** A device that holds no history yet - a new
 * one, restoring 153 conversations over two minutes - had only creation times and the oldest pages
 * of a restore to order by, and a conversation whose history never comes kept its creation for
 * ever: the owner's "mes discussions ne sont pas dans l'ordre". The server's receive time of the
 * newest visible frame (`serverLastMessageAt`, read on every connection's sweep) is the same fact
 * for every device of every member, so it is a floor under the local key until the local history
 * overtakes it.
 *
 * @param convo the conversation row, only its `messages`, `lastMessageAt`, `startedAt` and
 *   `serverLastMessageAt` are read
 * @returns the key, 0 for a conversation with no message, no seed and no server fact
 */
export function conversationRecency(convo: RecencyFields): number {
  const server = convo.serverLastMessageAt ?? 0;
  // A ROW HOLDING NOTICES ONLY AND A CREATION INSTANT sits at that instant, not at the server's
  // floor: the floor counts an invitation frame, and a notice never lifts a row (2026-12-10).
  const created = noticeOnlyCreation(convo);
  if (created !== undefined) return created;
  for (let i = convo.messages.length - 1; i >= 0; i--) {
    if (isNoticeRow(convo.messages[i])) continue;
    const at = messageTime(convo.messages[i]);
    if (Number.isFinite(at)) return Math.max(at, server);
  }
  return Math.max(convo.lastMessageAt ?? convo.startedAt ?? 0, server);
}

/** What {@link conversationRecency} reads off a row. */
export type RecencyFields = Pick<
  Conversation,
  'messages' | 'lastMessageAt' | 'serverLastMessageAt' | 'hasRealMessage'
> & {
  startedAt?: number;
  admittedAt?: number;
};

/**
 * Does the conversation hold anything that COUNTS AS ACTIVITY, the tier the list orders by first?
 *
 * OWNER, 2026-12-01 (just after adding a new device): conversations that were empty, or held only
 * community invitations, sat at the TOP of the list. Their key was a seed (the creation or the
 * admission moment, recent by construction), which is right for "where does a row with no clock go"
 * and wrong for "is this row worth the top": an empty room is not news. The rule, stated once:
 *
 * - a real message (not a notice, {@link isNoticeRow}) is activity. A channel invitation card is a
 *   system row, hence a notice: an invitation alone never lifts a row (owner's decision);
 * - messages loaded but ALL of them notices: no activity, whatever the server floor says - the
 *   server counts the invitation frame as a visible frame, and cannot tell it from a message;
 * - NOTHING loaded (a stub, or a new device that has not restored yet): the server's fact decides,
 *   `serverLastMessageAt` > 0, the same for every device of every member. So a conversation with
 *   real history that is not restored yet is NOT sent to the bottom once the sweep has run. Before
 *   the first sweep of a new device it may sit low for the seconds it takes (the seed alone proves
 *   nothing: it is also the creation moment of an empty room).
 */
export function conversationHasActivity(convo: RecencyFields): boolean {
  return conversationHasMessageActivity(convo) || noticeOnlyCreation(convo) !== undefined;
}

/**
 * The instant a group was CREATED here or this account was ADMITTED to it, when the row holds no real
 * message: the one fact that makes a brand-new group sit at the top like any messenger's (owner,
 * 2026-12-10, refining 2026-12-01), then order normally once a message lands. A row with real
 * messages, or none of these instants, yields `undefined`.
 *
 * - ADMITTED (`admittedAt`, the server time of the Welcome; the group sweep never writes it, a
 *   re-Welcome of a row that stayed a member keeps it, and a rejoin after a removal takes the new
 *   one): the later of it and `startedAt`. The sweep that writes `startedAt` (the server's creation
 *   time, weeks ago for an old group) must not sink a row this account joined today, and a device
 *   that never saw the Welcome learns the same value from the sweep's `startedAt` alone.
 * - CREATED here (no `admittedAt`): the seed (`lastMessageAt`, which no notice ever advances) while
 *   the server states nothing about the row, else `startedAt`: once the server speaks, the persisted
 *   seed also carries its floor, an invitation frame, which is not a creation. With no `startedAt`
 *   the seed is the fallback, so the row never drops a tier for a field the sweep has not written.
 */
function noticeOnlyCreation(convo: RecencyFields): number | undefined {
  if (conversationHasMessageActivity(convo)) return undefined;
  const serverSpoke = (convo.serverLastMessageAt ?? 0) > 0;
  const created =
    convo.admittedAt !== undefined && convo.admittedAt > 0
      ? Math.max(convo.startedAt ?? 0, convo.admittedAt)
      : serverSpoke
        ? (convo.startedAt ?? convo.lastMessageAt)
        : (convo.lastMessageAt ?? convo.startedAt);
  return created !== undefined && created > 0 ? created : undefined;
}

/** Real-message activity alone (no creation instant): see {@link conversationHasActivity}. */
function conversationHasMessageActivity(convo: RecencyFields): boolean {
  const fromMessages = conversationActivityFromMessages(convo);
  if (fromMessages !== undefined) return fromMessages;
  // A STUB. The persisted fact first (written when a real message was stored): a cold start must
  // not sink a conversation with history for the seconds its page takes to load, and the server
  // floor cannot stand in for it - it has no backfill for a conversation quiet before 2026-11-24.
  if (convo.hasRealMessage !== undefined) return convo.hasRealMessage;
  // No persisted fact: a row that never had a meta (a new device) has only the server's. (A legacy
  // meta is restored with the fact defaulted to true, see restoredConversationRow.)
  return (convo.serverLastMessageAt ?? 0) > 0;
}

/** What the LOADED messages say: `undefined` when none is loaded (a stub), else whether one is real. */
function conversationActivityFromMessages(
  convo: Pick<RecencyFields, 'messages'>
): boolean | undefined {
  if (convo.messages.length === 0) return undefined;
  return convo.messages.some((msg) => !isNoticeRow(msg));
}

/**
 * Rows with activity first, newest first; then the rows without, newest seed first. Equal keys fall
 * back to the id so every device breaks a tie the same way. THE ONE ORDER of every list surface
 * (sidebar, home panel, share sheets): none may sort on `conversationRecency` alone.
 */
export function compareConversationRecency(
  a: RecencyFields & Pick<Conversation, 'id'>,
  b: RecencyFields & Pick<Conversation, 'id'>
): number {
  const tier = Number(conversationHasActivity(b)) - Number(conversationHasActivity(a));
  return tier || conversationRecency(b) - conversationRecency(a) || a.id.localeCompare(b.id);
}

/** One person offered by "Nouvelle discussion" before anything is typed. */
export interface RecentDirectPeer {
  /** The peer's user id - the only thing starting a conversation actually needs. */
  peerId: string;
  /** The label the sidebar already shows for that person, so both surfaces agree by construction. */
  displayName: string;
}

/**
 * The people this account already talks to, most recent first.
 *
 * WHY THIS EXISTS. "Nouvelle discussion" opened on a search field with no list behind it, so on a
 * 436x945 phone the panel drew a tab pair, a label, a field and a button in the top ~230px and then
 * SIX HUNDRED PIXELS OF NOTHING (observed on the Mi 9T, 2026-09-09). A search field has no
 * suggestions before a keystroke; the reference opens on the people you talk to most and treats
 * typing as a filter over them, which is why its panel is full the moment it opens.
 *
 * THIS IS NOT A DIRECTORY, and the distinction is the reason it needs no new endpoint and asks no
 * new question. It is the conversations already in the sidebar, which this account can obviously
 * see. Offering every account in the school before a character is typed is a DISCLOSURE decision
 * and a different feature.
 *
 * A row whose name has not resolved is dropped rather than listed as "unknown user": the point of
 * the list is recognition, and a placeholder is the one entry nobody can act on.
 */
export function recentDirectPeers(
  rows: readonly {
    resolved: Pick<
      ConversationListPresentation,
      'conversationType' | 'contactId' | 'displayName' | 'displayNameResolved'
    >;
    /** Epoch millis of the last message, absent for a conversation that has none yet. */
    lastMessageAt?: number | null;
    /** `conversationHasActivity`: a row with none ranks after every one that has some. Absent: has. */
    hasActivity?: boolean;
  }[],
  limit = 8
): RecentDirectPeer[] {
  const byPeer = new Map<string, { peer: RecentDirectPeer; at: number; active: boolean }>();

  for (const row of rows) {
    const { conversationType, contactId, displayName, displayNameResolved } = row.resolved;
    if (conversationType !== 'direct' || !contactId || !displayNameResolved) continue;

    const at = row.lastMessageAt ?? 0;
    const active = row.hasActivity !== false;
    const seen = byPeer.get(contactId);
    // One person can hold more than one conversation record after a reload; the newest one carries
    // both the ordering and the label.
    if (!seen || Number(active) > Number(seen.active) || (active === seen.active && at > seen.at))
      byPeer.set(contactId, { peer: { peerId: contactId, displayName }, at, active });
  }

  return [...byPeer.values()]
    .sort((a, b) => Number(b.active) - Number(a.active) || b.at - a.at)
    .slice(0, limit)
    .map((entry) => entry.peer);
}
