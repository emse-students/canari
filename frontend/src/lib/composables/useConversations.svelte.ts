/**
 * Reactive composable owning all conversation state and operations:
 * - The conversations SvelteMap
 * - Selection, archive/restore
 * - Group members + membership verification
 * - Group-level operations (create, rename, delete, invite, kick)
 * - Storage helpers (save, load history, reload)
 */
import type { JoinAnswerResult, JoinRequest } from '$lib/utils/chat/joinRequests.svelte';
import { RosterLoadFlight } from '$lib/utils/chat/rosterLoadFlight';
import { rosterReadVerdict } from '$lib/utils/chat/rosterReadFailure';
import {
  admitJoinRequest,
  declineJoinRequest as declineJoinAsk,
  type JoinAnswerDeps,
} from '$lib/utils/chat/joinAnswers';
import { drawDepartureNotices } from '$lib/utils/chat/departureNotices';
import { removeStrayLeaves } from '$lib/utils/chat/strayLeaves';
import { readConfirmedTree } from '$lib/utils/chat/confirmedTree';
import { SvelteDate, SvelteMap, SvelteSet } from 'svelte/reactivity';
import { foldForSearch } from '$lib/utils/textFold';
import type { IStorage, StoredMessage } from '$lib/db';
import type { IMlsService } from '$lib/mlsService';
import { Log } from '$lib/utils/Log';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import type {
  AddMessageToChatOptions,
  MessageBatchOrigin,
  Conversation,
  ChatMessage,
} from '$lib/types';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import { rememberGroupImageRef } from '$lib/utils/chat/groupImageRefs.svelte';
import {
  chat_group_remove_member_confirm,
  chat_mark_all_read_failed,
  chat_system_removed_from_group,
  chat_unopenable_start_again_failed,
  common_delete_button,
  conversation_self_delete_confirm,
  group_image_failed,
  group_rename_failed,
  group_rename_failed_clock,
  group_rename_pending,
} from '$lib/paraglide/messages';
import { confirmMemberRemoval } from '$lib/utils/users/memberRemovalConfirm';
import { showConfirm } from '$lib/stores/confirm.svelte';
import type { PendingGroupExit } from '$lib/db/types';
import { showToast } from '$lib/stores/toast.svelte';
import { withMlsBulkIngest } from '$lib/mls-client/mlsBulkIngest';
import { publishConversationRead } from '$lib/mls-client/tabMessageSync';
import { notifNav } from '$lib/stores/notifNav.svelte';
import { resolveConversationKey } from '$lib/utils/chat/openConversationFromId';
import { pollWriteMark, setPollMetaFromPage } from '$lib/stores/pollStore.svelte';
import { applyChannelEdits, type DecodedChannelEdit } from '$lib/utils/chat/channelEdit';
import { createLoadGenerations } from '$lib/utils/chat/loadGenerations';
import { whenSalonEntryDecided } from '$lib/utils/graine/salonSendGate';
import { salonKeysNow } from '$lib/utils/graine/salonReadGate';
import { watchSalonRemovals } from '$lib/utils/chat/salonRemovals';
import { readStoredSalonPage } from '$lib/utils/chat/storedSalonPage';
import type { ChannelPollMeta } from '$lib/services/ChannelService';
import { applyChannelReactionFrame } from '$lib/stores/reactionStore.svelte';
import { takeOwedLiveDecision } from '$lib/utils/chat/owedLiveFrames';
import {
  GROUP_NAME_SKIP_TEXT,
  GroupRenameRefusedError,
  ownRenameOutcome,
  pendingRenameOutcome,
} from '$lib/utils/chat/groupName';
import {
  fetchGroupRoster,
  fetchGroupRosterView,
  fetchUniqueGroupMembers,
  removeMemberAndBroadcast,
  renameGroupAndBroadcast,
  setGroupImageAndBroadcast,
  type SealedGroupPicture,
  deleteGroupAndBroadcast,
  leaveGroupAndBroadcast,
  isGroupActiveOnServer,
  purgeOrphanGroup,
  historyRangeStartFor,
  sendHistoryRangeRequest,
  grantHistoryToNewcomer,
} from '$lib/utils/chat/groupActions';
import {
  canOfferHistoryTo,
  floorDrawsGrantNotice,
  HISTORY_GRANT_NOTICE_FIRST_VERSION,
} from '$lib/utils/chat/historyGrant';
import { getAppVersionCheck } from '$lib/stores/appVersionCheck.svelte';
import {
  clearPendingGroupExit,
  classifyExitFailure,
  recordPendingGroupExit,
} from '$lib/utils/chat/pendingGroupExits';
import {
  membershipIsDurablyLost,
  readLocalMembership,
  recordEviction,
  type EvictionEvidence,
} from '$lib/utils/chat/eviction';
import { isNotAGroupMember } from '$lib/mls-client/notAGroupMember';
import { digestIdentity } from '$lib/utils/chat/historyDigestRendezvous';
import {
  createNewGroup as createGroup,
  createSelfConversation as createSelf,
  inviteMembersToGroup,
  replanLostInvitation,
  startNewConversation as startConversation,
  delegationCreationRefusal,
  type ConversationOutcome,
} from '$lib/utils/chat/groupCreation';
import type { OwedInvitationReplanner } from '$lib/mls-client/owedInvitations';
import { drainOwedRemovalNotices, forgetRemovalNotices } from '$lib/utils/chat/removalNotice';
import {
  makeLostInvitationReplanner,
  makeUnrecordedInvitationTeller,
} from '$lib/utils/chat/lostInvitationReplanner';
import { requestReAdd } from '$lib/utils/chat/recovery';
import { hideUnopenable } from '$lib/utils/chat/noHolder.svelte';
import { captureGroupReadyAnnouncer } from '$lib/utils/chat/groupReadyAnnouncer';
import {
  findConversationKeyByGroupId,
  deriveConversationIdentity,
  findSelfConversation,
  loadLocalConversations,
  loadNetworkConversations,
  type LoadConversationsContext,
  type LocalLoadContext,
  type LocalLoadResult,
  purgeConversation,
  retireConversation,
  toConversationMeta,
  INITIAL_MESSAGES_PAGE,
} from '$lib/utils/chat/conversations';
import { trackStoreWork } from '$lib/db/backgroundStoreWork';
import { readLandingPreview } from '$lib/utils/chat/landingPreview';
import {
  reportBulkAdditionOutcome,
  reportDelegationRefusal,
  reportFollowerTabRefusal,
  reportLostInvitation,
  reportMemberRemovalEnding,
  reportMemberRemovalFailure,
} from '$lib/utils/chat/conversationRefusalMessage';
import { getTabLeadership } from '$lib/mls-client/tabLeader';
import {
  type DelegatedCommitExecutors,
  type DelegatedOutcome,
  type DelegatedRemovalResult,
} from '$lib/utils/chat/tabCommitDelegation';
import { holdOwnMembershipCommit } from '$lib/utils/chat/ownMembershipCommit';
import { holdsGroupState } from '$lib/utils/chat/groupUsability';
import { MemberRemovalNotCommittedError } from '$lib/utils/chat/memberRemovalError';
import { compareMessageOrder } from '$lib/utils/chat/messageOrder';
import { messageTime } from '$lib/utils/chat/messageTime';
import { canonicalUserId } from '$lib/mls-client/leafIdentity';
import { silentOpenIsArriving } from '$lib/utils/chat/selfArriving';
import { selfTreeState } from '$lib/utils/chat/selfThreadTree';
import { confirmSelfRow, confirmSelfRows } from '$lib/utils/chat/selfRowGuard';
import {
  grantStanding,
  grantedNewcomersIn,
  isMemberAddedRow,
  latestAdditionOf,
  rowsBefore,
  sendableBefore,
  storeHoldsSendableBefore,
  type GrantStanding,
} from '$lib/utils/chat/historyOffer';
import { channelSearchMatches } from '$lib/utils/chat/threadSearch';
import { comparePageKeys, oldestPageKey } from '$lib/db/messagePayload';
import { parseReadWatermarks } from '$lib/utils/chat/readState';
import { markAllDiscussionsReadLocally, saveClearedRows } from '$lib/utils/chat/discussionsRead';
import { sendDiscussionsCleared } from '$lib/utils/chat/messaging';
import { clearedMarksOf } from '$lib/utils/chat/discussionsClearedFrame';
import { serverTimeSeen } from '$lib/utils/chat/serverClock';
import { mergeMessagePage } from '$lib/utils/chat/messageMerge';
import { settlePendingFor } from '$lib/utils/chat/pendingMutationStore';
import { nextEchoMessages } from '$lib/utils/chat/salonEcho';
import { clearUnsentSalonTexts } from '$lib/utils/chat/salonUnsent';
import { conversationBeingRead } from '$lib/utils/chat/arrivalRuntime';
import {
  noteSalonOpened,
  reconcileSalonUnreadFromServer,
  withdrawAllSalonLastMessageProofs,
} from '$lib/utils/chat/salonUnread';
import {
  flushSalonReadMarks,
  forgetDmReadMark,
  owedSalonReadMarks,
  salonMarksAfterLoad,
} from '$lib/utils/chat/salonReadMarkQueue';
import { drainOutboxForExit } from '$lib/utils/chat/outbox';
import { connectivity } from '$lib/stores/connectivity.svelte';

/** Salons whose "decoded after entry was decided" decision was already logged this session. */
const salonEntryDecisionNoted = new SvelteSet<string>();
import {
  mapStoredMessagesToChatMessages,
  readHistoryStreamCursor,
  replayConversationHistory,
  retroactivelyResolveHexIds,
} from '$lib/utils/chat/history';
import {
  pushHistoryOverlay,
  closeHistoryOverlayFromUi,
  abandonHistoryOverlay,
  isMobileOverlayLayout,
  type OverlayClose,
} from '$lib/utils/historyOverlayStack';
import type { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { HOLDING_UNKNOWN, mergeFcmMessagesIntoConversations } from '$lib/utils/chat/fcmMemoryMerge';
import type { FcmCacheInjection } from '$lib/utils/chat/fcmCache';
import { mergeReactions } from '$lib/utils/chat/messageReactions';
import type { SelectionCause } from '$lib/utils/chat/selectionCause';
import { currentEntryKey, memoryFor } from '$lib/navigation/historyEntry';
import { sectionOf } from '$lib/navigation/backToOrigin';
import { captureSelectionTurn, type SelectionTurn } from '$lib/utils/chat/selectionTurn';
import { noteReaderGesture } from '$lib/utils/chat/readerGesture';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';

/** Messages loaded per scroll-up DB page request. */
const OLDER_MESSAGES_PAGE = 50;

/**
 * How many messages one scrollback ask may bring back.
 *
 * A page, not a store: the reader asks again by scrolling further, so this bounds the answer without
 * bounding what they can eventually reach. Matched to {@link OLDER_MESSAGES_PAGE} so a page fetched
 * from a peer fills the list exactly as a page read from disk does.
 */
const SCROLLBACK_PAGE = OLDER_MESSAGES_PAGE;

/** Runtime dependencies injected into all conversation and group operations. */
export interface ConversationContext {
  /** The live storage instance (null until logged in). */
  storage: IStorage | null;
  /** Returns (or lazily creates) the active MLS service. */
  ensureMls: () => IMlsService;
  userId: string;
  deviceKeyB64: string;
  historyBaseUrl: string;
  messageReactions: ReactionsByConversation;
  log: (msg: string) => void;
  addMessageToChat: (
    senderId: string,
    content: string,
    contactName: string,
    options?: AddMessageToChatOptions
  ) => Promise<void>;
  batchAddMessages?: (
    messages: Array<{ senderId: string; content: string } & AddMessageToChatOptions>,
    contactName: string,
    origin: MessageBatchOrigin
  ) => Promise<void>;
}

/**
 * How `startNewConversation` ends: `silent` finds or creates the DM without selecting it (a salon
 * invitation's DMs), otherwise it is selected for `from`.
 */
export type StartConversationOptions = { silent: true } | { silent?: false; from: SelectionCause };

/**
 * The four things a conversation can show BESIDE itself.
 *
 * `settings` is a CHANNEL's settings and `conversation` is a group's or a DM's - two screens
 * reached from the same gear icon, which is exactly why they had ended up as two different
 * mechanisms: a modal for one, a portalled sheet the header mounted itself for the other.
 *
 * A closed set rather than a string, because every consumer switches on it and a typo would
 * silently render nothing.
 */
export type ConversationSidePanelKind = 'members' | 'media' | 'settings' | 'conversation';

/** Creates and returns the reactive conversation store with all selection, history, group, and storage operations. */
export function useConversations() {
  const conversations = new SvelteMap<string, Conversation>();

  // ── UI state ──────────────────────────────────────────────────────────────
  let selectedContact = $state<string | null>(null);
  /** `handleStartAgainWithSamePeople` is creating a group: a second tap is ignored. */
  let startingAgainInFlight = false;
  let isConversationDrawerOpen = $state(false);
  /**
   * WHICH conversation side panel is open, and there is only ever one.
   *
   * This was three separate booleans living in three places - a members flag here, a
   * `showMediaPanel` local inside `ChatArea`, and a settings-modal flag here - so opening the media
   * sheet over an already-open members column was a state nothing forbade, and each of the three
   * drew itself with a different mechanism. One value cannot hold two panels open, which is the
   * point: the illegal state stopped being reachable rather than being guarded against.
   *
   * Desktop (xl+) starts with the members panel showing, which is the behaviour the members column
   * already had; the drawer form must start closed.
   */
  let sidePanel = $state<ConversationSidePanelKind | null>(
    isMobileOverlayLayout() ? null : 'members'
  );
  let groupMembers = $state<string[]>([]);
  /** The people of `groupMembers` with no active device in the group: the panel mutes them. */
  let groupMembersWithoutDevice = $state<string[]>([]);
  /** The people of `groupMembers` whose Add landed and whose Welcome is not opened yet. */
  let groupMembersJoining = $state<string[]>([]);
  /** The conversation `groupMembers` belongs to, so a switch can drop the previous one's list. */
  let groupMembersFor = '';
  // Optimistic invite feedback: user IDs with an add-member operation in flight,
  // keyed by group so a mid-invite conversation switch never leaks pending rows.
  let pendingInvites = $state<{ groupId: string; ids: string[] } | null>(null);
  let isLoadingHistory = $state(false);
  // True once THIS session's IndexedDB restore has populated the map, so consumers (e.g. the
  // /posts mini-panel) can treat the live map as authoritative and reflect deletions
  // instead of resurrecting stale rows from their own snapshot. Reset at sign-out
  // (`invalidateRestores`), when the map is cleared.
  let conversationsRestored = $state(false);
  /**
   * The LOCAL half of this session's load has answered (its rows are on the map, or it found none):
   * the sidebar holds its "no conversations" state until then, so an account that HAS conversations
   * never flashes it at `localReady`. Set by the local half or by a finished restore; reset with the
   * generation.
   */
  let localListAnswered = $state(false);
  /**
   * The target of each send the chat page holds for the session (`heldSends`): a landing preview with
   * a send held on it is kept when the reader taps another conversation, so the hold can be released
   * into it at `mlsReady` (`landingPreviewDiscard.ts`). Set by the page.
   */
  let landingHoldTargets = $state<ReadonlyArray<string | null>>([]);
  /**
   * The landing row a held send targeted, remembered past the release: its drawn page is kept through
   * the rebuild even though the tap cleared the landing (`preserveMessagesOf`). Cleared by a finished
   * restore, a discard and the sign-out.
   */
  let heldLandingRow: string | null = null;
  // True once THIS session's restore SUCCEEDED, replay included: every row's `unreadCount` is then
  // the derived one (`publishBootCount`), not the 0 a restored row starts at. Set false when a pass
  // begins (its rows restart at 0) and at sign-out. The seen-dot baseline reads it: a total
  // observed before it is "not counted yet", never "everything was read".
  let unreadCountsPublished = $state(false);
  /**
   * How many startup/resume passes that can still ADD a conversation are running.
   *
   * `conversationsRestored` answers "has IndexedDB been read into the map", and a deep-link landing
   * used it to answer a DIFFERENT question - "is the set of this device's conversations complete".
   * Those differ by exactly the FCM cache, which runs AFTER the restore and is the only way a first
   * message from a new correspondent reaches the map at all. So the landing saw a settled map
   * without the target, concluded the conversation was not on this device, and abandoned - a few
   * milliseconds before `consumeFcmCache` wrote the placeholder that would have satisfied it. The
   * tap opened the app on nothing, which is precisely what was reported from production.
   *
   * Counted rather than flagged because the same span runs at login and again on every resume, and
   * because the next source to be added must be able to say so without teaching the landing about
   * itself. Zero means nothing is running, NOT that anything has run - which is why the settled
   * predicate still requires the restore.
   */
  let pendingConversationSources = $state(0);
  /**
   * The conversation drawn from the LOCAL store while the session is not up yet - the notification
   * landing's target (F1, `landingPreview.ts`). Null whenever a session owns the map, or when there
   * is nothing to preview. While it is set the chat page is drawn without a session, so it is the
   * one fact every pre-session render decision reads, and it is cleared by the three events that end
   * it: the session coming up (`endLandingPreview`), the login failing or the landing being left
   * (`discardLandingPreview`), and the restore that rebuilds the map.
   */
  let landingPreviewKey = $state<string | null>(null);
  /**
   * The login that drew {@link landingPreviewKey}. Two logins can overlap (the first one ending
   * while a second has started), and a failing login must remove ITS preview and never the one the
   * next login drew - so a discard names its owner and is a no-op for anybody else's.
   */
  let landingPreviewOwner: number | null = null;
  let sendError = $state('');

  // ── Input state ───────────────────────────────────────────────────────────
  let newChannelInput = $state('');
  let chatContainer = $state<HTMLElement | undefined>(undefined);

  // Short-lived cache so rapid successive sends don't re-check membership via HTTP
  const membershipCache = new SvelteMap<string, { isMember: boolean; expiresAt: number }>();
  /**
   * Which channel histories are CURRENT in memory, and for which user.
   *
   * A salon's in-memory copy is the REST page plus every live socket event since - so it is current
   * exactly as long as that stream has had no gap, and it says nothing about a clock. It used to be
   * trusted for five minutes after its load, which is a proof of nothing: a salon open across a
   * background lost every message posted while the socket was paused (they arrive as pushes, which
   * write no salon row), and showed none of them until the five minutes ran out. Measured on a
   * Mi 9T, 2026-10-01. An entry now leaves this map only through an event that makes it stale -
   * {@link noteLiveStreamTransition}, a deletion, a kick, a Graine repair.
   */
  const channelHistoryLoadedAt = new SvelteMap<string, { loadedAt: number; userId: string }>();
  /** Orders overlapping history loads of one salon: only the latest started merges its page. */
  const salonLoadGenerations = createLoadGenerations();
  /**
   * The generation of the salon load that last RAISED the skeleton, which is the one that lowers it.
   * Not "the latest load of that salon": a newer load started while the salon is NOT on screen (a
   * Graine repair after the reader switched away) raises nothing, so the superseded load that did
   * would otherwise leave `isLoadingHistory` up for good.
   */
  let salonSkeletonOwner = 0;
  /**
   * The salon whose load raised the skeleton, or `null` for a load with no salon identity (the DM
   * path). A load issued at the tap raises it BEFORE its salon is selected, and a second press within
   * the frame can select another salon: the skeleton is shown only on the salon it was raised for.
   */
  let skeletonSalon: string | null = null;
  /**
   * THE SKELETON HAS ONE OWNER MODEL, KEYED BY THE CONVERSATION IT IS FOR: a salon load owns
   * `isLoadingHistory` + `skeletonSalon` (the last raiser lowers it, `salonSkeletonOwner`), and a
   * discussion load - owner or joiner - holds ONE entry naming its conversation in this list. The
   * getter shows a skeleton only for the selected conversation: the salon's flag when it is the
   * selected salon, a hold when its conversation is the selected one. So neither kind can lower or
   * raise the other's, and a hold of a conversation the reader has left is never shown on the next.
   */
  let heldDiscussions = $state<string[]>([]);
  /** Raises the skeleton of `contactName` for one discussion load; returns the one-shot release. */
  function holdDiscussionSkeleton(contactName: string): () => void {
    heldDiscussions = [...heldDiscussions, contactName];
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const at = heldDiscussions.indexOf(contactName);
      if (at >= 0) heldDiscussions = heldDiscussions.filter((_, i) => i !== at);
    };
  }
  /**
   * How many times a salon copy was declared stale ({@link invalidateChannelHistoryCache}): the
   * declarations made for EVERY salon (a stream transition) plus the ones made for this salon alone
   * ({@link staleDeclarationsOf}) - another salon's declaration says nothing about this one's page
   * (it used to count, and a salon opened while a neighbour was invalidated fetched its page again
   * for nothing, S17 2026-11-20). A load in flight is JOINED by a second non-forced load of the same salon only when its
   * request has not left yet, or left after the last such declaration - then its page already
   * answers whatever made the copy stale (a stream gap, a seed that arrived), and a second request
   * would only download and decode the same 200 rows again and supersede the first.
   *
   * Measured on the Mi 9T (2026-10-14): a salon tapped as soon as its row is drawn, while the live
   * stream comes back and the community listing ends, fetched its 116 kB page two or three times;
   * the extra copies cost ~3 s before the first message at 1x.
   */
  let staleEverywhere = 0;
  const staleBySalon = new SvelteMap<string, number>();
  /** The declarations that concern `channelConversationId`'s copy: every-salon ones plus its own. */
  function staleDeclarationsOf(channelConversationId: string): number {
    return staleEverywhere + (staleBySalon.get(channelConversationId) ?? 0);
  }
  /** The load of each salon still in flight: its request's declaration count (`null`: not sent). */
  const salonLoadsInFlight = new SvelteMap<
    string,
    { sentAt: number | null; generation: number; done: Promise<void> }
  >();
  /**
   * The rows of each salon drawn from the store that no server page has confirmed yet (F4).
   *
   * OWNED BY THE SALON, NOT BY THE LOAD THAT DREW THEM. A load that drew the copy and was then
   * superseded never merges, and the newer load finds those rows already in memory and draws nothing -
   * so when the draw was the load's own, NEITHER withdrew a row the server no longer serves, and a
   * refused or deleted message stayed on screen (GRAINE-AUTH-1, 2026-10-22). Whichever load merges
   * withdraws every row here its page does not name, then clears the entry.
   */
  const salonRowsDrawnUnconfirmed = new SvelteMap<string, SvelteSet<string>>();

  /**
   * The sign-out half of `salonRowsDrawnUnconfirmed`: the ending account's unconfirmed draws go with
   * its conversations, so its failed load can never withdraw a row from the next account's page.
   */
  function forgetUnconfirmedSalonDraws(): void {
    Log.d('CHANNEL', `forgetting ${salonRowsDrawnUnconfirmed.size} salon(s) of unconfirmed draws`);
    salonRowsDrawnUnconfirmed.clear();
  }

  function invalidateChannelHistoryCache(channelConversationId?: string) {
    // EVERY DECLARATION IS SAID, because it is the only thing that can make a load unjoinable: one
    // open that fetched the same page several times (S17, 2026-11-20) left no line naming who
    // declared the salon stale in between, so the overlap could not be named from the log.
    Log.d(
      'CHANNEL',
      `history of ${channelConversationId ? channelConversationId.slice(0, 16) : 'every salon'} declared stale (${
        salonLoadsInFlight.size
      } load(s) in flight)`
    );
    if (channelConversationId) {
      staleBySalon.set(channelConversationId, (staleBySalon.get(channelConversationId) ?? 0) + 1);
      channelHistoryLoadedAt.delete(channelConversationId);
    } else {
      staleEverywhere++;
      channelHistoryLoadedAt.clear();
    }
  }

  /**
   * The live stream went down or came back, and every salon copy held against it is stale.
   *
   * BOTH TRANSITIONS COUNT. Losing the socket is the gap itself: whatever a peer posts until it
   * returns reaches this device as a push at best, which renders a banner and writes no salon row.
   * Regaining it does not close a gap opened by a page loaded WHILE it was down, because what was
   * posted between that page and the reconnect is in neither. So both clear every entry, and the
   * reconnect also reloads the salon on screen - the only one a reader is looking at, and the only
   * one nothing else would reload: re-tapping the open salon from its notification selects nothing
   * new. Every other salon is reloaded by its own next selection.
   *
   * @param connected whether the live stream is up after this transition.
   */
  async function noteLiveStreamTransition(connected: boolean, ctx: ConversationContext) {
    invalidateChannelHistoryCache();
    if (!connected) {
      // A delete or an edit made while the stream is down reaches this device by no path, and a
      // stored copy would stay drawn over it: nothing is proven again until the answer that follows
      // the return (below). Deterministic, no timer.
      withdrawAllSalonLastMessageProofs(conversations);
      return;
    }
    // WHAT ARRIVED WHILE THE SOCKET WAS DOWN reached no salon row and so raised no badge. The server
    // counted it against the reader's marks; ask before anything else, for every salon.
    const { channelService } = await import('$lib/services/ChannelService');
    await reconcileSalonUnreadFromServer({
      conversations,
      // The salon being READ, not the bare selection (`conversationBeingRead`).
      selectedId: conversationBeingRead(selectedContact),
      userId: ctx.userId,
      fetchCounts: () => channelService.listUnreadCounts(),
      settleOwedMarks: () =>
        flushSalonReadMarks(ctx.userId, (id, at, serverAt) =>
          channelService.advanceReadMark(id, at, serverAt)
        ),
      log: ctx.log,
      reason: 'live stream back',
    });
    const open = selectedContact;
    if (!open || !isChannelConversationId(open)) return;
    ctx.log(`[CHANNEL] live stream back - reloading open salon ${open.slice(8, 16)}`);
    await loadChannelHistory(open, ctx);
  }

  let mobileConvoHistoryClose: OverlayClose | null = null;
  let drawerHistoryClose: (() => void) | null = null;
  /** What the app owns OUTSIDE this composable that leaving a thread ends (the salon selection). */
  let threadLeftListener: (() => void) | null = null;

  /**
   * Registers the teardown that leaving a thread owes outside this composable. ONE listener, called
   * by BOTH exits - the in-app back and the history close (Android's Back, the iOS edge swipe): the
   * salon row stayed highlighted after a Back because only the in-app back cleared it.
   */
  function onThreadLeft(listener: () => void) {
    threadLeftListener = listener;
  }

  /** The state every way out of a thread ends: the selection, the drawer, the landing, the salon. */
  function leaveThread(reason: 'back' | 'navigation' = 'back') {
    // Backing out of the thread ends any landing, or the target would be re-selected instantly.
    // A NAVIGATION out of the thread ends it too, EXCEPT while the landing's OWN route request is in
    // flight (`notifNav.routing`, set around that `goto` alone): then the navigation is that
    // request (a tap on a notification while another conversation is open drains this very overlay
    // in `beforeNavigate`), and ending the landing
    // there lost the tap - the page arrived on the right tab with nothing selected and nothing
    // logged (Mi 9T, 2026-12-09). Once the landing has ARRIVED, a navigation is the reader walking
    // away by hand and releases it, or a later return to the tab would re-open the target.
    if (reason === 'back' || !notifNav.routing) endLandingUnlessTarget(null);
    else if (notifNav.pending) {
      Log.d(
        'conversations',
        `a navigation closed the thread; the landing for ${notifNav.pending.slice(0, 8)}... stays pending`
      );
    }
    selectedContact = null;
    isConversationDrawerOpen = false;
    threadLeftListener?.();
  }
  let sidePanelHistoryClose: (() => void) | null = null;

  /** Records the open conversation against the history entry a navigation is leaving. */
  function rememberConversationOnEntry(name: string) {
    const key = currentEntryKey();
    if (key === undefined) {
      Log.w('conversations', 'no history entry key: the open conversation is not carried');
      return;
    }
    const memory = memoryFor(key);
    memory.conversation = name;
    memory.conversationSection =
      typeof window === 'undefined' ? undefined : sectionOf(window.location.pathname);
    Log.d('conversations', `entry ${key} left on conversation ${name.slice(0, 8)}...`);
  }

  function ensureMobileConvoHistory() {
    if (!isMobileOverlayLayout() || !selectedContact || mobileConvoHistoryClose) return;
    mobileConvoHistoryClose = (reason) => {
      mobileConvoHistoryClose = null;
      // A NAVIGATION OUT OF THE THREAD (a shared post opened from it) drains this overlay, and the
      // thread closes with it. The conversation is carried on the entry being left, explicitly, so
      // the Back that returns to this entry reopens it instead of the list (owner report,
      // 2026-12-03). Only a navigation: the reader's own Back is meant to land on the list.
      if (reason === 'navigation' && selectedContact) rememberConversationOnEntry(selectedContact);
      // IT ENDS THE LANDING, FOR THE REASON `goBackToMenu` ALREADY SPELLS OUT: "or the target would
      // be re-selected instantly". There are two ways out of a thread - the in-app back control,
      // which goes through `goBackToMenu`, and the HARDWARE Back press, which arrives here - and
      // only one of them ended it. So Back out of a notification landing deselected the
      // conversation and the landing effect immediately put it back.
      //
      // MEASURED ON AN ANDROID HANDSET 2026-09-21: after the tap, the first Back press left the app
      // in the foreground still showing the conversation, and the second exited. Nothing on screen
      // said a press had been consumed at all.
      leaveThread(reason ?? 'back');
    };
    pushHistoryOverlay(mobileConvoHistoryClose);
  }

  function ensureDrawerHistory() {
    if (!isMobileOverlayLayout() || !isConversationDrawerOpen || drawerHistoryClose) return;
    drawerHistoryClose = () => {
      drawerHistoryClose = null;
      isConversationDrawerOpen = false;
    };
    pushHistoryOverlay(drawerHistoryClose);
  }

  function ensureSidePanelHistory() {
    if (!isMobileOverlayLayout() || !sidePanel || sidePanelHistoryClose) return;
    sidePanelHistoryClose = () => {
      sidePanelHistoryClose = null;
      sidePanel = null;
    };
    pushHistoryOverlay(sidePanelHistoryClose);
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  /**
   * Resolves the open conversation synchronously.
   *
   * READ BY KEY, NEVER BY ITERATION. `SvelteMap.get(key)` tracks that key's own source - bumped when
   * the key is set to a new value or deleted - plus the map's version while the key is absent, so it
   * also sees the conversation arrive. Iterating the map, which this used to do, subscribes to EVERY
   * key's source: a message landing in any of a heavy account's ~220 conversations and salons re-ran
   * this, handed ChatArea a new object, and regrouped the open thread's whole history (`groupMessages`,
   * the seen-by pass, the poll parse, the unread count) - several full passes over a 5k-message thread
   * per frame received elsewhere. Every write path stores a NEW object (`set(key, { ...convo, ... })`),
   * which is what a key source compares; a same-object `set` never notified anybody, iterated or not.
   *
   * Shallow-clones the entry so prop consumers (ChatArea on Android WebView) see a fresh reference
   * whenever the open conversation itself changes.
   */
  const currentConvo = $derived.by(() => {
    const key = selectedContact;
    if (!key) return null;
    const v = conversations.get(key);
    if (!v) return null;
    return { ...v, messages: v.messages };
  });

  /**
   * Clears selection when the map no longer has the key (reload, migration, channel kick).
   * `$effect.root` - this composable is instantiated at module load in `globalChatSingleton`.
   *
   * A key absent from the map does NOT always mean the conversation is gone: the map is emptied
   * and rebuilt wholesale by the IndexedDB restore, and pruned on every community refetch, so a
   * deep-link target is routinely missing for as long as a network round trip. Clearing then is
   * what left every deep link in the right tab with nothing open. While the target is still being
   * landed the selection is kept, and the landing itself decides when to give up.
   */
  $effect.root(() => {
    $effect(() => {
      const key = selectedContact;
      if (!key) return;
      if (!conversations.has(key)) {
        if (notifNav.pending === key) return;
        // SAID OUT LOUD, because from the outside this is a tap that did nothing: a salon row the
        // sidebar still lists, selected and dropped in the same frame. A selection of a key the map
        // never had is the visible end of a row lost upstream (`restoreKeepsSalonRows.test.ts`).
        console.warn(
          `[SELECT] ${key.slice(0, 16)} is not in the conversation map - selection dropped, nothing opens`
        );
        selectedContact = null;
        sendError = '';
      }
    });
  });

  // ── Storage helpers ───────────────────────────────────────────────────────

  /** Persists a conversation's metadata row (see `toConversationMeta` for what it carries). */
  async function saveConversation(id: string, ctx: ConversationContext) {
    if (!ctx.storage) return;
    const convo = conversations.get(id);
    if (!convo) return;
    await ctx.storage.saveConversation(toConversationMeta(id, convo, ctx.userId));
  }

  /**
   * Settles what waits for the rows a page just loaded (`settlePendingFor`), in the background: an
   * edit, a deletion or a reaction parked against a row that STOOD - its write onto that row failed,
   * and its frame was acknowledged - is written by nothing else until that row is written again,
   * which a stored row never is (third review of #3851). One indexed read per page; settling twice
   * changes nothing.
   */
  function settleLoadedRows(
    contactName: string,
    id: string,
    ctx: ConversationContext,
    rows: readonly { id: string }[]
  ): void {
    if (!ctx.storage || rows.length === 0) return;
    void trackStoreWork(ctx.storage, () =>
      settlePendingFor(
        {
          storage: ctx.storage,
          deviceKey: () => ctx.deviceKeyB64,
          // The page is stored under the group id and shown under the conversation's key.
          conversations: {
            get: () => conversations.get(contactName),
            set: (_key, value) => conversations.set(contactName, value),
          },
          messageReactions: ctx.messageReactions,
          log: ctx.log,
        },
        id,
        rows.map((row) => row.id)
      ).catch((e: unknown) => {
        console.error(
          `[PENDING] settling what waits for ${rows.length} loaded row(s) of ${id.slice(0, 8)}... threw - it stays kept:`,
          e
        );
      })
    );
  }

  /**
   * Renders the newest STORED page of a conversation into the map, with nothing fetched.
   *
   * Three callers now, and two of them held this block copied out verbatim: the `limit=1` fast path
   * when the server has nothing new, and the reload that follows a replay. The third is a
   * conversation whose group is gone, for which there is no other option at all.
   *
   * `page` is passed by the caller that has already read it, so extracting this costs no second
   * IndexedDB read on the path whose whole purpose is to be cheap.
   *
   * `supersedes` names the rows an EARLIER draw of this same load put on screen. Any of them that
   * fall below the window of this page are withdrawn: when the replay in between brought more than
   * a page, keeping them would leave a hole between the two windows that the scrollback never fills
   * (it pages below the OLDEST row in memory), and a row the replay edited or deleted down there
   * would stay stale. Withdrawing them gives exactly the screen a load that never drew first gives.
   *
   * @returns the rows of the page drawn, so a later draw of the same load can supersede them.
   */
  async function renderStoredPage(
    contactName: string,
    id: string,
    ctx: ConversationContext,
    page?: Awaited<ReturnType<NonNullable<ConversationContext['storage']>['getMessagesPage']>>,
    supersedes?: readonly ChatMessage[]
  ): Promise<ChatMessage[]> {
    if (!ctx.storage) return [];
    const stored =
      page ?? (await ctx.storage.getMessagesPage(id, ctx.deviceKeyB64, INITIAL_MESSAGES_PAGE));
    const msgs = await retroactivelyResolveHexIds(
      mapStoredMessagesToChatMessages(stored, ctx.userId),
      ctx.storage,
      id,
      ctx.deviceKeyB64
    );
    const current = conversations.get(contactName);
    if (!current) return msgs;
    let base = current.messages;
    if (supersedes && supersedes.length > 0 && msgs.length > 0) {
      const oldest = [...msgs].sort(compareMessageOrder)[0];
      const inPage = new SvelteSet(msgs.map((m) => m.id));
      const withdrawn = new SvelteSet(
        supersedes
          .filter((m) => !inPage.has(m.id) && compareMessageOrder(m, oldest) < 0)
          .map((m) => m.id)
      );
      if (withdrawn.size > 0) {
        ctx.log(
          `[HISTORY] ${id.slice(0, 8)}… ${withdrawn.size} early-drawn row(s) below the fresh page withdrawn`
        );
        base = base.filter((m) => !withdrawn.has(m.id));
      }
    }
    // MEMORY FIRST, THE STORE SECOND: while a catch-up window holds reaction writes
    // (`catchupWrites.ts`) the stored row can be BEHIND what a frame already applied, so a page
    // opened mid-drain must not replace the reactions memory holds with the stored ones. The two are
    // merged as the convergent set they are, pair by pair, the later state winning.
    for (const m of msgs) {
      const held = ctx.messageReactions.get(id, m.id);
      if (!held || held.length === 0) continue;
      m.reactions = mergeReactions(held, m.reactions ?? []) ?? held;
    }
    conversations.set(contactName, {
      ...current,
      messages: mergeMessagePage(base, msgs),
    });
    for (const m of msgs) {
      if (m.reactions && m.reactions.length > 0) ctx.messageReactions.set(id, m.id, m.reactions);
    }
    settleLoadedRows(contactName, id, ctx, msgs);
    return msgs;
  }

  /**
   * Opens a conversation's thread for a tile tap. While MLS is not ready (`localReady`, design 3) it
   * renders the newest STORED page only: no `ensureMls`, no history fetch, no replay - nothing here may
   * decrypt through the WASM or reach the server before `mlsReady`. Once MLS is ready it is the
   * ordinary network-plus-replay load. The restore's own replay of every conversation completes a
   * thread opened early, when it goes live.
   */
  async function openConversationThread(
    contactName: string,
    id: string,
    ctx: ConversationContext,
    mlsReady: boolean
  ): Promise<void> {
    if (mlsReady) {
      await loadHistoryForConversation(contactName, id, ctx);
      return;
    }
    ctx.log(`[HISTORY] ${id.slice(0, 8)}... opened at localReady - the stored page only`);
    try {
      // A SALON'S STORED PAGE IS A COPY THE SERVER PAGE MAY WITHDRAW FROM: it goes through the draw
      // that records its rows as unconfirmed, never through the DM read, whose rows are kept.
      if (isChannelConversationId(contactName)) {
        const refused = await drawStoredSalonPage(contactName, ctx, () =>
          salonLoadRefusal(contactName)
        );
        if (refused) {
          ctx.log(`[HISTORY] ${id.slice(0, 16)} salon copy not drawn at localReady: ${refused}`);
        }
        return;
      }
      await renderStoredPage(contactName, id, ctx);
    } catch (e) {
      ctx.log(`[HISTORY] stored page of ${id.slice(0, 8)}... failed at localReady: ${String(e)}`);
    }
  }

  /** Fetches and decrypts conversation history from the network, then reloads the latest page from IndexedDB. For channel conversations delegates to loadChannelHistory instead of MLS replay. */
  async function loadHistoryForConversation(
    contactName: string,
    id: string,
    ctx: ConversationContext,
    options?: { force?: boolean; atTap?: boolean }
  ) {
    // Channel conversations: load via REST API instead of MLS replay
    if (isChannelConversationId(contactName)) {
      await loadChannelHistory(contactName, ctx, options?.force, options?.atTap);
      return;
    }

    // ONE OPEN IS ONE LOAD, FOR A DISCUSSION TOO. The press, a notification landing and the
    // reconnect catch-up each start this load, and only the salon path used to join one in flight:
    // every opener of a discussion ran its own probe and replay of the same stream.
    //
    // A LOAD IN FLIGHT ANSWERS A SECOND NON-FORCED ONE ONLY WHEN IT IS THE SAME QUESTION ON THE SAME
    // LINK: same account, same row key, no stream change since it started (`staleEverywhere`) and
    // no reachability return since (`connectivity.reconnectCount`, bumped BEFORE any reconnect
    // listener runs, so the owed-archive replay never joins a request that left into the dead link).
    //
    // TERMINATION, STATED AT ITS REAL SIZE: the NETWORK part of a load ends with the link - it
    // answers, it rejects, or the link is declared offline (`connectivity.isOffline`), and from that
    // moment nothing joins it; the return then bumps the count, so the first open after it runs its
    // own load. What a join does NOT escape is a stuck storage or WASM step after the answer: that
    // holds the entry, and a fresh load would wait on the same lock, so joining loses nothing. No
    // clock decides any of it.
    const running = discussionLoadsInFlight.get(id);
    if (
      !options?.force &&
      running &&
      running.userId === ctx.userId &&
      running.contactName === contactName &&
      running.staleAt === staleEverywhere &&
      running.reconnects === connectivity.reconnectCount &&
      !connectivity.isOffline
    ) {
      ctx.log(
        `[HISTORY] ${id.slice(0, 8)}... load joins the one in flight (same account, no stream change or reconnect since it started)`
      );
      // A press joining a load started elsewhere still shows the skeleton until that load settles,
      // and lowers ONLY its own hold (see `holdDiscussionSkeleton`).
      const release =
        options?.atTap || selectedContact === contactName
          ? holdDiscussionSkeleton(contactName)
          : null;
      try {
        await running.done;
      } finally {
        release?.();
      }
      return;
    }
    const entry = {
      userId: ctx.userId,
      contactName,
      staleAt: staleEverywhere,
      reconnects: connectivity.reconnectCount,
      done: Promise.resolve(),
    };
    discussionLoadsInFlight.set(id, entry);
    entry.done = loadDiscussionHistory(contactName, id, ctx, options).finally(() => {
      if (discussionLoadsInFlight.get(id) === entry) discussionLoadsInFlight.delete(id);
    });
    await entry.done;
  }

  /**
   * The load of each discussion (by group id) still in flight, and the account, row key, stream
   * state and link it started in. A plain `Map`: nothing renders it, and a reactive one would make
   * the `$effect` of any caller re-run on every `set`.
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a registry, never read by a screen
  const discussionLoadsInFlight = new Map<
    string,
    {
      userId: string;
      contactName: string;
      staleAt: number;
      reconnects: number;
      done: Promise<void>;
    }
  >();

  /** The probe, replay and redraw of one discussion; the single owner behind `loadHistoryForConversation`. */
  async function loadDiscussionHistory(
    contactName: string,
    id: string,
    ctx: ConversationContext,
    options?: { force?: boolean; atTap?: boolean }
  ) {
    // A CONVERSATION WHOSE GROUP IS GONE HAS NO SERVER HISTORY, AND ASKING FOR IT COSTS A 403.
    //
    // The row is kept at `lifecycle: 'removed'` on purpose, so the UI can explain the absence
    // instead of a conversation silently vanishing - which means a real user really does open one,
    // and every open fired `GET /api/mls/history/<id>` at a group the server has soft-deleted and
    // refuses every read on. `fetchHistory` swallows any non-ok status into an empty page, so the
    // refusal was invisible in the app and visible only as a console error nobody could attribute.
    // Measured on DEL-2 and DEL-3, 2026-09-05: the request went out ELEVEN SECONDS after the
    // deletion the client itself had performed, so it is not a request that was already in flight.
    //
    // This is the same predicate the send path already uses for the same reason
    // (`sendChatMessage`'s "only hard block"): what is on disk is all there will ever be.
    if (conversations.get(contactName)?.lifecycle === 'removed') {
      await renderStoredPage(contactName, id, ctx);
      return;
    }

    // A FOLLOWER TAB DOES NOT DECRYPT A GROUP ITS MLS COPY DOES NOT HOLD - one the leader created
    // or joined for it after this tab loaded (`tabCommitDelegation.ts`). Its copy was loaded once and
    // will never hold that group, so a replay here could only fail every frame; the leader decrypts,
    // stores and relays (`message_added`), and this tab draws what the leader stored.
    if (getTabLeadership() === 'follower' && !holdsGroupState(ctx.ensureMls(), id)) {
      ctx.log(
        `[HISTORY] ${id.slice(0, 8)}... not held by this follower tab's copy - the leader's stored page is drawn, nothing replayed`
      );
      await renderStoredPage(contactName, id, ctx);
      return;
    }

    const releaseSkeleton =
      selectedContact === contactName ? holdDiscussionSkeleton(contactName) : null;
    // The rows the fast path drew before the probe, which the reload after a replay supersedes.
    let drawnFirst: ChatMessage[] = [];
    try {
      // Fast-path: when user clicks a conversation, probe the server cursor with `limit=1`.
      // If there is nothing new, skip the heavy decrypt/replay.
      //
      // THE STORED PAGE IS DRAWN BEFORE THE PROBE, NOT AFTER IT. The probe answers "is there
      // anything newer than what this device holds", and a notification tap is exactly the case
      // where the answer is yes - so the page waited for the probe AND the whole replay behind it,
      // and the reader looked at an empty thread over history that was already on disk (Mi 9T,
      // cold landing: ~0.7 s between the pane and its first row, docs/wiki/frontend/
      // notification-to-conversation-latency.md). The replay below merges what it adds into this
      // page (`mergeMessagePage`), so drawing first changes WHEN the held rows appear, never which.
      if (!options?.force && ctx.storage) {
        const cursor = readHistoryStreamCursor(ctx.userId, id);
        if (cursor) {
          const existingPage = await ctx.storage.getMessagesPage(
            id,
            ctx.deviceKeyB64,
            INITIAL_MESSAGES_PAGE
          );
          // If local DB is empty, let `replayConversationHistory` handle cursor reset safely.
          if (existingPage.length > 0) {
            drawnFirst = await renderStoredPage(contactName, id, ctx, existingPage);
            ctx.log(
              `[HISTORY] ${id.slice(0, 8)}… stored page drawn (${existingPage.length} row(s)) before the server probe`
            );
            try {
              const probe = await ctx.ensureMls().fetchHistory(id, cursor, 1);
              if (probe.rows.length === 0) {
                return;
              }
            } catch (e) {
              // Not a decision: the replay below asks the server itself and reports its own
              // failure. This line is all that is left of the probe's.
              ctx.log(
                `[HISTORY] ${id.slice(0, 8)}… probe failed (${String(e)}), replaying in full`
              );
            }
          }
        }
      }

      // Fetch from network → decrypt → save to DB (no direct UI update).
      // The replay runs in a bulk-ingest window; its progress markers are committed by the helper
      // once a checkpoint that started after the replay LANDED, and never when that checkpoint
      // fails. The page below is drawn without waiting for the disk.
      try {
        await withMlsBulkIngest(
          ctx.ensureMls(),
          () =>
            replayConversationHistory({
              mlsService: ctx.ensureMls(),
              id,
              contactName,
              userId: ctx.userId,
              deviceKey: () => ctx.deviceKeyB64,
              storage: ctx.storage,
              getConversation: (name) => conversations.get(name),
              setConversation: (name, next) => conversations.set(name, next),
              saveConversation: (name) => saveConversation(name, ctx),
              messageReactions: ctx.messageReactions,
              log: ctx.log,
            }),
          (commit) => commit()
        );
        // Reload from DB so display reflects the latest saved state
        await renderStoredPage(contactName, id, ctx, undefined, drawnFirst);
      } catch (e) {
        // Previously unhandled: this call is fired with `void` by every caller, so a throw here
        // (network hiccup, decrypt error, IndexedDB contention - all realistic during a
        // cold-started app's many concurrent init steps) left `conversation.messages` never
        // updated, with NOTHING logged anywhere - the empty conversation this leaves behind had
        // no trace of why. `isLoadingHistory` still clears via `finally` below, so the skeleton
        // stops showing regardless, which is exactly what made this indistinguishable from a
        // conversation that genuinely has no history.
        ctx.log(`[HISTORY] History load failed (${id.slice(0, 8)}…): ${String(e)}`);
      }
    } finally {
      releaseSkeleton?.();
    }
  }

  /**
   * Draws a salon's last page from this device's store, before its server page (F4 of
   * community-open-budget). Only on the first draw of the salon in this process - a salon already in
   * memory has newer rows than any copy - and only for the load still the latest. The rows it draws
   * join `salonRowsDrawnUnconfirmed`, which the next server page merged confirms or withdraws.
   *
   * Never fatal: a store that cannot be read costs the early draw, said in the log, and the server
   * page draws the salon as it always did.
   */
  async function drawStoredSalonPage(
    channelConversationId: string,
    ctx: Pick<ConversationContext, 'storage' | 'deviceKeyB64' | 'userId' | 'log'>,
    refusal: () => string | null
  ): Promise<string | null> {
    const salonTag = channelConversationId.slice(0, 16);
    const refuse = (why: string): string => {
      Log.d('CHANNEL', `${salonTag} stored page not drawn - ${why}`);
      return why;
    };
    if (!ctx.storage) return refuse('no local store');
    if (conversations.get(channelConversationId)?.messages.some((m) => !m.status)) {
      return refuse('rows already on screen');
    }
    const refusedBefore = refusal();
    if (refusedBefore) return refuse(refusedBefore);
    // A LOAD THAT STARTS DURING THE READ MAY ALSO END DURING IT, leaving nothing in flight and, for
    // an emptied salon, nothing on screen: the generation is what still says it ran.
    const generation = salonLoadGenerations.latestOf(channelConversationId);
    const stored = await readStoredSalonPage({
      storage: ctx.storage,
      salonId: channelConversationId,
      deviceKeyB64: ctx.deviceKeyB64,
      limit: INITIAL_MESSAGES_PAGE,
      log: ctx.log,
    });
    // A store that cannot be read costs the early draw (said by the helper): the server page draws.
    if (!stored) return 'the store could not be read';
    // An empty stored page is every first open of a salon: nothing to draw is no event, and the
    // server page that follows is what draws (and logs) the salon.
    if (stored.length === 0) return 'no stored copy';
    if (salonLoadGenerations.latestOf(channelConversationId) !== generation) {
      return refuse('a load of this salon started during the read');
    }
    const refusedAfter = refusal();
    if (refusedAfter) return refuse(refusedAfter);
    const current = conversations.get(channelConversationId);
    if (!current) return refuse('the salon left memory meanwhile');
    const drawn = mapStoredMessagesToChatMessages(stored, ctx.userId);
    conversations.set(channelConversationId, {
      ...current,
      messages: mergeMessagePage(current.messages, drawn),
    });
    const pending = salonRowsDrawnUnconfirmed.get(channelConversationId) ?? new SvelteSet<string>();
    for (const m of drawn) pending.add(m.id);
    salonRowsDrawnUnconfirmed.set(channelConversationId, pending);
    ctx.log(
      `[CHANNEL] ${salonTag} stored page drawn (${drawn.length} row(s)) before the server page`
    );
    return null;
  }

  /**
   * Why a reader that is not a load may not draw the salon's copy: a load of it is in flight (it
   * draws the copy itself) or has completed (the server page is newer than the copy, and the cached
   * load would never withdraw it). `null` when neither.
   */
  function salonLoadRefusal(channelConversationId: string): string | null {
    if (salonLoadsInFlight.has(channelConversationId)) return 'a load of this salon is in flight';
    if (channelHistoryLoadedAt.has(channelConversationId)) {
      return 'a load of this salon already completed';
    }
    return null;
  }

  /**
   * Replaces a salon's stored page with the page the server just gave (F4). The store is a COPY of
   * the last page drawn, never a source: what it held is deleted only now, once a newer page is in
   * hand, so an open that fails keeps the last one for the next open (and offline). `page` is the
   * server's rows alone: the caller has taken the older-messages notice out, and an unsent echo is
   * never in a server page. An empty page empties the copy.
   */
  async function storeSalonPage(
    channelConversationId: string,
    page: readonly ChatMessage[],
    ctx: ConversationContext
  ): Promise<void> {
    if (!ctx.storage) return;
    const rows: StoredMessage[] = page.map((m) => ({
      id: m.id,
      conversationId: channelConversationId,
      senderId: m.senderId,
      content: m.content,
      timestamp: m.timestamp.getTime(),
      ...(m.serverTimestamp !== undefined ? { serverTimestamp: m.serverTimestamp } : {}),
      ...(m.isEdited ? { isEdited: true } : {}),
      ...(m.editedAt ? { editedAt: m.editedAt.getTime() } : {}),
      ...(m.isDeleted ? { isDeleted: true } : {}),
      ...(m.everyoneVouched ? { everyoneVouched: true } : {}),
    }));
    // THE PARENT ROW FIRST: the salon listing builds a salon's conversation in MEMORY only
    // (`useChannelWorkspaces`), so the row of a salon this device meets for the first time is not on
    // disk yet when its first page lands. Up to SQLite v22 `messages.conversation_id` was a foreign
    // key onto `conversations` (measured on the iPhone 12, 2026-10-30: `FOREIGN KEY constraint
    // failed` right after a new device's placeholder); v23 dropped it, and the row still goes first.
    try {
      await saveConversation(channelConversationId, ctx);
      await ctx.storage.deleteMessagesForConversation(channelConversationId);
      if (rows.length > 0) await ctx.storage.saveMessages(rows, ctx.deviceKeyB64);
    } catch (e) {
      ctx.log(
        `[CHANNEL] page of ${channelConversationId.slice(0, 16)} not stored - the next open waits for the server: ${String(e)}`
      );
    }
  }

  /**
   * Loads a salon's history from the server, the source of truth, after drawing the last page this
   * device stored for it (F4). The stored page is a copy the server page replaces: every row drawn
   * from it that the server page does not name is withdrawn, whatever its place in the window.
   */
  async function loadChannelHistory(
    channelConversationId: string,
    ctx: ConversationContext,
    force = false,
    atTap = false
  ) {
    const { channelService } = await import('$lib/services/ChannelService');
    const { decodeChannelMessagePage, UnreadableRowTally, V1_SESSION_NOT_HELD } =
      await import('$lib/utils/chat/channelCrypto');
    const { olderMessagesNotice, olderMessagesNoticeId, keepNoticeOnTop } =
      await import('$lib/utils/chat/olderMessagesNotice');

    const rawId = channelConversationId.replace(/^channel_/, '');
    const convo = conversations.get(channelConversationId);
    if (!convo) return;

    // Current until an event says otherwise - see `channelHistoryLoadedAt`.
    const cached = channelHistoryLoadedAt.get(channelConversationId);
    if (!force && cached && cached.userId === ctx.userId) return;

    // A LOAD OF THIS SALON STILL IN FLIGHT ANSWERS THIS ONE when nothing was declared stale after its
    // request left (see `staleDeclarationsOf`): joined, not repeated.
    const running = salonLoadsInFlight.get(channelConversationId);
    if (
      !force &&
      running &&
      (running.sentAt === null || running.sentAt === staleDeclarationsOf(channelConversationId))
    ) {
      ctx.log(
        `[CHANNEL] history load of ${channelConversationId.slice(0, 16)} joins the one in flight (${running.sentAt === null ? 'not sent yet' : 'sent after the last stale mark'})`
      );
      // A press joining a load started in the background (the listing's end, a reconnect) still
      // shows the skeleton: the joined load becomes its owner, and lowers it when its page is in.
      if (atTap || selectedContact === channelConversationId) {
        isLoadingHistory = true;
        salonSkeletonOwner = running.generation;
        skeletonSalon = channelConversationId;
      }
      await running.done;
      return;
    }
    // ONLY THE LATEST LOAD STARTED FOR THIS SALON MAY MERGE (found reviewing #1761). The page is
    // authoritative for its window, so an older load finishing last would drop a row a newer one
    // had just decoded - see `loadGenerations.ts` for the exact sequence. Not a refetch afterwards:
    // that was the heal that hid the race.
    const generation = salonLoadGenerations.begin(channelConversationId);
    // A LOAD THAT STARTS IS A DECISION, and the reason it did not join is the answer to "why did one
    // open fetch the page twice": `force`, the press, and what the load in flight was (sent before
    // the last stale declaration, or none at all).
    ctx.log(
      `[CHANNEL] history load of ${channelConversationId.slice(0, 16)} starts (generation ${generation}, ${
        force ? 'forced' : atTap ? 'at the tap' : 'not forced'
      }, ${
        running
          ? `the one in flight is not joined: stale declaration ${staleDeclarationsOf(channelConversationId)} is newer than its request`
          : 'none in flight'
      })`
    );
    let finishLoad: () => void = () => {};
    const inFlight = {
      sentAt: null as number | null,
      generation,
      done: new Promise<void>((resolve) => (finishLoad = resolve)),
    };
    salonLoadsInFlight.set(channelConversationId, inFlight);
    // `atTap`: the request leaves on the press, BEFORE the pane that will show this salon is mounted
    // (the selection follows the pressed row's frame). The skeleton is raised all the same, so the
    // pane mounts onto it instead of onto an empty list.
    const isSelected = atTap || selectedContact === channelConversationId;
    if (isSelected) {
      isLoadingHistory = true;
      salonSkeletonOwner = generation;
      skeletonSalon = channelConversationId;
    }

    // ENDS THE LOAD AS OTHERS SEE IT, once: out of the in-flight map, joiners released, the skeleton
    // lowered. Called when the page is drawn with rows still waiting for their seed, and always at
    // the end.
    let loadSettled = false;
    const settleLoad = () => {
      if (loadSettled) return;
      loadSettled = true;
      if (salonLoadsInFlight.get(channelConversationId) === inFlight) {
        salonLoadsInFlight.delete(channelConversationId);
      }
      finishLoad();
      // The load that raised the skeleton last lowers it: a superseded load leaves it to a newer one
      // that raised it again, never to one that did not (see `salonSkeletonOwner`).
      if (salonSkeletonOwner === generation) {
        isLoadingHistory = false;
        salonSkeletonOwner = 0;
        skeletonSalon = null;
      }
    };

    // WHAT MOVES LIVE WHILE THE PAGE IS IN HAND IS NEWER THAN THE PAGE, from the moment its request
    // leaves (below, with no await before it) until the deferred pass ends: a row removed live is
    // never put back (`salonRemovals.ts`), and a tally voted live is never rewound (`pollStore`).
    const removals = watchSalonRemovals();
    const pollMark = pollWriteMark();
    try {
      // Nothing to hydrate: a Graine seed is already in the local store or it is not, and the
      // server holds none to fetch. A row this device has no seed for is REPORTED unreadable by
      // `decodeChannelMessagePage` rather than silently skipped, and repaired by WP-33.
      //
      // THE READ MARKS COME WITH EVERY LOAD, beside the page they describe: the live `channel.read`
      // events only carry what moved while this device was connected, so a load is the one moment
      // the whole picture can be taken. Their failure costs the "Lu par" row and nothing else - the
      // page still loads, and the next load asks again.
      inFlight.sentAt = staleDeclarationsOf(channelConversationId);
      // SETTLED INTO A VALUE, so the request may fail while the stored page is still being read
      // without an unhandled rejection; its failure is rethrown below, where it always was.
      const pageRequest = Promise.all([
        channelService.listMessages(rawId, 200),
        channelService.listReadMarks(rawId).catch((e) => {
          console.warn(
            `[CHANNEL_READ] read marks of ${rawId.slice(0, 8)} not loaded - who read what stays` +
              ` unknown here until the next load: ${String(e)}`
          );
          return undefined;
        }),
      ]).then(
        (answer) => ({ ok: true as const, answer }),
        (error: unknown) => ({ ok: false as const, error })
      );
      // THE STORED PAGE IS DRAWN WHILE THE SERVER PAGE IS ON THE WIRE (F4): the request has left.
      await drawStoredSalonPage(channelConversationId, ctx, () =>
        salonLoadGenerations.isLatest(channelConversationId, generation)
          ? null
          : 'a newer load started meanwhile'
      );
      const settledPage = await pageRequest;
      if (!settledPage.ok) throw settledPage.error;
      const [rows, rawMarks] = settledPage.answer;
      // DECODED ONLY ONCE NO LISTING CAN STILL ENTER THIS SALON: a row missing its seed asks for it
      // on the community's key group, which a listing still in flight may not have registered yet
      // (`whenSalonEntryDecided`). The page was fetched meanwhile, so an entered salon waits nothing.
      // Said ONCE per salon per session: it is the decision (the page waited for an entry), and the
      // same salon re-reading on every open repeated it (5 lines in one measured row).
      if ((await whenSalonEntryDecided(rawId)) && !salonEntryDecisionNoted.has(rawId)) {
        salonEntryDecisionNoted.add(rawId);
        ctx.log(`[CHANNEL] page of ${rawId.slice(0, 8)} decoded after its salon entry was decided`);
      }
      // ROWS WHOSE SEED IS HELD ARE DRAWN NOW; ROWS WHOSE SEED IS MISSING WAIT FOR THE KEY GROUP'S
      // DRAIN (1.6.11 logs, 2026-11-14). A seed minted while this device was away is a frame in its
      // pending queue, and a page decoded before the queue was listed read those rows `missing seed`,
      // warned, asked, and drew them only at the re-read the drain's end announced. The seed store is
      // the discriminator: what it holds now is decoded at once - offline or on a socket still
      // reconnecting, exactly as before - and only what it lacks is held, unwarned and unasked, until
      // the drain is proven (`salonKeysNow`). After it a missing seed is one this device was never
      // sent, and the warning and the request say something true.
      const keys = salonKeysNow(rawId);
      const pageRows = Array.isArray(rows) ? rows : [];
      const meLower = ctx.userId.toLowerCase();
      const deferred = keys.kind === 'draining' ? new SvelteSet<number>() : undefined;
      const tally = new UnreadableRowTally(rawId);
      // The page's signatures cost ONE engine call, not one per row (F7).
      const decodedRows = await decodeChannelMessagePage(rawId, pageRows, meLower, tally, deferred);
      tally.report();
      // ONCE per salon, from this load's own count: rows under a v1 session this device does not
      // hold are gone for good here (section 21.7), and a silent gap reads as a bug. Never a deferred
      // row: an unsigned v1 row is refused by its class, not by a missing seed.
      const v1Dropped = tally.rowsOf(V1_SESSION_NOT_HELD);
      const deferredIds = new SvelteSet([...(deferred ?? [])].map((i) => String(pageRows[i].id)));

      /**
       * Reads the decoded rows at `indices` into what a merge takes: the message bubbles, their
       * edits, their poll tallies and the client ids of this device's own rows. A reaction lands as it
       * is read - merged by the same last-write-wins rule everywhere, so the order the page is read in
       * cannot change the result, including a reaction read before the message it lands on.
       */
      const readRows = (indices: Iterable<number>) => {
        const loaded: ChatMessage[] = [];
        // Server row id -> the client UUID its author sealed inside it (own rows only, see below).
        const clientIdOf = new SvelteMap<string, string>();
        const edits: DecodedChannelEdit[] = [];
        // Applied only once this load is known to be the latest: a superseded load read its rows
        // EARLIER, and a page's tally overwrites one as old - so its tallies would undo the newer load's.
        const pollMetas: [string, ChannelPollMeta][] = [];
        for (const i of indices) {
          const msg = pageRows[i];
          const decoded = decodedRows[i];
          if (!decoded) continue;
          // Taken for EVERY opened row, before anything may skip it: a live row parked for its seed
          // is owed one decision, by the first reader that opens it (`owedLiveFrames.ts`).
          const owedLive = takeOwedLiveDecision(rawId, String(msg.id), 'the history load');
          // Removed live since the request left: the server holds it no more, whatever the page says.
          if (removals.has(String(msg.id))) continue;
          // A reaction is a row of its own now (WP-40): it changes a bubble instead of being one.
          if (decoded.kind === 'reaction') {
            const r = decoded.reaction;
            const changed = applyChannelReactionFrame(
              r.targetMessageId,
              r.senderId,
              r.emoji,
              r.at,
              r.removed
            );
            // A page raises nothing - except for the one row that arrived LIVE before its seed.
            owedLive?.(r, changed);
            continue;
          }
          // An edit is a row of its own as well: collected and applied once the page is built, so
          // it lands whatever order the rows came in.
          if (decoded.kind === 'edit') {
            edits.push(decoded.edit);
            continue;
          }
          // Seed the live poll tally from the server row, keyed by the server id.
          if (msg.poll) pollMetas.push([String(msg.id), msg.poll]);
          if (decoded.message.isOwn && decoded.message.clientMessageId) {
            clientIdOf.set(decoded.message.id, decoded.message.clientMessageId);
          }
          loaded.push({
            id: decoded.message.id,
            senderId: decoded.message.senderId,
            content: decoded.message.content,
            timestamp: decoded.message.timestamp,
            serverTimestamp: decoded.message.serverTimestamp,
            isOwn: decoded.message.isOwn,
            isSystem: decoded.message.isSystem,
            ...(decoded.message.everyoneVouched ? { everyoneVouched: true } : {}),
          });
        }
        return { loaded, clientIdOf, edits, pollMetas };
      };

      /**
       * THIS DEVICE'S OWN ECHOES THE PAGE ALREADY HOLDS are re-keyed to the server's row first, so the
       * merge sees ONE row. It is the proof that settles an echo whose POST reply was lost or carried
       * no id and whose frame never came (WP-OFF-2) - no clock involved. Only the author's own rows
       * can match: `isOwn` is the row's proven sender. The page is also the proof the server holds
       * them: whatever the unsent ledger still keeps for them (a POST reply lost, a previous page
       * life killed mid-send) must not come back.
       */
      const settleOwnEchoes = (
        current: Conversation,
        rowsRead: readonly ChatMessage[],
        clientIdOf: ReadonlyMap<string, string>
      ): Conversation => {
        let reKeyed = current.messages;
        for (const row of rowsRead) {
          const clientId = clientIdOf.get(row.id);
          if (!row.isOwn || !clientId) continue;
          reKeyed =
            nextEchoMessages(reKeyed, clientId, {
              kind: 'settled',
              serverId: row.id,
              ...(row.everyoneVouched ? { everyoneVouched: true } : {}),
            }) ?? reKeyed;
        }
        if (clientIdOf.size > 0) clearUnsentSalonTexts(ctx.userId, clientIdOf.values());
        if (reKeyed === current.messages) return current;
        ctx.log(`[SALON-ECHO] history load settled echo(es) of ${channelConversationId}`);
        return { ...current, messages: reKeyed };
      };

      /** The ids this load stored as the salon's page - the deferred pass adds its rows to them. */
      let storedPageIds: ReadonlySet<string> = new SvelteSet<string>();

      // THE PAGE AS THE STORE HOLDS IT NOW, merged once - every row but the deferred ones.
      {
        const { loaded, clientIdOf, edits, pollMetas } = readRows(pageRows.keys());
        const notice = olderMessagesNotice(channelConversationId, pageRows, v1Dropped);
        if (notice) loaded.push(notice);
        loaded.sort(compareMessageOrder);
        const loadedEdited = applyChannelEdits(loaded, edits, ctx.log);

        if (!salonLoadGenerations.isLatest(channelConversationId, generation)) {
          ctx.log(
            `[CHANNEL] history load of ${channelConversationId} superseded by a newer one - its page is not merged`
          );
          return;
        }
        for (const [messageId, meta] of pollMetas) setPollMetaFromPage(messageId, meta, pollMark);

        let current = conversations.get(channelConversationId);
        if (current) {
          current = settleOwnEchoes(current, loadedEdited, clientIdOf);
          // Same race as the DM path, and worse: decrypting 200 channel rows takes seconds, and every
          // live message posted meanwhile used to be discarded when this resolved.
          // The reader's OWN mark comes from the server and the owed queue, never from a belief the
          // device restored: one held above the server's stops the receipt from ever being posted.
          const readWatermarks = salonMarksAfterLoad(
            current.readWatermarks,
            rawMarks === undefined ? undefined : (parseReadWatermarks(rawMarks) ?? {}),
            ctx.userId,
            owedSalonReadMarks(ctx.userId)[channelConversationId]?.at,
            channelConversationId
          );
          // EVERY ROW DRAWN FROM THE STORE THAT THIS PAGE DOES NOT NAME IS WITHDRAWN (F4, review
          // 2026-10-15). The copy is a preview of the server's newest page, and the server HARD-deletes
          // a salon message (no tombstone), so a missing row is the only sign it is gone. The merge
          // alone cannot say it: memory is authoritative outside a page's window, so a deleted newest
          // row reads as a live arrival and an emptied salon's page removes nothing. A drawn row older
          // than a full page is withdrawn too: what lies between it and the page is unknown, and a row
          // shown across a hidden gap is worse than one fetched again on scroll. Only rows drawn from
          // the store and not yet confirmed - by THIS load or by one it superseded (see
          // `salonRowsDrawnUnconfirmed`): a message that arrived live after the draw is in neither.
          let base = current.messages;
          // The server's rows alone: the older-messages notice is not a message, and is never stored.
          const serverRows = loadedEdited.filter(
            (m) => m.id !== olderMessagesNoticeId(channelConversationId)
          );
          // A ROW STILL WAITING FOR ITS SEED IS NAMED BY THE PAGE all the same: the server holds it,
          // so a copy already on screen is neither withdrawn nor dropped by the merge's window.
          // One removed live since the request left is not: the server holds it no more.
          const waiting = new SvelteSet([...deferredIds].filter((id) => !removals.has(id)));
          const drawnUnconfirmed = salonRowsDrawnUnconfirmed.get(channelConversationId);
          salonRowsDrawnUnconfirmed.delete(channelConversationId);
          if (drawnUnconfirmed && drawnUnconfirmed.size > 0) {
            const inPage = new SvelteSet([...serverRows.map((m) => m.id), ...waiting]);
            const withdrawn = new SvelteSet([...drawnUnconfirmed].filter((id) => !inPage.has(id)));
            if (withdrawn.size > 0) {
              ctx.log(
                `[CHANNEL] ${channelConversationId.slice(0, 16)} ${withdrawn.size} stored row(s) the fresh page does not name withdrawn`
              );
              base = base.filter((m) => !withdrawn.has(m.id));
            }
          }
          const kept = waiting.size > 0 ? base.filter((m) => waiting.has(m.id)) : [];
          conversations.set(channelConversationId, {
            ...current,
            // FIRST after the merge too: a reload can hold rows older than this page (section 21.7).
            messages: keepNoticeOnTop(
              mergeMessagePage(base, [...loadedEdited, ...kept]),
              channelConversationId
            ),
            ...(readWatermarks !== undefined ? { readWatermarks } : {}),
          });
          channelHistoryLoadedAt.set(channelConversationId, {
            loadedAt: Date.now(),
            userId: ctx.userId,
          });
          const stored = [...serverRows, ...kept];
          storedPageIds = new SvelteSet(stored.map((m) => m.id));
          await storeSalonPage(channelConversationId, stored, ctx);
        }
      }

      if (!deferred || deferred.size === 0 || keys.kind !== 'draining') return;

      // THE PAGE IS ON SCREEN; ONLY ITS ROWS WITH NO SEED WAIT. The skeleton is lowered and the load
      // leaves the in-flight map now, so a press or a reload never queues behind a drain that lasts as
      // long as the link is down. A load started meanwhile supersedes this second pass.
      settleLoad();
      ctx.log(
        `[CHANNEL] page of ${rawId.slice(0, 8)} drawn; ${deferred.size} row(s) with no seed wait for key group ${keys.groupId.slice(0, 8)}... to drain`
      );
      const gate = await keys.drained();
      // A load started meanwhile decoded the whole page on its own, after this one: nothing to add.
      if (!salonLoadGenerations.isLatest(channelConversationId, generation)) {
        ctx.log(
          `[CHANNEL] page of ${rawId.slice(0, 8)}: ${deferred.size} deferred row(s) left to the newer load`
        );
        return;
      }
      // THE SESSION ENDED BEFORE THE DRAIN (sign-out, client reset): nothing proves the seeds missing,
      // so a warning would be false, and no session is left to draw them for. The next session's
      // load reads the page again.
      if (gate.kind === 'unwaited' && gate.reason === 'closed') {
        ctx.log(
          `[CHANNEL] page of ${rawId.slice(0, 8)}: ${deferred.size} deferred row(s) not read - the MLS client closed before key group ${keys.groupId.slice(0, 8)}... drained`
        );
        return;
      }
      // THE SALON WAS LEFT DURING THE WAIT (a removal from a private salon, a community dropped, a
      // sign-out): its purge took the conversation and, with it, the seeds. Decoding now would warn
      // `missing seed` and ask for it for a salon this device no longer holds - nothing is drawn for it.
      if (!conversations.has(channelConversationId)) {
        ctx.log(
          `[CHANNEL] page of ${rawId.slice(0, 8)}: ${deferred.size} deferred row(s) not read - the salon was left during the wait`
        );
        return;
      }
      if (gate.kind === 'drained') {
        ctx.log(
          `[CHANNEL] page of ${rawId.slice(0, 8)}: ${deferred.size} row(s) decoded after key group ${gate.groupId.slice(0, 8)}... drained`
        );
      }
      const order = [...deferred];
      const tallyAfterDrain = new UnreadableRowTally(rawId);
      const reread = await decodeChannelMessagePage(
        rawId,
        order.map((i) => pageRows[i]),
        meLower,
        tallyAfterDrain
      );
      tallyAfterDrain.report();
      for (const [k, i] of order.entries()) decodedRows[i] = reread[k];

      // THE DEFERRED ROWS ARE ADDED, AND NOTHING ELSE OF THE PAGE IS TAKEN AGAIN. The page was fetched
      // before the wait, and the wait lasts as long as the link is down: what moved on screen
      // meanwhile - a live deletion's tombstone, an edit, a read mark, the reader's own delete - is
      // newer than the page, and merging the whole page again took each old row verbatim and undid
      // it. So a deferred row is INSERTED only where nothing holds it yet (a copy already on screen
      // was drawn readable and is the newer one), its edits go through `applyChannelEdits`, whose
      // precedence keeps a later edit, and the salon's freshness is left as the first pass and every
      // stale mark since set it.
      const { loaded, clientIdOf, edits, pollMetas } = readRows(order);
      if (!salonLoadGenerations.isLatest(channelConversationId, generation)) return;
      for (const [messageId, meta] of pollMetas) setPollMetaFromPage(messageId, meta, pollMark);
      let current = conversations.get(channelConversationId);
      if (!current) return;
      current = settleOwnEchoes(current, loaded, clientIdOf);
      const held = new SvelteSet(current.messages.map((m) => m.id));
      const fresh = loaded.filter((m) => !held.has(m.id));
      const messages = keepNoticeOnTop(
        applyChannelEdits(
          [...current.messages, ...fresh].sort(compareMessageOrder),
          edits,
          ctx.log
        ),
        channelConversationId
      );
      conversations.set(channelConversationId, { ...current, messages });
      // The stored page gains the rows read now and keeps every change made on screen meanwhile; a
      // row deleted since is gone from the server, so it is not stored again.
      const pageIds = new SvelteSet([...storedPageIds, ...fresh.map((m) => m.id)]);
      await storeSalonPage(
        channelConversationId,
        messages.filter((m) => pageIds.has(m.id) && !m.isDeleted),
        ctx
      );
    } catch (e) {
      ctx.log(`[CHANNEL] History load failed: ${String(e)}`);
    } finally {
      removals.close();
      settleLoad();
    }
  }

  /**
   * Full-text search over a channel's ENTIRE history (channels keep only the most recent page in
   * memory and are never persisted locally). Pages the whole channel from the server, decrypts each
   * message, and matches the human-readable preview text. As a side effect it merges the fetched
   * history into the conversation so every hit is rendered and the UI can scroll to it. Returns the
   * matching message IDs oldest-first (the order ChatArea expects), capped at ~2000 messages.
   */
  async function searchChannelHistory(
    channelConversationId: string,
    query: string,
    ctx: ConversationContext
  ): Promise<string[]> {
    const q = foldForSearch(query.trim());
    if (q.length < 2) return [];

    const { channelService } = await import('$lib/services/ChannelService');
    const { decodeChannelMessagePage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { getPreviewText, parseEnvelope } = await import('$lib/envelope');
    const { keepNoticeOnTop } = await import('$lib/utils/chat/olderMessagesNotice');

    const rawId = channelConversationId.replace(/^channel_/, '');
    const meLower = ctx.userId.toLowerCase();

    // Opened before the request leaves, for the same reason as the history load's: a row removed
    // live while the sweep is in hand is not inserted back, and a tally voted live is not rewound.
    const removals = watchSalonRemovals();
    const pollMark = pollWriteMark();
    try {
      const { rows, capped } = await channelService.fetchAllChannelMessages(channelConversationId, {
        cap: 2000,
      });
      // THE SAME DISCRIMINATOR AS THE HISTORY LOAD, WITHOUT ITS WAIT: a row whose seed is held is
      // searched now, and a row whose seed may still be in the draining key group's queue is neither
      // warned nor asked for - the history load owns that wait and that request. A search is one
      // answer to one query, so it never hangs on a drain that lasts as long as the link is down; it
      // says how many rows it could not search yet instead.
      const keys = salonKeysNow(rawId);
      const deferred = keys.kind === 'draining' ? new SvelteSet<number>() : undefined;

      const decodedPlain: ChatMessage[] = [];
      const searchEdits: DecodedChannelEdit[] = [];
      const tally = new UnreadableRowTally(rawId);
      const decodedRows = await decodeChannelMessagePage(rawId, rows, meLower, tally, deferred);
      if (deferred && deferred.size > 0 && keys.kind === 'draining') {
        ctx.log(
          `[CHANNEL] search of ${rawId.slice(0, 8)} left ${deferred.size} row(s) unsearched - no seed yet, key group ${keys.groupId.slice(0, 8)}... still draining`
        );
      }
      for (const [i, row] of rows.entries()) {
        const decoded = decodedRows[i];
        if (!decoded) continue;
        // The same take as the history load's: whichever reader opens a parked live row first owes
        // it its decision, and a search may be that reader (`owedLiveFrames.ts`).
        const owedLive = takeOwedLiveDecision(rawId, String(row.id), 'a search');
        if (removals.has(String(row.id))) continue;
        if (decoded.kind === 'reaction') {
          // Searching the whole history is also the widest sweep of reaction frames there is, so it
          // merges them rather than dropping them - a search must not cost a message its hearts.
          const r = decoded.reaction;
          const changed = applyChannelReactionFrame(
            r.targetMessageId,
            r.senderId,
            r.emoji,
            r.at,
            r.removed
          );
          owedLive?.(r, changed);
          continue;
        }
        if (decoded.kind === 'edit') {
          searchEdits.push(decoded.edit);
          continue;
        }
        const message = decoded.message;
        if (row.poll) setPollMetaFromPage(String(row.id), row.poll, pollMark);
        decodedPlain.push({
          id: message.id,
          senderId: message.senderId,
          content: message.content,
          timestamp: message.timestamp,
          isOwn: message.isOwn,
          isSystem: message.isSystem,
        });
      }
      // Edits first, THEN the match: a search must find the words a message holds now, not the ones
      // it was first sent with.
      const decodedAll = applyChannelEdits(decodedPlain, searchEdits, ctx.log);
      // A notice is never a match: the one rule lives in `channelSearchMatches`.
      const matches = channelSearchMatches(decodedAll, q, (content) =>
        getPreviewText(parseEnvelope(content))
      );

      // Merge the full fetched history into the conversation (union by id, keeping optimistic/pending
      // local messages) so a hit older than the loaded page is present and scrollable.
      //
      // WRITTEN ONLY WHEN THE MERGE ACTUALLY ADDS SOMETHING. This used to `set` unconditionally, and a
      // `set` mints a new conversation object whether or not its contents changed - which made this
      // function retrigger whatever was watching the conversation, including the effect that had just
      // called it. Measured by the campaign's SEARCH-4 on 2026-08-22: one search in a 1052-message
      // channel issued 4956 requests to `/messages` and was still going ten minutes later, never
      // settling on a result, because every pass rewrote the object that caused the next pass.
      const current = conversations.get(channelConversationId);
      if (current) {
        const existingIds = new SvelteSet(current.messages.map((m) => m.id));
        const added = decodedAll.filter((m) => !existingIds.has(m.id));
        // EVERY ROW THIS SWEEP DECODED IS CONFIRMED BY THE SERVER, so it leaves the unconfirmed draws.
        // Otherwise a stored row it just merged stays pending past a failed load, and the next page,
        // whose window starts above it, would withdraw a message the server still holds.
        const pending = salonRowsDrawnUnconfirmed.get(channelConversationId);
        if (pending) for (const m of decodedAll) pending.delete(m.id);
        if (added.length) {
          // A whole-history sweep brings the oldest rows of all: the notice stays above them.
          const merged = keepNoticeOnTop(
            [...current.messages, ...added].sort(compareMessageOrder),
            channelConversationId
          );
          conversations.set(channelConversationId, { ...current, messages: merged });
        }
      }

      if (capped) {
        ctx.log(
          `[CHANNEL] Search covered the ${rows.length} most recent messages (history capped)`
        );
      }

      return matches.sort((a, b) => a.ts - b.ts).map((m) => m.id);
    } finally {
      removals.close();
    }
  }

  /**
   * One SESSION's restore chain: the restore running now, and the ONE restore queued behind it.
   * Plain fields, not `$state`: nothing renders them, they only order calls.
   *
   * A generation, because this composable is a global singleton that outlives a sign-out and a
   * chain must not. The sign-out retires it ({@link invalidateRestores}): a queued restore of a
   * retired generation never starts - it would recreate an MLS client with the previous account's
   * storage and key and refill the map the teardown just cleared - and a restore still running from
   * one blocks nothing, because the next session asks on a fresh generation.
   */
  interface RestoreGeneration {
    /** Numbered only so a log line can say which session a dropped ask belonged to. */
    readonly id: number;
    retired: boolean;
    running: Promise<void> | null;
    queued: Promise<void> | null;
    /** The context the queued restore will run with - the latest one asked, as a later ask supersedes. */
    queuedCtx: ConversationContext | null;
    /** How many asks the queued restore carries, reported once when it starts rather than per ask. */
    queuedAsks: number;
    /** Conversations whose archive replay a restore skipped on a link known down (`oweArchiveReplays`). */
    owedArchives: Set<string>;
    /** Unsubscribes the one reconnect listener that replays {@link owedArchives}; null when none is armed. */
    owedReconnectOff: (() => void) | null;
    /** Unsubscribes the one return-to-screen listener that replays {@link owedArchives}; null when none is armed. */
    owedForegroundOff: (() => void) | null;
    /**
     * The LOCAL half of this session's first load, started at `localReady` (`startLocalConversations`)
     * and consumed by the first restore, which runs the network half on it - a data dependency, never
     * a race. Null when none was started or it was taken. `null` inside means it wrote nothing.
     */
    localLoad: Promise<LocalLoadResult | null> | null;
    /**
     * The store `localLoad` read: a load belongs to ONE login's store, never to the generation. Two
     * logins reaching `localReady` in one generation (an overlap) each start their own, and a restore
     * consumes only the load of the store it restores.
     */
    localLoadStorage: unknown;
    /** Whether a later login's start replaced this load's store: its guard then turns false. */
    localLoadLive: { superseded: boolean } | null;
  }

  function newRestoreGeneration(id: number): RestoreGeneration {
    return {
      id,
      retired: false,
      running: null,
      queued: null,
      queuedCtx: null,
      queuedAsks: 0,
      // A `SvelteSet` only because the lint asks for one in a `.svelte.ts`; nothing renders it.
      owedArchives: new SvelteSet(),
      owedReconnectOff: null,
      owedForegroundOff: null,
      localLoad: null,
      localLoadStorage: null,
      localLoadLive: null,
    };
  }

  /**
   * THE ARCHIVES A RESTORE SKIPPED ON A LINK KNOWN DOWN ARE REPLAYED ON THE NEXT RECONNECT, ONCE.
   *
   * The restore runs at boot and on a Welcome only, so a replay it skipped (`loadExistingConversations`,
   * `onArchiveReplaysSkipped`) would otherwise wait for the conversation's next OPEN - days on a
   * phone, against a mailbox that keeps 14. An EVENT, never a clock: `connectivity.onReconnect`
   * fires on `online` and when a request is answered after a transport failure; an edge that comes
   * while the server is still not proven (`isOffline`) leaves the listener armed for the next one.
   * Idempotent by the durable stream cursor: a conversation already replayed meanwhile (opened, or a
   * later restore) costs one `limit=1` probe. Bound to its generation: a sign-out drops it.
   */
  function oweArchiveReplays(
    gen: RestoreGeneration,
    ctx: ConversationContext,
    ids: string[]
  ): void {
    for (const id of ids) gen.owedArchives.add(id);
    if (gen.owedReconnectOff) return;
    gen.owedReconnectOff = connectivity.onReconnect(() => {
      if (connectivity.isOffline) return;
      gen.owedReconnectOff?.();
      gen.owedReconnectOff = null;
      const owed = [...gen.owedArchives];
      gen.owedArchives.clear();
      if (gen.retired || owed.length === 0) return;
      void replayOwedArchives(gen, ctx, owed);
    });
  }

  /** The archives owed to the next return to screen: an EVENT, and the same set the reconnect drains. */
  function oweArchiveReplaysAtForeground(
    gen: RestoreGeneration,
    ctx: ConversationContext,
    ids: string[]
  ): void {
    for (const id of ids) gen.owedArchives.add(id);
    if (gen.owedForegroundOff) return;
    gen.owedForegroundOff = onAppScreenChange((onScreen) => {
      if (!onScreen) return;
      gen.owedForegroundOff?.();
      gen.owedForegroundOff = null;
      const owed = [...gen.owedArchives];
      gen.owedArchives.clear();
      if (gen.retired || owed.length === 0) return;
      void replayOwedArchives(gen, ctx, owed);
    });
  }

  /**
   * Replays each owed archive in turn - serialised, as the restore's own phase 2 is.
   *
   * A LINK THAT DROPS AGAIN MID-REPLAY RE-OWES WHAT IS LEFT: each id is checked against
   * `connectivity.isOffline` before its read, and the remainder goes back to
   * {@link oweArchiveReplays} for the next answered reconnect, said once. Without it every remaining
   * id would send its probe into the dead link, and `loadHistoryForConversation` - to which an
   * unanswered read is an empty page, not a throw - would drop each one silently.
   */
  async function replayOwedArchives(
    gen: RestoreGeneration,
    ctx: ConversationContext,
    ids: string[]
  ): Promise<void> {
    // NO DRAWING WHILE HIDDEN: the replay decrypts and draws a page per archive, and an OS that
    // froze the app mid-way cuts every probe it sends. What is owed waits for the return to screen.
    if (!isAppOnScreen()) {
      ctx.log(
        `[CATCHUP] link back off screen - ${ids.length} archive replay(s) owed to the return`
      );
      oweArchiveReplaysAtForeground(gen, ctx, ids);
      return;
    }
    ctx.log(`[CATCHUP] link back - replaying ${ids.length} archive(s) skipped while it was down`);
    for (let i = 0; i < ids.length; i++) {
      if (gen.retired) return;
      if (!isAppOnScreen()) {
        const rest = ids.slice(i);
        ctx.log(
          `[CATCHUP] the app left the screen - ${rest.length} archive replay(s) owed to the return`
        );
        oweArchiveReplaysAtForeground(gen, ctx, rest);
        return;
      }
      if (connectivity.isOffline) {
        const rest = ids.slice(i);
        ctx.log(
          `[CATCHUP] the link dropped again - ${rest.length} archive replay(s) owed to the next reconnect`
        );
        oweArchiveReplays(gen, ctx, rest);
        return;
      }
      const id = ids[i];
      // Left since (a leave, a delete): nothing to replay into.
      if (!conversations.has(id)) continue;
      try {
        await loadHistoryForConversation(id, id, ctx);
      } catch (e) {
        // REACHABLE, AND NOT FROM THE NETWORK: the replay's own failures are caught and logged
        // inside, but its fast path (the stream cursor read from `localStorage`, the stored page
        // read and drawn) runs outside that catch and throws out. Logged, and the loop goes on - this
        // runs under `void`, so an escape would be an unhandled rejection that ends the replay of
        // every id after it. This archive waits for the conversation's next open.
        ctx.log(`[CATCHUP] owed archive replay of ${id.slice(0, 8)} failed: ${String(e)}`);
      }
    }
  }

  let restoreGeneration = newRestoreGeneration(0);
  /** The client a lost-invitation re-planner is registered on, so the sign-out can remove it. */
  let replannerMls: IMlsService | null = null;

  /**
   * Retires the current session's restore chain - called by the sign-out teardown, next to the
   * clearing of the map. What it guarantees is in {@link RestoreGeneration}; the restore already
   * running cannot be interrupted, but its end no longer marks the map restored nor wakes the MLS
   * client it captured, and the next login's restore does not wait for it.
   */
  function invalidateRestores(only?: number): void {
    // A LOGIN'S OWN EXIT RETIRES ONLY THE GENERATION IT CAPTURED (design 2.2): after an overlapping
    // login reached `localReady` the current one is that login's, and is left alone.
    if (only !== undefined && only !== restoreGeneration.id) {
      Log.i(
        'RESTORE',
        `generation ${only} already retired - the current one (${restoreGeneration.id}) is left alone`
      );
      return;
    }
    // No preview and no held landing row outlives the session whose map is cleared beside this call.
    landingPreviewKey = null;
    landingPreviewOwner = null;
    heldLandingRow = null;
    const retired = restoreGeneration;
    retired.retired = true;
    retired.localLoad = null;
    retired.localLoadStorage = null;
    retired.localLoadLive = null;
    retired.owedReconnectOff?.();
    retired.owedReconnectOff = null;
    retired.owedForegroundOff?.();
    retired.owedForegroundOff = null;
    retired.owedArchives.clear();
    // The ending account's loads in flight are never joined by the next login's opens.
    discussionLoadsInFlight.clear();
    restoreGeneration = newRestoreGeneration(retired.id + 1);
    // The re-planner re-plans into THIS session's map: the next account must not inherit it. Its
    // entries stay in the leaving account's own record.
    replannerMls?.setOwedInvitationReplanner(null);
    replannerMls = null;
    // An answered removal ("no instant") is this account's, this session's: the next asks afresh.
    forgetRemovalNotices();
    // The map is cleared beside this call, so it is no longer "restored": the flag is the NEXT
    // session's to set, and a reader asking before then (the share-sheet suggestions, a deep-link
    // landing) must wait for that session's restore rather than trust the one that left.
    conversationsRestored = false;
    localListAnswered = false;
    unreadCountsPublished = false;
    Log.i(
      'RESTORE',
      `generation ${retired.id} retired (running=${retired.running !== null}, queued asks=${retired.queuedAsks})`
    );
  }

  /**
   * Reads all saved conversations from IndexedDB, verifies MLS state consistency, and populates the
   * conversations map.
   *
   * ONE RESTORE AT A TIME, AND AT MOST ONE QUEUED BEHIND IT (performance audit 2026-10-12, finding
   * 8). Every Welcome for a group the map lacks asks for a whole restore - every stored
   * conversation read, `/groups` asked, every history replayed - so a new device joining 80 groups
   * in one drain restored 80 times, the restores overlapping on the one WASM client their phase 2
   * is serialised for. An ask while a restore runs cannot join it: that run read the store before
   * the asker saved its row. So it is queued as the run AFTER it, and every further ask while that
   * one waits is folded into it - its caller awaits the same run, which starts after their rows
   * were saved and therefore reads them. A burst of N asks costs at most two restores, decided by
   * the order of the calls and nothing else.
   *
   * Every caller folded into the queued restore receives THE SAME promise, so a failure reaches
   * each of them as one rejection - which is what lets a caller report it once
   * (`reportRejectionOnce`). A chain belongs to one session: see {@link RestoreGeneration}.
   */
  /** The id of the current restore generation, captured by a login at `localReady`. */
  function currentRestoreGenerationId(): number {
    return restoreGeneration.id;
  }

  /**
   * The context of the LOCAL half: the store and the key, guarded by the generation. No MLS client
   * is named (and none created): the local half makes no `mlsService` call, by type.
   */
  function localContextFor(
    gen: RestoreGeneration,
    ctx: ConversationContext,
    live: { superseded: boolean } = { superseded: false }
  ): LocalLoadContext {
    return {
      // Read when the rows are built, not here: the holds are pressed after the load starts.
      get preserveMessagesOf() {
        return notifNav.pending ?? heldLandingRow;
      },
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      storage: ctx.storage!,
      conversations,
      messageReactions: ctx.messageReactions,
      log: ctx.log,
      // Guarded by the generation AND by the login it was started for: a later login's store
      // replacing it (`live.superseded`) stops it writing into the shared map.
      isCurrent: () => !gen.retired && !live.superseded,
    };
  }

  /** The load context of one pass: the session's store and key, guarded by its generation. */
  function loadContextFor(
    gen: RestoreGeneration,
    ctx: ConversationContext,
    mlsService: IMlsService
  ): LoadConversationsContext {
    return {
      // The landing target stays pending while it is displayed, so this keeps the thread on
      // screen through the rebuild - see `preserveMessagesOf`.
      get preserveMessagesOf() {
        return notifNav.pending ?? heldLandingRow;
      },
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      storage: ctx.storage!,
      mlsService,
      conversations,
      messageReactions: ctx.messageReactions,
      archivedConversationIds: [],
      historyBaseUrl: ctx.historyBaseUrl,
      log: ctx.log,
      onArchivedIdsChange: () => {},
      onArchiveReplaysSkipped: (ids) => oweArchiveReplays(gen, ctx, ids),
      // A load that resolves after its session ended writes nothing (design 2.4).
      isCurrent: () => !gen.retired,
    };
  }

  /**
   * Starts the LOCAL half of the session's first load at `localReady`: the store read, the row stubs
   * and the stored pages - no network, no MLS. Returns at once; the first restore of the generation
   * runs the network half on its result. `after` (the landing preview) is awaited before anything is
   * read or written. One per generation: a second call while one is pending is ignored.
   */
  function startLocalConversations(
    ctx: ConversationContext,
    opts: { after?: Promise<void> | null } = {}
  ): void {
    const gen = restoreGeneration;
    if (!ctx.storage) {
      ctx.log('[RESTORE] local load not started - no store');
      return;
    }
    if (gen.localLoad && gen.localLoadStorage === ctx.storage) {
      ctx.log(`[RESTORE] local load already started for generation ${gen.id}`);
      return;
    }
    if (gen.localLoad) {
      ctx.log(
        `[RESTORE] generation ${gen.id} holds another login's local load - this store starts its own`
      );
    }
    if (gen.localLoadLive) gen.localLoadLive.superseded = true;
    const live = { superseded: false };
    gen.localLoadLive = live;
    const load = loadLocalConversations(localContextFor(gen, ctx, live), opts)
      .catch((e: unknown) => {
        // The network half falls back to a local load of its own: said, never swallowed.
        console.error(`[RESTORE] the local load failed (generation ${gen.id}):`, e);
        return null;
      })
      .then((result) => {
        // Answered, even with nothing: the empty state is true from here on (never for a retired one).
        if (!gen.retired) localListAnswered = true;
        return result;
      });
    gen.localLoad = load;
    gen.localLoadStorage = ctx.storage;
  }

  function loadAndRestoreConversations(ctx: ConversationContext): Promise<void> {
    const gen = restoreGeneration;
    if (!gen.running && !gen.queued) return startRestore(gen, ctx);
    gen.queuedCtx = ctx;
    gen.queuedAsks++;
    // Folded silently: the queued restore names how many asks it carries when it starts, one line
    // per burst instead of one per Welcome.
    if (gen.queued) return gen.queued;
    const running = gen.running as Promise<void>;
    // The running restore's failure is delivered to ITS callers; the queued one runs either way,
    // because the asks it carries were made after that run read the store.
    gen.queued = running
      .then(
        () => undefined,
        () => undefined
      )
      .then(() => {
        const next = gen.queuedCtx as ConversationContext;
        const asks = gen.queuedAsks;
        gen.queued = null;
        gen.queuedCtx = null;
        gen.queuedAsks = 0;
        if (gen.retired) {
          // The session that asked has ended: running it would act as that account on the next
          // one's map. Its callers resolve - there is nothing left for them to wait for.
          next.log(
            `[RESTORE] ${asks} queued ask(s) dropped - generation ${gen.id} ended before they ran`
          );
          return;
        }
        next.log(`[RESTORE] one restore for ${asks} ask(s) made while the previous one ran`);
        return startRestore(gen, next);
      });
    return gen.queued;
  }

  /** Starts one restore and marks it running in its generation until it settles. */
  function startRestore(gen: RestoreGeneration, ctx: ConversationContext): Promise<void> {
    const run = restoreOnce(gen, ctx).finally(() => {
      if (gen.running === run) gen.running = null;
    });
    gen.running = run;
    return run;
  }

  /** One restore pass - see {@link loadAndRestoreConversations} for why passes never overlap. */
  async function restoreOnce(gen: RestoreGeneration, ctx: ConversationContext) {
    if (!ctx.storage) return;
    // The restore supersedes any local preview: from here the map is the session's.
    landingPreviewKey = null;
    landingPreviewOwner = null;
    // The local half this session started at `localReady`, taken once; a later restore starts its own.
    const startedLocal = gen.localLoadStorage === ctx.storage ? gen.localLoad : null;
    gen.localLoad = null;
    gen.localLoadStorage = null;
    // The rows are rebuilt at 0 below: their counts are not the real ones until the pass says so.
    unreadCountsPublished = false;
    // THE CLIENT THIS PASS RESTORED INTO, named once: asking `ensureMls()` again at the end would
    // CREATE a client if a sign-out retired this one meanwhile.
    let mlsService: IMlsService | null = null;
    let restored = false;
    try {
      mlsService = ctx.ensureMls();
      const loadCtx = loadContextFor(gen, ctx, mlsService);
      // THE NETWORK HALF DEPENDS ON THE LOCAL ONE AS DATA: the one started at `localReady`, or - on a
      // restore mid-session, or when that one failed - a local load of this pass's own.
      let local = startedLocal ? await startedLocal : null;
      if (!local && !gen.retired) local = await loadLocalConversations(localContextFor(gen, ctx));
      if (local) await loadNetworkConversations(loadCtx, local);
      restored = local !== null;
      if (restored) heldLandingRow = null;
      // A row typed "Mes notes" is kept only if its MLS tree says so (never from a stored or listed label).
      await confirmSelfRows(conversations, ctx.ensureMls(), ctx.userId, {
        persist: (key) => saveConversation(key, ctx),
      });
    } finally {
      // A pass whose session ended speaks for nobody: the map is the next session's to mark, and
      // the client it would wake belongs to the account that left.
      if (!gen.retired) {
        conversationsRestored = true;
        localListAnswered = true;
        // Only a pass that ran to its end published every count; a failed one left rows at 0.
        unreadCountsPublished = restored;
        // A frame that reached the handler while this map was still empty was left in the server
        // queue rather than dropped. The restore finishing is what makes it readable, so it is the
        // trigger to ask again - there is no timer waiting to notice.
        mlsService?.notifyConversationsRestored();
        // The re-plan of a lost invitation needs the map it re-plans into: registered only once a
        // restore SUCCEEDED - on a map a failed restore left empty, every entry would read as a
        // conversation that does not exist.
        if (mlsService && restored) {
          mlsService.setOwedInvitationReplanner(
            lostInvitationReplanner(ctx, mlsService, gen),
            makeUnrecordedInvitationTeller({ conversations, report: reportLostInvitation })
          );
          replannerMls = mlsService;
          // A removal line owed by an earlier session (its instant unanswered then): the retired row
          // receives no further evidence, so the restore is what asks again.
          const owedOf = mlsService;
          void drainOwedRemovalNotices({
            ownerId: ctx.userId,
            conversations,
            askRemovedAt: (groupId) => owedOf.ownRemovalAt(groupId),
            addMessageToChat: ctx.addMessageToChat,
            log: ctx.log,
            // A late answer must not land in the next account's map: the sign-out retires `gen`.
            isCurrent: () => !gen.retired,
          }).catch((e: unknown) =>
            console.error(`[EVICT] the owed removal notices could not be drained: ${String(e)}`)
          );
        }
      }
    }
  }

  /**
   * Draws the pending landing target from the LOCAL store, before the session is up (F1).
   *
   * Called by the login the moment it holds both the device key and the open store - on the vault
   * path that is BEFORE the token refresh and the revocation answer, which the user decided to
   * allow (2026-10-12) on the condition that a refused login removes everything drawn
   * ({@link discardLandingPreview}). THE DRAW reads, it never sends or writes: see
   * `landingPreview.ts`. The one write is the push cache's, and it comes AFTER the draw and only
   * once the server has confirmed the device (`takePushCache`).
   *
   * It only ever ADDS a row the map does not hold: a warm session, or a restore that already ran,
   * owns the row and is left alone. And it marks the row as a preview only while no session owns
   * the map - `isSessionUp` is read after the read, because the read is what took time.
   */
  async function previewLandingTarget(input: {
    storage: IStorage;
    deviceKeyB64: string;
    userId: string;
    messageReactions: ReactionsByConversation;
    isSessionUp: () => boolean;
    log: (msg: string) => void;
    /** Reported on the drawn line, beside the read's own duration: the two costs of the preview. */
    storeOpenMs?: number;
    /** The login drawing it - the only one whose discard may remove it. */
    owner?: number;
    /**
     * False once the login that asked has given up (failed, expired, revoked). Read AFTER the store
     * read, so a withdrawal never has to wait for a read in flight: the read lands on nothing.
     */
    isCurrent?: () => boolean;
    /**
     * Takes the native push cache into the store, once per login (`sessionAuth`), and answers what
     * it wrote - or `null` when the take is refused (device not confirmed, login withdrawn, signed
     * out). Asked AFTER the draw, never before it, and only for a conversation target: it writes
     * plaintext, which the draw never does, so it waits for the server's confirmation of the device.
     * The tapped message the notification carried (decrypted natively, no MLS) is then merged into
     * the drawn row. The write goes through the store's own writer and its compare-and-set
     * (`fcmCache.ts`); the login's later merge is idempotent by message id.
     */
    takePushCache?: () => Promise<FcmCacheInjection | null>;
    /** Gives a salon its row from the device's community list; `true` when it drew it. */
    drawSalonRow?: (salonId: string) => boolean;
  }): Promise<void> {
    const targetId = notifNav.pending;
    if (!targetId) return;
    if (isChannelConversationId(targetId)) {
      await previewSalonTarget(input, targetId);
      return;
    }
    if (conversations.has(targetId)) return;
    const readStart = performance.now();
    const preview = await readLandingPreview({
      storage: input.storage,
      deviceKeyB64: input.deviceKeyB64,
      userId: input.userId,
      targetId,
    });
    if (typeof preview === 'string') {
      input.log(`[LANDING_PREVIEW] nothing drawn for ${targetId.slice(0, 8)} (${preview})`);
      await drawPushedMessages(input, targetId);
      return;
    }
    // The landing may have been left, or another source may have written the row, while the store
    // was being read: either way the row is no longer this preview's to add.
    if (notifNav.pending !== targetId || conversations.has(targetId)) {
      input.log(`[LANDING_PREVIEW] ${targetId.slice(0, 8)} superseded during the read - not drawn`);
      return;
    }
    if (input.isCurrent && !input.isCurrent()) {
      input.log(
        `[LANDING_PREVIEW] ${targetId.slice(0, 8)} not drawn: the login that asked was withdrawn during the read`
      );
      return;
    }
    conversations.set(targetId, preview.row);
    for (const m of preview.row.messages) {
      if (m.reactions && m.reactions.length > 0) {
        input.messageReactions.set(targetId, m.id, m.reactions);
      }
    }
    const sessionUp = input.isSessionUp();
    if (!sessionUp) {
      landingPreviewKey = targetId;
      landingPreviewOwner = input.owner ?? null;
    }
    input.log(
      `[LANDING_PREVIEW] [TAP #${notifNav.landing}] ${targetId.slice(0, 8)} drawn from the local store ` +
        `(${preview.messageCount} message(s); store open ${input.storeOpenMs ?? '?'} ms, ` +
        `read ${Math.round(performance.now() - readStart)} ms) ${sessionUp ? 'after' : 'before'} ` +
        'the session is up'
    );
    await drawPushedMessages(input, targetId);
  }

  /**
   * The salon half of {@link previewLandingTarget}: the row from the device's community list, then
   * the copy of its last page (F4). Reads only - no request, no write, no key: a salon's rows are
   * sealed under the device key like a DM's.
   *
   * The rows drawn are recorded as unconfirmed by {@link drawStoredSalonPage}, so the server page
   * the session asks for later withdraws any of them it no longer names. Nothing is drawn once the
   * session is up (its own load draws the copy), nor once a load of this salon has run or is running.
   *
   * A row already in the map (another path gave the salon its row first) is adopted as the preview
   * all the same, so the landing selects it and a refused login removes it.
   */
  async function previewSalonTarget(
    input: {
      storage: IStorage;
      deviceKeyB64: string;
      userId: string;
      isSessionUp: () => boolean;
      isCurrent?: () => boolean;
      log: (msg: string) => void;
      storeOpenMs?: number;
      drawSalonRow?: (salonId: string) => boolean;
    },
    targetId: string
  ): Promise<void> {
    const tag = targetId.slice(0, 16);
    const landingRefusal = (): string | null => {
      if (input.isSessionUp()) return 'superseded by the session';
      if (notifNav.pending !== targetId) return 'the landing changed';
      if (!(input.isCurrent?.() ?? true)) return 'the login that asked was withdrawn';
      return null;
    };
    const refused = landingRefusal();
    if (refused) {
      input.log(`[LANDING_PREVIEW] ${tag} salon not drawn: ${refused}`);
      return;
    }
    if (!conversations.has(targetId) && !input.drawSalonRow?.(targetId)) {
      input.log(`[LANDING_PREVIEW] nothing drawn for ${tag} (salon not in the community list)`);
      return;
    }
    if (landingPreviewKey !== targetId) adoptRailPreview(targetId, input.log);
    const readStart = performance.now();
    const notDrawn = await drawStoredSalonPage(
      targetId,
      input,
      () => landingRefusal() ?? salonLoadRefusal(targetId)
    );
    const costs =
      `store open ${input.storeOpenMs ?? '?'} ms, ` +
      `read ${Math.round(performance.now() - readStart)} ms`;
    input.log(
      notDrawn
        ? `[LANDING_PREVIEW] [TAP #${notifNav.landing}] ${tag} salon copy not drawn: ${notDrawn} (${costs})`
        : `[LANDING_PREVIEW] [TAP #${notifNav.landing}] ${tag} salon copy drawn before the session (${costs})`
    );
  }

  /**
   * Draws the messages the push cache carried for the landing target, once the take is allowed.
   *
   * Memory only: the take already wrote them through the store's writer, and nothing here persists.
   * A row the target had none of (a correspondent the device has no conversation with) is built
   * from the placeholder the take wrote, and is a preview like any other while no session owns the
   * map. Idempotent by message id, so the login's later merge of the same take adds nothing.
   */
  async function drawPushedMessages(
    input: {
      userId: string;
      /** The store a stored row of the target is read from (reading storage is not trusting the push). */
      storage?: IStorage;
      isSessionUp: () => boolean;
      owner?: number;
      isCurrent?: () => boolean;
      log: (msg: string) => void;
      takePushCache?: () => Promise<FcmCacheInjection | null>;
    },
    targetId: string
  ): Promise<void> {
    if (isChannelConversationId(targetId) || !input.takePushCache) return;
    const takeStart = performance.now();
    let taken: FcmCacheInjection | null;
    try {
      taken = await input.takePushCache();
    } catch (e) {
      input.log(`[LANDING_PREVIEW] push cache not taken for the draw: ${String(e)}`);
      return;
    }
    if (!taken) {
      input.log(
        `[LANDING_PREVIEW] push cache not taken: the device is not confirmed or the login ended`
      );
      return;
    }
    if (input.isCurrent && !input.isCurrent()) {
      input.log(
        `[LANDING_PREVIEW] ${targetId.slice(0, 8)} pushed message(s) not drawn: login withdrawn`
      );
      return;
    }
    if (notifNav.pending !== targetId) return;
    const mine = taken.messages.filter((msg) => msg.conversationId === targetId);
    if (mine.length === 0) return;
    const hadRow = conversations.has(targetId);
    // THE STORED ROW SPEAKS FIRST: with one, the row is drawn as it is stored (its type and name), not
    // from the push's flag; with none, no MLS service is asked before the session, so a direct
    // placeholder is drawn NEUTRAL until the tree decides.
    let placeholders = taken.placeholders;
    let holds = HOLDING_UNKNOWN;
    if (!hadRow && input.storage) {
      const stored = await input.storage.getConversation(targetId).catch((e: unknown) => {
        input.log(
          `[LANDING_PREVIEW] stored row of ${targetId.slice(0, 8)} unreadable: ${String(e)}`
        );
        return null;
      });
      if (stored) {
        const identity = deriveConversationIdentity(stored.name, input.userId, targetId);
        placeholders = new SvelteMap(taken.placeholders).set(targetId, {
          conversationType: identity.conversationType,
          contactName: identity.contactName,
          ...(identity.directPeerId ? { directPeerId: identity.directPeerId } : {}),
          name: stored.name,
          updatedAt: stored.updatedAt,
        });
        holds = () => false;
      }
      // THE READ WAS AN AWAIT: the login may have ended (a discard already ran) or the landing been
      // left meanwhile, and a merge now would put decrypted plaintext back with nobody to remove it.
      if (
        (input.isCurrent && !input.isCurrent()) ||
        notifNav.pending !== targetId ||
        conversations.has(targetId)
      ) {
        input.log(
          `[LANDING_PREVIEW] ${targetId.slice(0, 8)} pushed message(s) not drawn: the login or the landing moved on while the stored row was read`
        );
        return;
      }
    }
    const merged = mergeFcmMessagesIntoConversations(
      mine,
      conversations as Map<string, Conversation>,
      input.userId,
      placeholders,
      holds
    );
    if (!hadRow && conversations.has(targetId) && !input.isSessionUp()) {
      landingPreviewKey = targetId;
      landingPreviewOwner = input.owner ?? null;
    }
    input.log(
      `[LANDING_PREVIEW] [TAP #${notifNav.landing}] ${merged} pushed message(s) drawn after the device was confirmed ` +
        `(${Math.round(performance.now() - takeStart)} ms)`
    );
  }

  /**
   * Selects the previewed target WITHOUT any of a selection's side effects (F1).
   *
   * No read mark, no member load, no history request: each of those acts on the server, and the
   * session that would carry them does not exist yet. The overlay entry IS pushed - the Back press
   * must behave as it will once the session is up, and the landing only calls this once the router
   * has reached the target's page (`landingStep`), the same precondition the real selection has.
   * When the session comes up the landing runs the real selection over it ({@link endLandingPreview}).
   */
  function previewSelect(key: string) {
    if (landingPreviewKey !== key) return;
    selectedContact = key;
    ensureMobileConvoHistory();
  }

  /**
   * Marks a salon row drawn from the rail (`drawSalonFromRail`) as the landing's preview while no
   * session owns the map, so it is selected without acting ({@link previewSelect}) and removed
   * again by the same paths as any preview ({@link discardLandingPreview}): a refused login, a
   * landing left. No login owns it - it was drawn by the landing itself, at router-ready.
   */
  function adoptRailPreview(key: string, log: (msg: string) => void) {
    if (!conversations.has(key)) return;
    landingPreviewKey = key;
    landingPreviewOwner = null;
    log(`[LANDING_PREVIEW] ${key.slice(0, 8)} drawn from the rail before the session is up`);
  }

  /** The session is up and now owns the previewed row: it stays, and stops being a preview. */
  function endLandingPreview() {
    landingPreviewKey = null;
    landingPreviewOwner = null;
  }

  /**
   * Removes everything the local preview drew (F1): the login failed, the device was revoked, or
   * the reader left the landing before the session came up. The row was put in the map by the
   * preview alone, so removing it restores the pre-session state exactly. Synchronous on purpose: a
   * failing login calls it before it releases the login flag, and must never wait on a store.
   *
   * `owner` names the login asking; a preview drawn by ANOTHER login is left alone. Omitted, the
   * discard is the landing's own (the reader left it) and applies whoever drew the row.
   */
  function discardLandingPreview(
    reason: string,
    messageReactions: ReactionsByConversation,
    log: (msg: string) => void,
    owner?: number
  ) {
    const key = landingPreviewKey;
    if (key === null) return;
    if (owner !== undefined && landingPreviewOwner !== null && owner !== landingPreviewOwner) {
      log(
        `[LANDING_PREVIEW] ${key.slice(0, 8)} kept: drawn by another login than the one ending (${reason})`
      );
      return;
    }
    landingPreviewKey = null;
    landingPreviewOwner = null;
    heldLandingRow = null;
    // A removed salon row takes its unconfirmed draws with it: they named rows no longer held.
    salonRowsDrawnUnconfirmed.delete(key);
    const row = conversations.get(key);
    for (const m of row?.messages ?? []) messageReactions.delete(key, m.id);
    conversations.delete(key);
    if (selectedContact === key) {
      if (mobileConvoHistoryClose) {
        const ref = mobileConvoHistoryClose;
        mobileConvoHistoryClose = null;
        abandonHistoryOverlay(ref);
      }
      selectedContact = null;
    }
    log(`[LANDING_PREVIEW] ${key.slice(0, 8)} removed from screen: ${reason}`);
  }

  /**
   * ONE O(1) STORE READ: is `messageId` still stored in the conversation? `null` when the store
   * cannot say (a channel keeps nothing locally, or there is no storage), so the caller does not
   * treat "unknown" as "deleted". Used by a jump from outside the thread to tell a deleted message
   * at once instead of paging the whole history to learn it.
   */
  async function isMessageStored(
    conversationId: string,
    messageId: string,
    ctx: ConversationContext
  ): Promise<boolean | null> {
    if (isChannelConversationId(conversationId) || !ctx.storage) return null;
    const row = await ctx.storage.getMessage(conversationId, messageId, ctx.deviceKeyB64);
    return row !== null;
  }

  /**
   * Load a page of older messages from local DB and prepend them to the conversation.
   * Returns true if there may be more, false if the DB is exhausted.
   */
  async function loadOlderMessages(
    contactName: string,
    ctx: ConversationContext
  ): Promise<boolean> {
    if (isChannelConversationId(contactName)) return false;
    if (!ctx.storage) return false;
    const convo = conversations.get(contactName);
    if (!convo) return false;

    // The cursor is WHERE THE STORE'S PAGES STOP: the lowest `(orderAt, id)` among the rows a store
    // page handed back (`oldestPageKey`), the pair the store pages on. Never the oldest row in
    // memory: a row that reached it another way (live, from a bundle, an own pending send) may sit
    // far below the last stored page, and paging below it skipped every stored row in between - as
    // did a cursor on the key alone, which dropped the rows tied with the boundary (review of #2824,
    // P2-4). No row from the store yet: the store's newest page, which the merge below deduplicates.
    const before = oldestPageKey(convo.messages);

    const older = await ctx.storage.getMessagesPage(
      convo.id,
      ctx.deviceKeyB64,
      OLDER_MESSAGES_PAGE,
      before
    );

    const mapped = await retroactivelyResolveHexIds(
      mapStoredMessagesToChatMessages(older, ctx.userId),
      ctx.storage ?? null,
      convo.id,
      ctx.deviceKeyB64
    );

    const current = conversations.get(contactName);
    if (!current) return false;

    // A held row the store handed back again takes its fresh position. Below a PROVISIONAL boundary
    // the store re-read everything at or above it, once keyed for real: a held store row it did not
    // hand back has no position left to vouch for, and keeping its old one would make every later
    // page re-read the window again.
    const fresh = new SvelteMap(mapped.map((m) => [m.id, m]));
    const held = current.messages.map((m) => {
      const again = fresh.get(m.id)?.pageKey;
      if (again) return { ...m, pageKey: again };
      if (before?.provisional && m.pageKey) return { ...m, pageKey: undefined };
      return m;
    });
    const heldIds = new SvelteSet(held.map((m) => m.id));
    const merged = [...mapped.filter((m) => !heldIds.has(m.id)), ...held].sort(compareMessageOrder);

    conversations.set(contactName, { ...current, messages: merged });
    settleLoadedRows(contactName, convo.id, ctx, mapped);
    const below = before
      ? older.filter((m) => m.pageKey && comparePageKeys(m.pageKey, before) < 0).length
      : older.length;
    return below === OLDER_MESSAGES_PAGE;
  }

  /**
   * Asks a peer for the page BELOW what this device holds, once the local store is exhausted.
   *
   * The scrollback. It exists because the device window is finite - ninety days on the web - so a
   * browser that never received the older past has no way to obtain it except from a member that
   * did. Same election and same rendezvous as the reconciliation, different boundary: this one is
   * driven by a reader scrolling, not by a connection.
   *
   * Bounded by construction: it asks for the page immediately before the oldest message it holds,
   * and the reader asks again by scrolling further. A conversation of any size is paged the same way.
   *
   * @returns `asked` when a peer was elected and the ask went out - the messages arrive later, as an
   *          ordinary bundle; `no-peer` when nobody was online to answer, which is the one outcome
   *          worth telling the reader about; `complete` when this conversation has no past to ask
   *          for; `unavailable` when this device cannot ask at all; `main-tab` in a follower tab,
   *          which sends no frame (the reader is told the main tab asks).
   */
  async function requestOlderFromPeers(
    contactName: string,
    ctx: ConversationContext
  ): Promise<'asked' | 'no-peer' | 'complete' | 'unavailable' | 'main-tab'> {
    if (isChannelConversationId(contactName)) return 'unavailable';
    // A FOLLOWER TAB ASKS NO PEER: the ask is an MLS frame, which only the leader's copy sends, and
    // the answer arrives on the leader's socket, which only the leader stores. The reader is told to
    // scroll in the main tab - a typed refusal, never a silent `unavailable`.
    if (!mlsGestureHost().runsHere()) {
      ctx.log(
        `[HISTORY_RANGE] ${contactName.slice(0, 8)}… not asked from a follower tab - the main tab asks`
      );
      return 'main-tab';
    }
    const convo = conversations.get(contactName);
    if (!convo || !ctx.storage) return 'unavailable';

    const timestamps = convo.messages
      .map((m) =>
        m.timestamp instanceof Date
          ? m.timestamp.getTime()
          : new SvelteDate(m.timestamp as any).getTime()
      )
      .filter((t) => Number.isFinite(t));
    // Nothing held means nothing to ask BEFORE. That case is the reconciliation's, not this one's:
    // an empty conversation is repaired by the state key comparison on connect.
    if (timestamps.length === 0) return 'unavailable';
    const before = Math.min(...timestamps);

    const since = await historyRangeStartFor(convo.id, ctx.storage);

    // NOTHING IS ASKED FOR A PAST THAT CANNOT EXIST, and this is the one fact that settles it.
    //
    // The scrollback reaches BELOW this device's retention window by asking a member who kept more.
    // A group created INSIDE that window has nothing below it: everything it ever held is inside
    // the range this device claims completeness for, which is the RECONCILIATION's range, not this
    // one's. The messages alone cannot say so - the oldest message held is always strictly after
    // the group was created - so a first contact was indistinguishable from a device missing years
    // of history. It asked, the only other member was the person who had just written and was no
    // longer online, and the reader's first sight of a new correspondent was a notice that no
    // device could supply older messages. The user reported exactly that, and it was reproduced on
    // an Android handset on 2026-09-21 on a group two minutes old.
    //
    // `complete` RATHER THAN `unavailable`, though both draw nothing today: one says there is
    // nothing to fetch, the other says this device cannot fetch. Collapsing them would put the next
    // reader back where this defect started, with one value standing for two situations.
    if (convo.startedAt !== undefined && convo.startedAt >= since) {
      ctx.log(
        `[HISTORY_RANGE] ${convo.id.slice(0, 8)}… began inside this device's window - nothing older exists`
      );
      return 'complete';
    }

    if (before <= since) {
      // We already hold everything down to the floor of our own window. There is nothing below it
      // that anybody is entitled to send us.
      ctx.log(`[HISTORY_RANGE] ${convo.id.slice(0, 8)}… already reaches its floor - not asking`);
      return 'unavailable';
    }

    const mls = ctx.ensureMls();
    let outcome;
    try {
      outcome = await mls.sendHistoryRequest(convo.id);
    } catch (e) {
      ctx.log(`[HISTORY_RANGE] could not reach the service: ${String(e).slice(0, 120)}`);
      return 'no-peer';
    }
    if (outcome?.refused) {
      // Refused on membership: nobody was elected, so no range request is sent to nobody.
      ctx.log(
        `[HISTORY_RANGE] the service refused the ask for ${convo.id.slice(0, 8)}… (${outcome.refused})`
      );
      return 'unavailable';
    }
    if (outcome?.noPeerOnline) return 'no-peer';

    const sent = await sendHistoryRangeRequest(
      convo.id,
      {
        from: digestIdentity(ctx.userId, mls.getDeviceId()),
        before,
        limit: SCROLLBACK_PAGE,
        since,
      },
      { mlsService: mls, log: ctx.log }
    );
    return sent ? 'asked' : 'unavailable';
  }

  // ── Selection + navigation ────────────────────────────────────────────────

  function dismissSidePanelIfAny() {
    if (!sidePanelHistoryClose) {
      sidePanel = null;
      return;
    }
    const ref = sidePanelHistoryClose;
    sidePanelHistoryClose = null;
    sidePanel = null;
    abandonHistoryOverlay(ref);
  }

  /** Selects a conversation (sets selectedContact, clears unread badge and send error). Use this version when no ctx is available (e.g. from channel event handlers). */
  function dismissDrawerHistoryIfAny() {
    if (!drawerHistoryClose) return;
    const ref = drawerHistoryClose;
    drawerHistoryClose = null;
    isConversationDrawerOpen = false;
    abandonHistoryOverlay(ref);
  }

  /**
   * Ends a deep-link landing as soon as the user opens something else, so its target stops being
   * protected from the selection watchdog. The landing itself selects its own target, so a call
   * naming that target is the landing at work and must not cancel it.
   *
   * "Naming that target" is a comparison of a MAP KEY against a pending GROUP ID, and those differ
   * for every DM - so the raw string check ended the landing on the landing's own call. The target
   * then lost its protection immediately and the IndexedDB restore dropped the selection moments
   * later: the tap arrived on the right tab, on no conversation. Resolve before comparing.
   */
  function endLandingUnlessTarget(name: string | null) {
    const pending = notifNav.pending;
    if (!pending || pending === name) return;
    if (resolveConversationKey(conversations, pending) === name) return;
    notifNav.clear();
  }

  /**
   * What every selection does first: says it, with its cause, and ends a deep-link landing for
   * another target. A TAP is also the reader's gesture (`readerGesture.ts`): it drops what was
   * carried to the chat page and makes any earlier flow give up its selection. Every other cause
   * COMPLETES something - a flow's own closing selection, a landing reaching its row, a restore -
   * and notes no gesture: a restore is not a pick, so it can never make a flow the reader started
   * give up.
   */
  function beginSelection(name: string, from: SelectionCause, gesture: boolean) {
    console.log(`[SELECT] ${name.slice(0, 8)}... from=${from}`);
    if (gesture) noteReaderGesture({ label: `${name.slice(0, 8)}...`, from });
    endLandingUnlessTarget(name);
  }

  /**
   * The selection that ENDS A FLOW WHICH AWAITED (a creation): made only if the reader made no newer
   * gesture since the flow's own captured `turn` (`selectionTurn.ts`). It completes that gesture,
   * so it notes none. Returns whether it selected.
   */
  function selectAfterAwait(
    turn: SelectionTurn,
    name: string,
    ctx: ConversationContext,
    from: SelectionCause
  ): boolean {
    return turn.select(name, from, () => selectConversationWithCtxAs(name, ctx, from, false));
  }

  /** Asks the history of a conversation just opened by this composable, as the page does for a tap. */
  function loadHistoryOf(name: string, ctx: ConversationContext) {
    const groupId = conversations.get(name)?.id;
    if (groupId) void loadHistoryForConversation(name, groupId, ctx);
  }

  /**
   * Whether a read may be recorded now. False before `mlsReady`: at `localReady` the read mark cannot
   * move (no server time, no session), so opening a thread there must neither zero its badge nor tell
   * the other tabs it was read. Set by the page from the session.
   */
  let readMarksUp: () => boolean = () => true;

  /** Installs the gate of {@link readMarksUp}. */
  function setReadMarkGate(gate: () => boolean): void {
    readMarksUp = gate;
  }

  /**
   * The member is looking at `name`: its badge goes to 0 and the other tabs are told - but only once
   * the read can be recorded (`readMarksUp`). The page calls it again when the session comes up, for
   * the thread that was opened before.
   */
  function acknowledgeRead(name: string): void {
    const convo = conversations.get(name);
    if (!convo) return;
    if (!readMarksUp()) {
      Log.d('READ', `${name.slice(0, 8)}... opened before mlsReady - no read recorded yet`);
      return;
    }
    conversations.set(name, { ...convo, unreadCount: 0 });
    publishConversationRead(name, convo.lastMessageAt ?? 0);
  }

  /** Selects a conversation, naming why (`selectionCause.ts`). */
  function selectConversation(name: string, from: SelectionCause) {
    beginSelection(name, from, from === 'tap');
    dismissDrawerHistoryIfAny();
    dismissSidePanelIfAny();
    selectedContact = name;
    noteSalonOpened(name);
    sendError = '';
    const convo = conversations.get(name);
    if (convo) acknowledgeRead(name);
    if (convo?.id) {
      void loadGroupMembers(convo.id, null);
    }
    ensureMobileConvoHistory();
  }

  /** Call this version when you have the ctx available (inside handlers). */
  function selectConversationWithCtx(name: string, ctx: ConversationContext, from: SelectionCause) {
    selectConversationWithCtxAs(name, ctx, from, from === 'tap');
  }

  /** {@link selectConversationWithCtx}, saying whether it is a gesture or completes one. */
  function selectConversationWithCtxAs(
    name: string,
    ctx: ConversationContext,
    from: SelectionCause,
    gesture: boolean
  ) {
    beginSelection(name, from, gesture);
    dismissDrawerHistoryIfAny();
    dismissSidePanelIfAny();
    selectedContact = name;
    noteSalonOpened(name);
    sendError = '';
    const convo = conversations.get(name);
    if (convo) acknowledgeRead(name);
    if (convo?.conversationType === 'self') {
      void confirmSelfRow(conversations, name, ctx.ensureMls(), ctx.userId, {
        persist: (key) => saveConversation(key, ctx),
      });
    }
    if (convo?.id) {
      void loadGroupMembers(convo.id, ctx);
      void verifyCurrentUserMembership(name, ctx);
    }
    ensureMobileConvoHistory();
  }

  /** Deselects the active conversation and closes the drawer (mobile back-button action). */
  function goBackToMenu() {
    dismissSidePanelIfAny();
    // Cleared synchronously so any rapid click on a new conversation after pressing back pushes a
    // fresh history overlay rather than reusing the stale one.
    leaveThread();
    if (mobileConvoHistoryClose) {
      // abandonHistoryOverlay takes the entry off the stack without calling its close, so the old
      // callback can never clear a newly-selected conversation; the entry stays as a ghost.
      const ref = mobileConvoHistoryClose;
      mobileConvoHistoryClose = null;
      abandonHistoryOverlay(ref);
    }
  }

  function openConversationDrawer() {
    isConversationDrawerOpen = true;
    ensureDrawerHistory();
  }

  function closeConversationDrawer() {
    if (drawerHistoryClose) {
      closeHistoryOverlayFromUi(drawerHistoryClose);
      return;
    }
    isConversationDrawerOpen = false;
  }

  /**
   * Shows one side panel, replacing whatever was open.
   *
   * SWITCHING PANELS UNWINDS THE OLD HISTORY ENTRY FIRST. Pushing a second overlay entry for a
   * panel that is being replaced rather than stacked would make the phone's back gesture need two
   * presses to leave one visible panel, and the second press would close a panel that was never
   * on screen.
   */
  function openSidePanel(kind: ConversationSidePanelKind) {
    if (sidePanel === kind) return;
    if (sidePanel && sidePanelHistoryClose) dismissSidePanelIfAny();
    sidePanel = kind;
    ensureSidePanelHistory();
  }

  function closeSidePanel() {
    if (sidePanelHistoryClose) {
      closeHistoryOverlayFromUi(sidePanelHistoryClose);
      return;
    }
    sidePanel = null;
  }

  /** Opens a panel, or closes it if it is the one already showing. */
  function toggleSidePanel(kind: ConversationSidePanelKind) {
    if (sidePanel === kind) closeSidePanel();
    else openSidePanel(kind);
  }

  // ── Group members ─────────────────────────────────────────────────────────

  /** Concurrent roster loads of one group share one run (`rosterLoadFlight.ts`). */
  const rosterLoads = new RosterLoadFlight();

  /**
   * Reads the group's roster ({@link fetchGroupRoster}) into groupMembers, the ONE list every
   * member surface shows. No-op for channel conversations, and for one this device is no longer in.
   * Re-read on the events that change it: selecting the conversation, and the end of this device's
   * own Add, admission or Remove (each writes the roster before it returns).
   *
   * THE ROSTER OF A RETIRED CONVERSATION IS NOT OURS TO ASK FOR. `GET /api/mls/groups/:id/user-members`
   * (like `.../members`, which this read used until 2026-10-25) is members-only by design, so on a device holding a Remove commit the request has exactly one
   * possible outcome, and it is a 403 in the console of every removed device. Both selection paths
   * fire this one line above `verifyCurrentUserMembership`, which was taught the same fact on
   * 2026-08-23 - this call site was not, which is why GRP-3 still recorded the 403 the next day.
   * The discriminator is durable, local and already in the row (see `membershipIsDurablyLost`).
   *
   * An empty roster is the ANSWER here rather than a fallback: there is no membership to show.
   */
  async function loadGroupMembers(
    id: string,
    ctx: ConversationContext | null,
    opts?: { fresh?: boolean }
  ) {
    if (!ctx) return;
    if (isChannelConversationId(id)) {
      groupMembers = [];
      groupMembersWithoutDevice = [];
      groupMembersJoining = [];
      return;
    }
    const key = findConversationKeyByGroupId(conversations, id);
    if (membershipIsDurablyLost(key ? conversations.get(key) : undefined)) {
      groupMembers = [];
      groupMembersWithoutDevice = [];
      groupMembersJoining = [];
      ctx.log(`[VERIFY] Roster of ${id.slice(0, 8)}… not requested - conversation retired`);
      return;
    }
    // Another conversation's members are never shown while this one's are fetched: the @mention
    // picker would offer group A's people in group B. The same group's refresh keeps its list.
    if (groupMembersFor !== id) {
      groupMembers = [];
      groupMembersWithoutDevice = [];
      groupMembersJoining = [];
    }
    groupMembersFor = id;
    // ONE read per group at a time (`RosterLoadFlight`): the callers that arrive while it runs share
    // its outcome, so a transport failure is read, logged and applied once, not once per caller.
    await rosterLoads.run(
      id,
      async (isCurrent) => {
        try {
          const view = await fetchGroupRosterView(ctx.ensureMls(), id, opts);
          // A fresher read of this group started meanwhile (a write happened): its answer wins.
          if (!isCurrent()) return;
          // The user moved to another conversation while this read ran: the shared list is now
          // that conversation's, and group A's people must not land in group B's @mention picker.
          if (groupMembersFor !== id) return;
          groupMembers = view.members;
          groupMembersWithoutDevice = view.withoutDevice;
          groupMembersJoining = view.joining;
        } catch (e) {
          if (!isCurrent()) {
            ctx.log(
              `[GroupMembers] roster of ${id.slice(0, 8)} failed but a fresher read superseded it`
            );
            return;
          }
          const verdict = rosterReadVerdict(id, e);
          console[verdict.level](verdict.line);
          // Only an authoritative answer replaces the list: no answer (a weak network) keeps the last one.
          // ...and only while this conversation's list is still the one shown.
          if (verdict.replaceList && groupMembersFor === id) {
            groupMembers = [];
            groupMembersWithoutDevice = [];
            groupMembersJoining = [];
          }
        }
      },
      opts
    );
  }

  /** Remembers a membership verdict for 30 s, so a re-selected conversation does not re-ask. */
  function cacheMembership(groupId: string, isMember: boolean) {
    membershipCache.set(groupId, { isMember, expiresAt: Date.now() + 30_000 });
  }

  /**
   * Records the eviction and surfaces it, then answers `false`.
   *
   * Extracted so the LOCAL verdict and the SERVER verdict share one presentation: they are the same
   * conclusion reached from two places, and a second copy of the notice logic is a second chance for
   * them to disagree about what the user sees.
   *
   * IT WROTE NOTHING DOWN, AND THAT WAS THE DEFECT. This is the most user-visible of the five
   * places an eviction is learnt - it runs on every conversation selection - and it was the only
   * one that recorded the fact nowhere: a notice in the thread, `sendError` on the composer, and a
   * thirty-second entry in `membershipCache`, all of which die with the page. The row stayed
   * `active`, so the next load asked the members-only endpoint for its roster again, the re-add
   * guards did not know to stand down, and the fact had to be re-learnt on the next selection, for
   * ever. {@link recordEviction} writes `lifecycle: 'removed'` durably, which is what every one of
   * those readers is already looking at.
   *
   * `sendError` stays here: it is the composer's live state, not a fact about the group.
   */
  async function surfaceRemoval(
    contactName: string,
    convo: Conversation,
    evidence: EvictionEvidence,
    ctx: ConversationContext
  ): Promise<false> {
    console.warn(`[VERIFY] User no longer member of ${convo.id} - showing removal notice`);
    await recordEviction({
      conversations,
      groupId: convo.id,
      evidence,
      askRemovedAt: () => ctx.ensureMls().ownRemovalAt(convo.id),
      ownerId: ctx.userId,
      saveConversation: (key) => saveConversation(key, ctx),
      addMessageToChat: ctx.addMessageToChat,
      log: ctx.log,
    });
    if (selectedContact === contactName) sendError = chat_system_removed_from_group();
    return false;
  }

  /**
   * Checks whether the current user is still a member of the given conversation. Caches the result
   * for 30 s. Attempts server re-registration and direct-conversation repair before surfacing a
   * removal notice.
   *
   * THE LOCAL MLS STATE IS ASKED FIRST, AND ON `false` IT IS THE WHOLE ANSWER. A Remove commit is a
   * signed, ordered statement by a member entitled to make it, already applied and already durable
   * (see `eviction.ts`) - so a device that has one has nothing left to ask anybody. Asking anyway
   * sent `GET /api/mls/groups/:id/members` to an endpoint that is members-only BY DESIGN, which is
   * to say: on the one question worth asking, the request could only ever be refused. That is a
   * 403 in the console of every removed device, and it is learning by failing what a fact already
   * told us. GRP-3 caught it on 2026-08-23.
   *
   * The two paths overlapped rather than disagreed, which is why nothing failed: the eviction was
   * ALSO learnt from the commit, and `convo.lifecycle` carried it. This deletes the overlap instead
   * of reconciling it - the local fact decides, and the server is asked only about what the local
   * state cannot see, which is server-side drift while we ARE still a member.
   */
  async function verifyCurrentUserMembership(
    contactName: string,
    ctx: ConversationContext
  ): Promise<boolean> {
    const convo = conversations.get(contactName);
    if (!convo) return false;
    if (isChannelConversationId(convo.id)) return true;

    const cached = membershipCache.get(convo.id);
    if (cached && cached.expiresAt > Date.now()) return cached.isMember;

    const mlsService = ctx.ensureMls();
    const localMembership = await readLocalMembership({
      mlsService,
      groupId: convo.id,
      context: 'before verifying against the server',
      log: ctx.log,
    });
    // Only `false` short-circuits. `null` means the local state could not say - a conversation whose
    // MLS group this device does not hold - and that is exactly the case the server can still answer.
    if (localMembership === false) {
      cacheMembership(convo.id, false);
      return await surfaceRemoval(contactName, convo, 'membership-check', ctx);
    }

    try {
      const members = await fetchUniqueGroupMembers(mlsService, convo.id);
      if (members.length === 0) {
        cacheMembership(convo.id, true);
        return true;
      }
      const stillMember = members.some((m) => m.toLowerCase() === ctx.userId.toLowerCase());
      if (stillMember) {
        cacheMembership(convo.id, true);
        return true;
      }

      // Self-heal transient server drift first: re-register this device in the
      // gateway membership set, then re-check before attempting any heavy repair.
      try {
        await mlsService.registerMember(convo.id, ctx.userId);
        const repairedMembers = await fetchUniqueGroupMembers(mlsService, convo.id);
        const backInGroup = repairedMembers.some(
          (m) => m.toLowerCase() === ctx.userId.toLowerCase()
        );
        if (backInGroup) {
          ctx.log(`[SYNC] Server re-registration succeeded for ${convo.id}.`);
          cacheMembership(convo.id, true);
          return true;
        }
      } catch (e) {
        // Non-blocking - the repair below is what answers. But a swallowed branch logs: this is
        // where a re-registration that never works would sit silently for ever.
        ctx.log(`[SYNC] Server re-registration of ${convo.id.slice(0, 8)}… failed: ${String(e)}`);
      }

      if (convo.conversationType === 'direct') {
        const localGroups = new SvelteSet(mlsService.getLocalGroups());
        if (localGroups.has(convo.id)) {
          // We still have valid local MLS state: avoid destructive auto-repair
          // (new group creation) and keep operating while sync converges.
          ctx.log(
            `[WARN] Server membership missing for ${convo.id}, heavy repair skipped (local MLS state present).`
          );
          console.warn(
            `[VERIFY] Server membership missing for ${convo.id} but local MLS state present - skipping repair`
          );
          return true;
        }

        try {
          // `convo.id`, not `contactName`: this function is reached through the map KEY, and for a
          // direct conversation learnt from a Welcome that key is the peer's user id. `requestReAdd`
          // is addressed by GROUP id - the same distinction `localGroups.has(convo.id)` two lines
          // above already makes.
          await requestReAdd(convo.id, {
            mlsService,
            storage: ctx.storage,
            userId: ctx.userId,
            deviceKey: () => ctx.deviceKeyB64,
            conversations,
            getSelectedContact: () => selectedContact,
            setSelectedContact: (id: string | null) => {
              if (id) selectConversationWithCtx(id, ctx, 'group-create');
            },
            saveConversation: (name: string) => saveConversation(name, ctx),
            onGroupReady: captureGroupReadyAnnouncer(),
            log: ctx.log,
          });
          console.log(`[VERIFY] Direct conversation ${convo.id} recovery triggered`);
          return true;
        } catch (error) {
          Log.w(
            'useConversations',
            `recovery of the direct conversation ${convo.id} failed - showing the removal notice`,
            error
          );
        }
      }
      return await surfaceRemoval(contactName, convo, 'server-refusal', ctx);
    } catch (e) {
      // A STATUS CODE IS AN ANSWER, A TRANSPORT FAILURE IS NOT - and this `catch` used to make no
      // such distinction: it answered `true` to everything, so the server saying "you are not a
      // member" in the clearest way it has was read as "still a member". It failed in the unsafe
      // direction, on the exact input it was most likely to see.
      if (isNotAGroupMember(e)) {
        cacheMembership(convo.id, false);
        return await surfaceRemoval(contactName, convo, 'server-refusal', ctx);
      }
      // Anything else - unreachable, 5xx, a refused token - says NOTHING about membership, so it
      // must not retire a conversation. `true` keeps the client working; the log is what stops the
      // branch from being silent, since this is where a real outage would hide.
      ctx.log(`[VERIFY] Membership of ${convo.id.slice(0, 8)}… could not be checked: ${String(e)}`);
      return true;
    }
  }

  // ── Group operations ──────────────────────────────────────────────────────

  /**
   * Shared cleanup for delete and leave: records the departure locally, calls an optional server
   * action, then purges the local MLS + UI state regardless of whether the server call succeeds.
   *
   * THE DEPARTURE IS RECORDED BEFORE IT IS ACTED ON, AND THAT ORDERING IS THE POINT. The row used
   * to be purged at the very END, so for the whole span of the server action, the WASM forget and
   * the state persist that follow it - hundreds of milliseconds to seconds - a conversation this
   * device had irrevocably given up still looked exactly like a live one. `loadGroupMembers` is
   * fired by a `$effect` over the conversations map, so ANY write inside that span - the
   * `memberLeft` system message this very path adds - re-ran it against a group whose server-side
   * membership had just been revoked, and asked a members-only endpoint the one question it is
   * certain to refuse. That is a `GET /api/mls/groups/:id/members -> 403` in the leaver's console,
   * intermittent by nature, and GRP-6 recorded it on 2026-08-24.
   *
   * A guard on the asker would have been the THIRD door patched on this one endpoint (audit S5,
   * `membershipIsDurablyLost`), so this closes the seam instead: `lifecycle: 'removed'` is the
   * durable local statement "this device is out", every reader of it already behaves correctly on
   * that answer - no roster, no send, no recovery - and the purge below then removes the row. The
   * only overlap there ever was is the window where the row disagreed with the decision, and it is
   * gone rather than reconciled.
   *
   * A crash inside the window is IMPROVED by this, not risked: it now leaves a row the UI can
   * explain and the user can clear in one click, where before it left a live-looking conversation
   * with no MLS state behind it - unusable, and refused by the server on every selection.
   *
   * The UI reset moves up for the same reason and one more: the "removed" banner offers a
   * delete-locally button, and it must not appear under a conversation the user is already leaving.
   *
   * AND THE SERVER CALL IS WRITTEN DOWN BEFORE IT IS MADE, for the same class of reason one rung
   * further out. Retiring first closed the window where the LOCAL row disagreed with the decision;
   * `recordPendingGroupExit` closes the window where the SERVER does. DEL-10 caught the second on
   * 2026-08-24: with the link cut, the delete was attempted, the failure was caught and logged, and
   * the purge ran anyway - so the group survived on the server with no client able to open it, and
   * `discoverMissingGroups` handed it back as a placeholder. The decision now outlives the failed
   * attempt, and {@link drainPendingGroupExits} completes it on the next reconnect.
   *
   * `exitKind` is PASSED, never inferred from `label`: the drain has to make the same call the
   * caller meant, and a verb read back out of a display string is a verb one edit away from wrong.
   */
  async function exitGroupAndCleanup(
    contactKey: string,
    convo: Conversation,
    serverAction: (mlsService: IMlsService, noticeId?: string) => Promise<void>,
    label: string,
    exitKind: PendingGroupExit['kind'],
    ctx: ConversationContext
  ) {
    const mlsService = ctx.ensureMls();
    // THE OWED READ MARK GOES FIRST, AND SYNCHRONOUSLY. Dropping the selection below ends the open
    // conversation's read debounce, whose cleanup hands every OWED mark to the outbox - and a mark of
    // this group, queued there, is a frame the server refuses with 403 once the membership ends
    // (GRP-6, 2026-10-22). Revoked here, before any await, the ledger no longer names the group when
    // that cleanup runs, and nothing re-enqueues it at the next sign-in; the outbox's exit drain below
    // settles what was already queued, and the owed exit makes the outbox refuse any later mark.
    forgetDmReadMark(ctx.userId, convo.id);
    if (contactKey !== convo.id) forgetDmReadMark(ctx.userId, contactKey);
    await retireConversation({
      conversations,
      key: contactKey,
      groupId: convo.id,
      saveConversation: (key) => saveConversation(key, ctx),
    });
    membershipCache.delete(convo.id);
    selectedContact = null;
    isConversationDrawerOpen = false;
    sendError = '';
    groupMembers = [];
    groupMembersWithoutDevice = [];
    groupMembersJoining = [];
    ctx.log(`[${label}] ${convo.id.slice(0, 8)}… retired locally before the server action`);
    // THE SERVER CALL IS OWED BEFORE IT IS ATTEMPTED, and that row is what DEL-10 was missing. The
    // purge below is unconditional by design - the user has left, and a conversation they cannot
    // leave because the network is down would be worse than any of this - but before this row the
    // purge was also the END of the story: a delete that never reached the server left the group
    // standing, the MLS state destroyed, and `discoverMissingGroups` handing the group back.
    // See `pendingGroupExits` for the whole reasoning; the drain replays this on reconnect.
    // The id of a leave's `memberLeft` notice, minted HERE so the owed row and the frame share it.
    const noticeId = exitKind === 'leave' ? crypto.randomUUID() : undefined;
    await recordPendingGroupExit(ctx.storage, convo.id, exitKind, ctx.log, noticeId);
    // NOTHING OF THIS GROUP MAY STILL BE QUEUED OR ON THE WIRE WHEN THE SERVER ENDS THE MEMBERSHIP:
    // every such frame is refused 403 by then and parked until the next sign-in, for a group this
    // device no longer holds. The outbox therefore SETTLES the group first - it awaits a send in
    // flight, sends what still can go (the membership and the MLS state exist until the server step,
    // so a text written just before leaving arrives), and withdraws only what cannot, logging it by
    // kind. The owed exit recorded just above is what makes every later enqueue for the group refuse
    // itself, and every ordinary flush withdraw the group's rows - so a kill before this drain leaves
    // nothing that the relaunch's replay of the exit could race into a 403. The leave's own `memberLeft` notice is not in the outbox: it is a direct send whose
    // acceptance `leaveGroupAndBroadcast` awaits.
    await drainOutboxForExit(convo.id, exitKind === 'leave' ? 'leave' : 'delete').catch(
      (e: unknown) =>
        ctx.log(
          `[${label}] outbox of ${convo.id.slice(0, 8)}… NOT settled before the server step - any entry left will be refused once the membership ends: ${String(e)}`
        )
    );
    try {
      const onServer = await isGroupActiveOnServer(mlsService, ctx.userId, convo.id);
      if (onServer !== false) {
        await serverAction(mlsService, noticeId);
      } else {
        ctx.log(`[${label}] Groupe ${convo.id} absent du serveur - purge MLS/UI locale`);
      }
      // MANUAL delete/leave: record the per-user dismiss so the conversation also disappears from
      // the user's OTHER devices (rules 3 & 5) - their discovery purges it instead of showing the
      // "deleted" banner (reserved for peer deletions / exclusions). Best-effort: the local purge
      // below happens either way.
      await mlsService.dismissGroup(convo.id).catch((e: unknown) => {
        ctx.log(
          `[${label}] dismissGroup(${convo.id}) failed - other devices keep it: ${String(e)}`
        );
      });
      // ANSWERED - the group is gone, or was never there. Either way nothing is owed.
      await clearPendingGroupExit(ctx.storage, convo.id, ctx.log);
    } catch (e) {
      // TWO OUTCOMES WEARING ONE CATCH UNTIL NOW, and they are not the same fact. A status is the
      // server ANSWERING; a transport failure is the absence of an answer, and only the second
      // leaves something owed. `isGroupActiveOnServer` returns `null` rather than throwing on a
      // failed probe, so what lands here is the serverAction itself.
      const failure = classifyExitFailure(e);
      if (failure === 'already-gone') {
        ctx.log(`[${label}] Deja fait cote serveur - purge MLS/UI locale`);
        await mlsService.dismissGroup(convo.id).catch((e: unknown) => {
          ctx.log(
            `[${label}] dismissGroup(${convo.id}) failed - other devices keep it: ${String(e)}`
          );
        });
        await clearPendingGroupExit(ctx.storage, convo.id, ctx.log);
      } else if (failure === 'refused') {
        // Reachable and refusing. The exit is KEPT, because a server that is up and saying no is a
        // defect to find, never a decision to forget.
        ctx.log(
          `[${label}] Serveur joignable mais REFUS (${String(e)}) - sortie conservee, purge locale`
        );
      } else {
        // NO ANSWER. Not "an error to log and move past" - this is the one branch that leaves work
        // behind, so it accuses, and the row it kept is what the next reconnect replays.
        ctx.log(
          `[${label}] Serveur INJOIGNABLE (${String(e)}) - sortie CONSERVEE, rejouee a la reconnexion`
        );
      }
    }
    await purgeOrphanGroup({
      conversations,
      mlsService,
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      contactKey,
      groupId: convo.id,
      deleteConversation: ctx.storage ? (key) => ctx.storage!.deleteConversation(key) : undefined,
      log: ctx.log,
    });
  }

  /**
   * Creates a new named MLS group, persists it, and selects it in the UI.
   *
   * Returns the creation's own answer unchanged: the modal that called it needs to know whether to
   * close, and a wrapper that swallowed the outcome is exactly what left it closing over a group
   * that had just been deleted server-side.
   */
  async function createNewGroup(
    nameRaw: string,
    ctx: ConversationContext
  ): Promise<ConversationOutcome> {
    const turn = noteReaderGesture({
      label: 'a new group',
      from: 'group-create',
      releaseLanding: true,
    });
    // A FOLLOWER TAB HANDS THE CREATION TO THE LEADER, which alone may commit (`tabCommitDelegation`).
    if (mlsGestureHost().handsOver()) {
      return createThroughLeader(
        turn,
        () => mlsGestureHost().handOver({ kind: 'create-group', name: nameRaw }),
        ctx,
        'group-create'
      );
    }
    return createGroup(nameRaw, {
      mlsService: ctx.ensureMls(),
      storage: ctx.storage,
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      historyBaseUrl: ctx.historyBaseUrl,
      conversations,
      selectConversation: (name) => selectAfterAwait(turn, name, ctx, 'group-create'),
      saveConversation: (name) => saveConversation(name, ctx),
      log: ctx.log,
    });
  }

  /**
   * Opens "Mes notes", creating it the first time (`createSelfConversation`). The row is drawn in
   * the list whether or not this device holds it yet, so this is the one gesture behind it.
   * Forwards the outcome: `self-conversation-arriving` is said to the reader, not swallowed.
   *
   * `silent` creates or finds it without selecting it - the notepad's move posts into it from the
   * background (`notepadMigration.ts`), and a conversation opening by itself would take the screen.
   *
   * Otherwise it is the reader's gesture, and it OPENS what it selects - selection and history, as a
   * tap does - so the page never selects again after it: a page re-select would land over a pick the
   * reader made while notes were created, and wrote a second `[SELECT]` line when they existed.
   */
  async function openSelfConversation(
    ctx: ConversationContext,
    opts: { silent?: boolean } = {}
  ): Promise<ConversationOutcome> {
    const silent = opts.silent === true;
    ctx.log(`[SELF] ${silent ? 'held or created for a background post' : 'open requested'}`);
    // A FOLLOWER TAB HANDS THE CREATION TO THE LEADER, which alone may commit (`tabCommitDelegation`).
    // A row this tab already draws is simply opened: opening commits nothing.
    const held = findSelfConversation(conversations);
    if (held) {
      // A row typed self is believed only when the group's own tree is this account's alone.
      const state = await selfTreeState(ctx.ensureMls(), held[0], ctx.userId);
      // NOT HELD is not "arriving" either: the creation asks the server whether any device holds it
      // (`createSelfConversation`), so a group whose only holder is gone is replaced, not awaited.
      if (state !== 'not_held') {
        if (state !== 'mine') return { ok: false, reason: 'creation-failed' };
        if (!silent) {
          selectConversationWithCtx(held[0], ctx, 'tap');
          loadHistoryOf(held[0], ctx);
        }
        return { ok: true, key: held[0] };
      }
    }
    // A SILENT CALLER (calendar flush, notepad move) does not ask again what the server already
    // answered: another device holds the group and its Welcome has not landed. Only an explicit open
    // goes to the server, whose answer may have changed.
    if (silent && silentOpenIsArriving(ctx.ensureMls(), ctx.userId)) {
      return { ok: false, reason: 'self-conversation-arriving' };
    }
    const turn = silent
      ? captureSelectionTurn()
      : noteReaderGesture({ label: 'Mes notes', from: 'tap', releaseLanding: true });
    if (mlsGestureHost().handsOver()) {
      return createThroughLeader(
        turn,
        () => mlsGestureHost().handOver({ kind: 'create-self' }),
        ctx,
        silent ? null : 'tap',
        (key) => loadHistoryOf(key, ctx)
      );
    }
    return createSelf({
      mlsService: ctx.ensureMls(),
      storage: ctx.storage,
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      historyBaseUrl: ctx.historyBaseUrl,
      conversations,
      selectConversation: silent
        ? (name) => ctx.log(`[SELF] ${name.slice(0, 8)}... ready, left unselected (background)`)
        : (name) => {
            if (selectAfterAwait(turn, name, ctx, 'tap')) loadHistoryOf(name, ctx);
          },
      saveConversation: (name) => saveConversation(name, ctx),
      log: ctx.log,
    });
  }

  /**
   * A creation a FOLLOWER tab handed to the leader (`tabCommitDelegation.ts`): the leader created the
   * conversation in its own map and store, and this tab draws it from the store - which both tabs
   * share - then selects it for `select`, its cause, unless that is null (a background creation) or
   * the reader picked something else while the leader answered (`turn`, captured at the gesture: a
   * leader in its own reload can take seconds).
   * A refusal of the hand-over is a creation refusal like any other, said by the modal
   * (`delegationCreationRefusal`).
   *
   * THIS TAB'S MLS COPY DOES NOT HOLD THE NEW GROUP, and never will before a reload: it was loaded
   * once. That is the condition every follower is already in for a group the leader joined after the
   * load, and it is safe because a follower neither encrypts (its sends go through the leader's
   * outbox) nor decrypts a group it does not hold ({@link loadHistoryForConversation}).
   */
  async function createThroughLeader(
    turn: SelectionTurn,
    delegate: () => Promise<
      | DelegatedOutcome<'create-group'>
      | DelegatedOutcome<'create-self'>
      | DelegatedOutcome<'start-direct'>
    >,
    ctx: ConversationContext,
    select: SelectionCause | null,
    onSelected?: (key: string) => void
  ): Promise<ConversationOutcome> {
    const answer = await delegate();
    if (answer.status === 'refused') {
      ctx.log(`[TAB-COMMIT] a creation handed to the leader tab was refused (${answer.reason})`);
      return { ok: false, reason: delegationCreationRefusal(answer.reason) };
    }
    const outcome = answer.value;
    if (!outcome.ok || outcome.key === null) return outcome;
    await adoptConversationFromStore(outcome.key, ctx);
    if (select && conversations.has(outcome.key)) {
      if (selectAfterAwait(turn, outcome.key, ctx, select)) onSelected?.(outcome.key);
    }
    return outcome;
  }

  /**
   * Draws a conversation the LEADER tab created for this one, from the store the leader wrote it to
   * before answering (its executor saves it first, see {@link delegatedCommitExecutors}). A row this
   * map already holds (a relay, a restore) is left as it is.
   */
  async function adoptConversationFromStore(key: string, ctx: ConversationContext): Promise<void> {
    if (conversations.has(key)) return;
    if (!ctx.storage) {
      console.warn(
        `[TAB-COMMIT] ${key.slice(0, 8)}... created by the leader tab, but this tab has no store open - not drawn`
      );
      return;
    }
    const read = await readLandingPreview({
      storage: ctx.storage,
      deviceKeyB64: ctx.deviceKeyB64,
      userId: ctx.userId,
      targetId: key,
    });
    if (typeof read === 'string') {
      // The leader saved it before answering, so this is a defect upstream, said as one.
      console.error(
        `[TAB-COMMIT] ${key.slice(0, 8)}... created by the leader tab is not readable from the store (${read}) - not drawn`
      );
      return;
    }
    if (conversations.has(key)) return;
    conversations.set(key, read.row);
    ctx.log(`[TAB-COMMIT] ${key.slice(0, 8)}... created by the leader tab, drawn from the store`);
  }

  /** The conversation key whose row carries group `groupId`, if this map holds one. */
  function conversationKeyOfGroup(groupId: string): string | null {
    if (conversations.get(groupId)?.id === groupId) return groupId;
    for (const [key, convo] of conversations) if (convo.id === groupId) return key;
    return null;
  }

  /**
   * THE LEADER HALF of the gestures a follower tab hands over (`tabCommitDelegation.ts`): each runs
   * the very path this tab's own gesture runs, on this tab's authoritative state, and answers by
   * value. Nothing here selects or opens anything - the member is looking at the OTHER tab.
   *
   * `ctxOf` is read at each execution, never at registration: the session (store, device key) is
   * not up when the executors are registered. Nothing here WAITS for it: the server runs a request
   * only once this tab's session is live (`setDelegationReadiness`), and answers it otherwise.
   */
  function delegatedCommitExecutors(
    ctxOf: () => ConversationContext
  ): Pick<
    DelegatedCommitExecutors,
    'create-group' | 'create-self' | 'start-direct' | 'invite' | 'remove'
  > {
    /** A created conversation is in the STORE before the follower is told to read it from there. */
    const savedFirst = async (
      outcome: ConversationOutcome,
      ctx: ConversationContext
    ): Promise<ConversationOutcome> => {
      if (outcome.ok && outcome.key !== null) await saveConversation(outcome.key, ctx);
      return outcome;
    };
    const depsOf = (ctx: ConversationContext) => ({
      mlsService: ctx.ensureMls(),
      storage: ctx.storage,
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      historyBaseUrl: ctx.historyBaseUrl,
      conversations,
      selectConversation: () => {},
      saveConversation: (name: string) => saveConversation(name, ctx),
      log: ctx.log,
    });
    return {
      'create-group': async ({ name }) => {
        const ctx = ctxOf();
        return savedFirst(await createGroup(name, depsOf(ctx)), ctx);
      },
      'create-self': async () => {
        const ctx = ctxOf();
        return savedFirst(await createSelf(depsOf(ctx)), ctx);
      },
      'start-direct': async ({ contact }) => {
        const ctx = ctxOf();
        return savedFirst(await startConversation(contact, { ...depsOf(ctx), silent: true }), ctx);
      },
      invite: async ({ groupId, memberIds }) => {
        const ctx = ctxOf();
        const key = conversationKeyOfGroup(groupId);
        const convo = key ? conversations.get(key) : undefined;
        if (!convo) {
          console.warn(
            `[TAB-COMMIT] invite into ${groupId.slice(0, 8)}...: the leader tab holds no such conversation - nothing added`
          );
          return { kind: 'not-added', reason: 'failed' };
        }
        return inviteMembersToGroup(memberIds, convo, {
          ...depsOf(ctx),
          addMessageToChat: ctx.addMessageToChat,
        });
      },
      remove: async ({ groupId, memberId }): Promise<DelegatedRemovalResult> => {
        const ctx = ctxOf();
        const key = conversationKeyOfGroup(groupId);
        if (!key) {
          console.warn(
            `[TAB-COMMIT] remove from ${groupId.slice(0, 8)}...: the leader tab holds no such conversation - nothing recorded`
          );
          return 'not-removed';
        }
        try {
          return await removeMemberAndBroadcast({
            mlsService: ctx.ensureMls(),
            groupId,
            memberId,
            userId: ctx.userId,
            deviceKeyB64: ctx.deviceKeyB64,
            ownNotice: { contactName: key, addMessageToChat: ctx.addMessageToChat },
          });
        } catch (e) {
          // Classified by TYPE, as the gesture in this tab does (`handleRemoveMember`).
          ctx.log(`[TAB-COMMIT] removal of ${memberId.slice(0, 8)} not complete: ${String(e)}`);
          return e instanceof MemberRemovalNotCommittedError
            ? 'recorded-not-committed'
            : 'not-removed';
        }
      },
    };
  }

  /** Invites one or more users (by ID) to the currently selected group, then refreshes the member list. No-op for DMs or channels. */
  async function inviteMembersToCurrentGroup(memberIds: string[], ctx: ConversationContext) {
    if (!selectedContact) return;
    await inviteMembersToGroupAt(selectedContact, memberIds, ctx);
  }

  /**
   * Creates a group of `memberIds` from the "Nouvelle discussion" panel - named `nameRaw`, or
   * UNNAMED when it is blank (owner, 2026-11-17: the members' first names are then drawn on every
   * device, and nothing is stored) - and invites them into it.
   *
   * Two commits, in the order every creation already takes: the creation adds this account's own
   * devices, then the invitation adds the people chosen. The invitation's outcome is told by
   * `inviteMembersToGroupAt` like any other (`reportBulkAdditionOutcome`), so a person it could not
   * reach is named, and the group the creator now holds can be completed from its panel. Addressed
   * by the KEY the creation answered, never by whatever happens to be selected by then.
   */
  async function createGroupWithMembers(
    nameRaw: string,
    memberIds: string[],
    ctx: ConversationContext
  ): Promise<ConversationOutcome> {
    const outcome = await createNewGroup(nameRaw, ctx);
    if (!outcome.ok || outcome.key === null) return outcome;
    ctx.log(
      `[GROUP] created ${nameRaw.trim() ? 'a named' : 'an unnamed'} group; inviting the ${memberIds.length} person(s) chosen`
    );
    try {
      await inviteMembersToGroupAt(outcome.key, memberIds, ctx);
    } catch (e) {
      // THE GROUP EXISTS: an invitation that threw must not leave the panel open over it (a retry
      // would create a second group) nor an unhandled rejection with no line. The panel closes on
      // the group, which can be completed from its own member list; the cause is the line.
      ctx.log(`[GROUP] the invitation into the new group threw: ${String(e).slice(0, 240)}`);
      console.error(
        `[GROUP] the group was created but inviting the chosen people threw - it can be completed from its member list`,
        e
      );
    }
    return outcome;
  }

  /** Invites one or more users (by ID) to the group stored at `key`, then refreshes the member list. No-op for DMs or channels. */
  async function inviteMembersToGroupAt(
    key: string,
    memberIds: string[],
    ctx: ConversationContext
  ) {
    const convo = conversations.get(key);
    if (!convo) return;
    if ((convo.conversationType ?? 'group') !== 'group') return; // DMs and channels cannot be invaded
    const normalized = [
      ...new SvelteSet(memberIds.map((id) => id.trim().toLowerCase()).filter(Boolean)),
    ];
    if (normalized.length === 0) return;
    // Optimistic UI: expose the invitees as pending immediately; the invite flow
    // (device fetch + bulk commit + welcomes) takes several seconds.
    pendingInvites = { groupId: convo.id, ids: normalized };
    try {
      // A FOLLOWER TAB HANDS THE INVITATION TO THE LEADER (`tabCommitDelegation.ts`) and reports
      // the leader's answer exactly as its own.
      if (mlsGestureHost().handsOver()) {
        // The follower's own calls wait for the leader's commit too (`ownMembershipCommit.ts`).
        const lower = holdOwnMembershipCommit(convo.id);
        const answer = await (async () => {
          try {
            return await mlsGestureHost().handOver({
              kind: 'invite',
              groupId: convo.id,
              memberIds: normalized,
            });
          } finally {
            lower();
          }
        })();
        if (answer.status === 'refused') {
          reportDelegationRefusal(answer.reason);
          return;
        }
        void reportBulkAdditionOutcome(answer.value, normalized).catch((e: unknown) =>
          console.warn(
            `[GROUP] the outcome of an invitation could not be told: ${String(e).slice(0, 120)}`
          )
        );
        await loadGroupMembers(convo.id, ctx, { fresh: true });
        return;
      }
      const outcome = await inviteMembersToGroup(normalized, convo, {
        mlsService: ctx.ensureMls(),
        storage: ctx.storage,
        userId: ctx.userId,
        deviceKeyB64: ctx.deviceKeyB64,
        historyBaseUrl: ctx.historyBaseUrl,
        conversations,
        selectConversation: (name) => selectConversationWithCtx(name, ctx, 'group-create'),
        saveConversation: (name) => saveConversation(name, ctx),
        addMessageToChat: ctx.addMessageToChat,
        log: ctx.log,
      });
      // NEVER A SILENT REFUSAL, NOR A SILENT PARTIAL ADD: the member is the only one who can retry an
      // invitation, for everybody or for the people it left out.
      void reportBulkAdditionOutcome(outcome, normalized).catch((e: unknown) =>
        console.warn(
          `[GROUP] the outcome of an invitation could not be told: ${String(e).slice(0, 120)}`
        )
      );
      // FRESH: a roster read begun before the commit's write must not be joined (pre-Add roster).
      await loadGroupMembers(convo.id, ctx, { fresh: true });
    } catch (e) {
      // `processBulkAddition` lets only this refusal through; anything else is its own to report.
      if (!reportFollowerTabRefusal(e)) throw e;
    } finally {
      pendingInvites = null;
    }
  }

  /**
   * Re-plans a member's invitation whose KEPT commit did not land (`owedInvitations.ts`, OFF-3) and
   * tells the member every ending it does not complete - `makeLostInvitationReplanner`, bound here.
   */
  function lostInvitationReplanner(
    ctx: ConversationContext,
    mlsService: IMlsService,
    gen: RestoreGeneration
  ): OwedInvitationReplanner {
    return makeLostInvitationReplanner({
      // The session that registered it: retired by the sign-out (`invalidateRestores`).
      isCurrent: () => !gen.retired,
      conversations,
      mlsService,
      replan: (owed, convo) =>
        replanLostInvitation(owed, convo, {
          mlsService,
          storage: ctx.storage,
          userId: ctx.userId,
          deviceKeyB64: ctx.deviceKeyB64,
          historyBaseUrl: ctx.historyBaseUrl,
          conversations,
          selectConversation: (name) => selectConversationWithCtx(name, ctx, 'group-create'),
          saveConversation: (name) => saveConversation(name, ctx),
          log: ctx.log,
          addMessageToChat: ctx.addMessageToChat,
        }),
      report: reportLostInvitation,
      afterCompleted: (convo) => loadGroupMembers(convo.id, ctx, { fresh: true }),
    });
  }

  /** What a member's answer to a join ask needs, bound to this context (`joinAnswers.ts`). */
  function joinAnswerDeps(ctx: ConversationContext): JoinAnswerDeps {
    const mlsService = ctx.ensureMls();
    return {
      mlsService,
      conversations,
      invite: (userIds, convo, answering) =>
        inviteMembersToGroup(
          userIds,
          convo,
          {
            mlsService,
            storage: ctx.storage,
            userId: ctx.userId,
            deviceKeyB64: ctx.deviceKeyB64,
            historyBaseUrl: ctx.historyBaseUrl,
            conversations,
            selectConversation: (name) => selectConversationWithCtx(name, ctx, 'group-create'),
            saveConversation: (name) => saveConversation(name, ctx),
            addMessageToChat: ctx.addMessageToChat,
            log: ctx.log,
          },
          answering ? { answering } : {}
        ),
      collectStrayLeaves: async (groupId) =>
        (
          await removeStrayLeaves(mlsService, [groupId], ctx.userId, ctx.log, (id, departures) =>
            drawDepartureNotices(ctx, id, departures)
          )
        ).includes(groupId),
      confirmedTree: (groupId) =>
        readConfirmedTree(mlsService, groupId, ctx.userId, '[JOIN_REQUEST]', () => false),
      log: ctx.log,
    };
  }

  /**
   * A member ADMITS a new person who asked to join (`joinRequests.svelte.ts`): the same Add as an
   * invitation from the member list, built and signed by this device (`admitJoinRequest`). Says
   * whether the person is now in the tree, so the ask stays on screen when the Add did not happen.
   */
  async function approveJoinRequest(
    request: JoinRequest,
    ctx: ConversationContext
  ): Promise<JoinAnswerResult> {
    const result = await admitJoinRequest(request, joinAnswerDeps(ctx));
    if (result.done && selectedContact === request.groupId) {
      await loadGroupMembers(request.groupId, ctx, { fresh: true });
    }
    return result;
  }

  /**
   * A member DECLINES a person with no leaf who asks to join: their roster row and pending devices
   * leave the server (`declineJoinRequest` in `joinAnswers.ts`), which is what stops the ask coming
   * back.
   */
  async function declineJoinRequest(
    request: JoinRequest,
    ctx: ConversationContext
  ): Promise<JoinAnswerResult> {
    return declineJoinAsk(request, joinAnswerDeps(ctx));
  }

  /**
   * Opens or creates a direct 1-to-1 conversation with the given user.
   *
   * Forwards the outcome for the same reason `createNewGroup` does.
   */
  async function startNewConversation(
    contactNameRaw: string,
    ctx: ConversationContext,
    opts: StartConversationOptions
  ): Promise<ConversationOutcome> {
    const select = opts.silent ? null : opts.from;
    // A press of the reader's own (a contact picked) is a gesture; the DM a profile asked for is
    // opened by the landing that consumed that press (`pending-open`), so it notes none.
    const turn =
      select === 'tap'
        ? noteReaderGesture({ label: 'a DM', from: 'tap', releaseLanding: true })
        : captureSelectionTurn();
    if (mlsGestureHost().handsOver()) {
      return createThroughLeader(
        turn,
        () => mlsGestureHost().handOver({ kind: 'start-direct', contact: contactNameRaw }),
        ctx,
        select
      );
    }
    return startConversation(contactNameRaw, {
      mlsService: ctx.ensureMls(),
      storage: ctx.storage,
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      historyBaseUrl: ctx.historyBaseUrl,
      conversations,
      selectConversation: (name) => {
        if (select) selectAfterAwait(turn, name, ctx, select);
      },
      saveConversation: (name) => saveConversation(name, ctx),
      log: ctx.log,
      silent: select === null,
    });
  }

  /**
   * Applies `patch` to the conversation as it stands NOW, never to a snapshot taken before an await:
   * whatever was written in between (a notice, a message) survives. A conversation gone meanwhile is
   * left gone.
   */
  function patchConversation(key: string, patch: Partial<Conversation>): void {
    const current = conversations.get(key);
    if (current) conversations.set(key, { ...current, ...patch });
  }

  /**
   * Whether the selected conversation's `memberAdded` notice offers "Envoyer l'historique des
   * messages" for `userId` - the newcomer predicate (`canOfferHistoryTo`), read against the roster
   * this composable holds for the selected group, and gated on the served client floor
   * (`floorDrawsGrantNotice`: every admitted build must draw the grant's notice, principle 1).
   */
  function canSendHistoryTo(userId: string, selfId: string, noticeId?: string): boolean {
    const key = selectedContact;
    const minClientVersion = getAppVersionCheck()?.minClientVersion ?? null;
    noteHistoryGrantFloor(minClientVersion);
    const offered = canOfferHistoryTo({
      conversation: key ? conversations.get(key) : null,
      target: userId,
      self: selfId,
      members: groupMembers,
      minClientVersion,
    });
    if (!offered) return false;
    // Someone who already received it is not offered it again.
    if (historyGrantStanding(userId) !== 'available') return false;
    // Only the person's LATEST addition carries the button: an earlier one is a window long closed.
    const rows = (key ? conversations.get(key)?.messages : undefined) ?? [];
    if (latestAdditionOf(rows, canonicalUserId(userId), canonicalUserId) !== noticeId) return false;
    // A button that would send nothing is not shown: a message must stand before this addition.
    return (
      key !== null &&
      noticeId !== undefined &&
      messageStandsBeforeNotice(key, noticeId, selfId) === true
    );
  }

  /**
   * Where `userId` stands for a grant in the selected group: `left` (off the roster), `received` (a
   * `historyGranted` notice names them in the rows held), else `available`. Read by the dialog, which
   * shows the first two as such and does not tick them.
   */
  function historyGrantStanding(userId: string): GrantStanding {
    const key = selectedContact;
    const rows = (key ? conversations.get(key)?.messages : undefined) ?? [];
    const who = canonicalUserId(userId);
    return grantStanding(who, {
      onRoster: groupMembers.some((mm) => canonicalUserId(mm) === who),
      grantedTo: grantedNewcomersIn(rows, canonicalUserId),
    });
  }

  /**
   * Per account and notice: whether this device's store holds a readable message before it, read
   * with the number of rows held before the notice (`rowsBefore`). A YES STAYS YES. A NO is read
   * again only when that number changes - an older page or restored rows arrived; a live row can
   * never precede an existing notice, so it never re-walks the store. Keyed by account: another
   * account's answer is never read.
   */
  const offerBasis = new SvelteMap<string, { before: number; value: boolean }>();
  // Plain, untracked bookkeeping: the effect that starts the reads must not read what it writes.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- must stay untracked, see above
  const offerInFlight = new Set<string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- must stay untracked, see above
  const memberAddedById = new Map<string, boolean>();
  let lastOfferScan = '';

  /** {@link isMemberAddedRow}, answered once per message id (a row's content never changes kind). */
  function isMemberAddedRowMemo(row: { id: string; content: string }): boolean {
    let v = memberAddedById.get(row.id);
    if (v === undefined) {
      v = isMemberAddedRow(row);
      memberAddedById.set(row.id, v);
    }
    return v;
  }

  /**
   * THE FACT BEHIND "SEND THE HISTORY", read WITHOUT writing anything (it runs inside a `$derived`):
   * `true` when a readable message (`isHistoryCarriedRow`) is held before the notice, or when the
   * store read ({@link startHistoryOfferReads}) answered yes for the rows held now; `false` while
   * it is unanswered - nothing is offered on a guess, and nothing is timed.
   */
  function messageStandsBeforeNotice(key: string, noticeId: string, account: string): boolean {
    const convo = conversations.get(key);
    const notice = convo?.messages.find((m) => m.id === noticeId);
    if (!convo || !notice) return false;
    const at = messageTime(notice);
    if (sendableBefore(convo.messages, at)) return true;
    const known = offerBasis.get(`${account}|${noticeId}`);
    // A stored YES is final whatever `before` became; only a NO is tied to the rows it was read on.
    return known?.value === true;
  }

  /**
   * Starts, for every `memberAdded` notice of the selected conversation that the rows held do not
   * answer, the ONE store walk that does (`storeHoldsSendableBefore`), and stores its verdict. Called
   * from an `$effect` of the page (never from a render: it writes), so it re-runs when rows change;
   * an answer already held for the same rows is not read again.
   */
  function startHistoryOfferReads(
    ctx: Pick<ConversationContext, 'storage' | 'deviceKeyB64' | 'userId' | 'log'>
  ): void {
    const key = selectedContact;
    const convo = key ? conversations.get(key) : undefined;
    const { storage, deviceKeyB64, userId, log } = ctx;
    if (!key || !convo || !storage || isChannelConversationId(key)) return;
    // The effect re-runs at every row; the scan is repeated only when the rows held changed in
    // number (an older page, a restore, a new notice), and each row's envelope is read once.
    const scanned = `${userId}|${key}|${convo.messages.length}`;
    if (scanned === lastOfferScan) return;
    lastOfferScan = scanned;
    for (const notice of convo.messages) {
      if (!isMemberAddedRowMemo(notice)) continue;
      const at = messageTime(notice);
      if (sendableBefore(convo.messages, at)) continue;
      const before = rowsBefore(convo.messages, at);
      const cacheKey = `${userId}|${notice.id}`;
      const known = offerBasis.get(cacheKey);
      if (known && (known.value || known.before === before)) continue;
      const flight = `${cacheKey}@${before}`;
      if (offerInFlight.has(flight)) continue;
      offerInFlight.add(flight);
      log(
        `[HISTORY_GRANT] ${key.slice(0, 8)}... reading the store for a message before the addition`
      );
      void storeHoldsSendableBefore(
        (cursor) => storage.getMessagesPage(convo.id, deviceKeyB64, OLDER_MESSAGES_PAGE, cursor),
        oldestPageKey(convo.messages),
        at,
        OLDER_MESSAGES_PAGE
      )
        .then((value) => {
          offerBasis.set(cacheKey, { before, value });
          log(
            `[HISTORY_GRANT] ${key.slice(0, 8)}... ${value ? 'a message precedes the addition - offered' : 'nothing precedes the addition - not offered'}`
          );
        })
        .catch((e: unknown) => {
          console.error(
            `[HISTORY_GRANT] store read for the offer failed: ${String(e).slice(0, 120)}`
          );
        })
        .finally(() => offerInFlight.delete(flight));
    }
  }

  /**
   * The floor the grant gate last read, so its decision is said once per change - the predicate
   * runs at every render of every `memberAdded` notice.
   */
  let historyGrantFloorSeen: string | null | undefined = undefined;

  /** Logs, at debug and once per value, whether the served floor lets a grant be offered. */
  function noteHistoryGrantFloor(minClientVersion: string | null) {
    if (minClientVersion === historyGrantFloorSeen) return;
    historyGrantFloorSeen = minClientVersion;
    console.debug(
      `[HISTORY_GRANT] client floor ${minClientVersion ?? 'unknown'} - "Envoyer l'historique" ${floorDrawsGrantNotice(minClientVersion) ? 'offered' : `not offered (below ${HISTORY_GRANT_NOTICE_FIRST_VERSION}, the first build that draws the notice)`}`
    );
  }

  /**
   * Grants `newcomer` the history THIS device holds in the selected group from `since` (owner,
   * 2026-11-25, `historyGrant.ts`): the visible notice every member reads, this device's own row
   * included. Throws when it could not be sent, so the dialog says so.
   */
  async function handleSendHistory(newcomer: string, since: number, ctx: ConversationContext) {
    const key = selectedContact;
    const convo = key ? conversations.get(key) : undefined;
    // The standing is read again here: a retry of a dialog must never send a person's grant twice,
    // and the roster may have lost them since the dialog opened.
    const standing = historyGrantStanding(newcomer);
    if (
      !key ||
      !convo ||
      standing !== 'available' ||
      !canOfferHistoryTo({
        conversation: convo,
        target: newcomer,
        self: ctx.userId,
        members: groupMembers,
        minClientVersion: getAppVersionCheck()?.minClientVersion ?? null,
      })
    ) {
      ctx.log(
        `[HISTORY_GRANT] no grant to ${newcomer.slice(0, 8)} from here - not offered (${standing})`
      );
      throw new Error(`no grant to ${newcomer.slice(0, 8)} from here (${standing})`);
    }
    await grantHistoryToNewcomer({
      mlsService: ctx.ensureMls(),
      groupId: convo.id,
      userId: ctx.userId,
      newcomer,
      since,
      own: { contactName: key, actor: ctx.userId, addMessageToChat: ctx.addMessageToChat },
    });
  }

  /** Renames the currently selected group on the server, broadcasts the change via MLS, and writes this device's own notice under the frame's id. No-op for DMs and channels. */
  async function handleRenameGroup(name: string, ctx: ConversationContext) {
    const key = selectedContact;
    if (!key) return;
    const convo = conversations.get(key);
    if (!convo) return;
    if ((convo.conversationType ?? 'group') !== 'group') return; // only named groups can be renamed
    try {
      // What the row held when the rename was made over it - what the rename's unfinished business
      // is compared with later (`groupName.ts`, `RenameBase`).
      const over = {
        name: convo.name,
        ...(convo.nameAt !== undefined ? { at: convo.nameAt } : {}),
      };
      const result = await renameGroupAndBroadcast({
        mlsService: ctx.ensureMls(),
        groupId: convo.id,
        newName: name,
        userId: ctx.userId,
        deviceKeyB64: ctx.deviceKeyB64,
        ownNotice: { contactName: key, addMessageToChat: ctx.addMessageToChat },
      });
      // RE-READ AFTER THE AWAIT. The send wrote our own notice into this conversation meanwhile
      // (`sendVisibleNotice`), and a peer's rename may have landed too: writing back the snapshot
      // taken before the await erased the first, and writing the name blindly overwrote the second.
      const current = conversations.get(key);
      if (current) {
        const outcome =
          'unanswered' in result
            ? pendingRenameOutcome(current, { name, ...result.unanswered, over })
            : ownRenameOutcome(current, name, result.delivered.nameAt, ctx.userId);
        if ('row' in outcome) {
          conversations.set(key, outcome.row);
          await saveConversation(key, ctx);
        } else {
          ctx.log(
            `[GROUP_NAME] own rename of ${key.slice(0, 8)}… not written over the row: ${GROUP_NAME_SKIP_TEXT[outcome.skipped]}`
          );
        }
      }
      if ('unanswered' in result) {
        // NO ANSWER IS NOT A FAILURE: the members may already hold the name. The person who typed
        // it is told it is on its way, and the next connection re-sends the same frame.
        showToast(group_rename_pending(), 'info');
        ctx.log(
          `[GROUP_NAME] rename of ${key.slice(0, 8)}… pending - re-sent at the next connection`
        );
        return;
      }
      ctx.log(`Group ${key} renamed`);
    } catch (e) {
      // The server refused the frame, or no member will take it, so nothing was renamed anywhere
      // (`renameGroupAndBroadcast`): the person who typed the name is told, the panel having closed
      // already - and told to check the clock when that is what refused it (classified at the throw).
      ctx.log(`[GROUP_NAME] rename of ${key.slice(0, 8)}… failed: ${String(e).slice(0, 120)}`);
      showToast(
        e instanceof GroupRenameRefusedError && e.refusal === 'server-time-out-of-bound'
          ? group_rename_failed_clock()
          : group_rename_failed(),
        'error'
      );
    }
  }

  /**
   * Sets the currently selected group's picture: an ENCRYPTED attachment this device uploaded. The
   * server learns the id, the members learn the id and the key from an MLS frame, this device's own
   * notice is written under the frame's id, and the row is dated by the frame's acceptance. No-op for
   * DMs and channels.
   */
  async function handleSetGroupImage(picture: SealedGroupPicture, ctx: ConversationContext) {
    const key = selectedContact;
    if (!key) return;
    const convo = conversations.get(key);
    if (!convo) return;
    if ((convo.conversationType ?? 'group') !== 'group') return; // only named groups carry an avatar
    try {
      const dated = await setGroupImageAndBroadcast({
        mlsService: ctx.ensureMls(),
        groupId: convo.id,
        picture,
        userId: ctx.userId,
        deviceKeyB64: ctx.deviceKeyB64,
        ownNotice: { contactName: key, addMessageToChat: ctx.addMessageToChat },
      });
      // Re-read and patch, for the reason `handleRenameGroup` gives. The key material goes with the
      // id and the date in ONE patch, so a reload never holds an id it cannot open.
      patchConversation(key, {
        imageMediaId: picture.mediaId,
        imageRef: picture.ref,
        ...(dated ? { imageAt: dated.at } : {}),
      });
      rememberGroupImageRef(key, picture.mediaId, picture.ref);
      await saveConversation(key, ctx);
      ctx.log(`Photo de groupe mise a jour (media=${picture.mediaId}, chiffree)`);
    } catch (e) {
      ctx.log(
        `[GROUP_IMAGE] photo change of ${key.slice(0, 8)}… failed: ${String(e).slice(0, 120)}`
      );
      showToast(group_image_failed(), 'error');
    }
  }

  /** Broadcasts a "groupDeleted" message, deletes the group on the server, wipes local MLS state, removes the conversation from IndexedDB, and resets the UI. */
  async function handleDeleteGroup(ctx: ConversationContext) {
    if (!selectedContact) return;
    const convo = conversations.get(selectedContact);
    if (!convo) return;
    await exitGroupAndCleanup(
      selectedContact,
      convo,
      (mls) =>
        deleteGroupAndBroadcast({
          mlsService: mls,
          groupId: convo.id,
          userId: ctx.userId,
          deviceKeyB64: ctx.deviceKeyB64,
          log: ctx.log,
        }),
      'DELETE',
      'delete',
      ctx
    );
  }

  /**
   * Deletes "Mes notes" on every device of the account (owner, 2026-11-22: a self row has no
   * settings, so this is its one delete): the same exit as a group's - retired first, owed durably,
   * the server's answer classified - with the kind the server requires stated (`?kind=self`), in the
   * call and in the owed row (`delete-self`) its replay reads. ASKED FIRST: nothing on the server can
   * bring the notes back (charter principle 2), so the dialog is the only chance to notice.
   */
  async function handleDeleteSelfConversation(ctx: ConversationContext) {
    if (!selectedContact) return;
    const key = selectedContact;
    const convo = conversations.get(key);
    if (!convo || convo.conversationType !== 'self') {
      ctx.log(`[DELETE_SELF] ${key.slice(0, 8)}... is not "Mes notes" - nothing deleted`);
      return;
    }
    const confirmed = await showConfirm(conversation_self_delete_confirm(), {
      danger: true,
      confirmLabel: common_delete_button(),
    });
    if (!confirmed) {
      ctx.log(`[DELETE_SELF] ${convo.id.slice(0, 8)}... declined at its confirmation`);
      return;
    }
    await exitGroupAndCleanup(
      key,
      convo,
      (mls) =>
        deleteGroupAndBroadcast({
          mlsService: mls,
          groupId: convo.id,
          userId: ctx.userId,
          deviceKeyB64: ctx.deviceKeyB64,
          log: ctx.log,
          kind: 'self',
        }),
      'DELETE_SELF',
      'delete-self',
      ctx
    );
  }

  /**
   * Deletes the conversation locally only (IndexedDB + reactive map), with no server call and
   * no MLS broadcast.
   *
   * Used when the conversation is flagged `deletedRemotely=true`: the group has already been
   * deleted server-side by another participant; we just remove the local entry at the user's
   * request.
   */
  async function handleDeleteGroupLocally(ctx: ConversationContext) {
    if (!selectedContact) return;
    const contactKey = selectedContact;
    // Through `purgeConversation` rather than a bare `conversations.delete`, so this exit forgets
    // the group-keyed leftovers exactly like retiring does - it did not, and left orphaned
    // awaiting-history markers behind for every conversation cleared this way.
    await purgeConversation({
      conversations,
      key: contactKey,
      deleteStored: ctx.storage ? (key) => ctx.storage!.deleteConversation(key) : undefined,
    });
    selectedContact = null;
    ctx.log(`[DELETE_LOCAL] Local conversation deleted: ${contactKey.slice(0, 8)}…`);
  }

  /**
   * "Recommencer avec les mêmes personnes" (D5 of docs/wiki/protocols/mls-availability-no-holder.md):
   * a conversation this device can no longer open is not repaired - RFC 9420 offers no entry and the
   * server never resurrects a group - so a NEW group is created under the same name and the same
   * people are invited to it. The old conversation is left as it is: if a device that held it ever
   * comes back, it opens again.
   *
   * GROUPS ONLY. A direct conversation is keyed by its peer (`startNewConversation` finds the existing
   * one first), so a second one would be a duplicate on the peer's side; the banner does not offer it.
   */
  async function handleStartAgainWithSamePeople(ctx: ConversationContext) {
    // ONE AT A TIME (review of #2832): a second tap while the first is creating would mint a second
    // group with the same people.
    if (startingAgainInFlight) {
      ctx.log('[NO_HOLDER] start again: already under way - this tap is ignored');
      return;
    }
    const key = selectedContact;
    if (!key) return;
    const convo = conversations.get(key);
    if (!convo || (convo.conversationType ?? 'group') !== 'group') return;
    startingAgainInFlight = true;
    try {
      let people: string[];
      try {
        people = (await fetchGroupRoster(ctx.ensureMls(), convo.id, { fresh: true })).filter(
          (id) => id !== ctx.userId
        );
      } catch (e) {
        ctx.log(
          `[NO_HOLDER] start again: the roster of ${convo.id.slice(0, 8)}... could not be read: ${String(e)}`
        );
        showToast(chat_unopenable_start_again_failed(), 'error');
        return;
      }
      ctx.log(
        `[NO_HOLDER] start again: a new group for the ${people.length} other member(s) of ${convo.id.slice(0, 8)}...`
      );
      const outcome = await createNewGroup(convo.name, ctx);
      if (!outcome.ok || !outcome.key) {
        ctx.log(
          `[NO_HOLDER] start again: the new group was not created (${outcome.ok ? 'no key' : outcome.reason})`
        );
        showToast(chat_unopenable_start_again_failed(), 'error');
        return;
      }
      if (people.length > 0) await inviteMembersToGroupAt(outcome.key, people, ctx);
    } catch (e) {
      ctx.log(`[NO_HOLDER] start again failed: ${String(e)}`);
      showToast(chat_unopenable_start_again_failed(), 'error');
    } finally {
      startingAgainInFlight = false;
    }
  }

  /**
   * Takes the selected conversation off this account's list (D5) - nothing deleted, here or on the
   * server, and it is listed again the moment it opens (`isHiddenFromList`).
   */
  function handleHideUnopenable(ctx: ConversationContext) {
    const key = selectedContact;
    if (!key) return;
    const convo = conversations.get(key);
    if (!convo) return;
    hideUnopenable(ctx.userId, convo.id);
    selectedContact = null;
  }

  /** Sends a "memberLeft" broadcast, de-registers from the server, forgets local MLS state, deletes the DB entry, and clears the selection. */
  async function handleLeaveGroup(ctx: ConversationContext) {
    if (!selectedContact) return;
    const convo = conversations.get(selectedContact);
    if (!convo) return;
    await exitGroupAndCleanup(
      selectedContact,
      convo,
      (mls, noticeId) =>
        leaveGroupAndBroadcast({
          mlsService: mls,
          groupId: convo.id,
          userId: ctx.userId,
          deviceKeyB64: ctx.deviceKeyB64,
          // Always minted for a leave; the fallback only satisfies the type.
          noticeId: noticeId ?? crypto.randomUUID(),
          log: ctx.log,
        }),
      'LEAVE',
      'leave',
      ctx
    );
  }

  /**
   * Removes a member from the currently selected group via an MLS commit, broadcasts the removal,
   * and refreshes the member list.
   *
   * IT ASKS FIRST, AND THE CONFIRMATION IS HERE RATHER THAN IN THE PANEL. Reported by the user
   * 2026-09-17 (*"le bouton pour retirer les gens des groupes est trop sensible"*): the control is a
   * 16 px `UserMinus` icon in a member row, and one press committed the removal. Its two siblings -
   * the community kick and the channel-access removal - both already open a `danger` dialog, so this
   * was the odd one out rather than a decision.
   *
   * THE GESTURE IS NOT UNDOABLE, WHICH IS WHAT EARNS THE DIALOG. This is an MLS commit: the epoch
   * advances, the removed device cannot decrypt anything after it, and bringing the person back
   * needs a fresh Welcome rather than a click that puts the row back. A confirmation on a reversible
   * action is friction; on this one it is the only chance to notice.
   *
   * It guards the CHOKE POINT and not the button. `ChatGroupPanel` takes `onRemoveMember` as a
   * prop, so a second caller would be one more unguarded path - asking here means every caller
   * inherits it, which is the same reason the deletion paths do it at their own call site.
   */
  async function handleRemoveMember(memberId: string, ctx: ConversationContext) {
    const key = selectedContact;
    if (!key) return;
    const convo = conversations.get(key);
    if (!convo) return;
    // The question NAMES the member, as their row draws them (the group's nickname): `memberId` is
    // the identity the tapped row carried, and the person confirms whom, not "this member".
    const confirmed = await confirmMemberRemoval(
      memberId,
      chat_group_remove_member_confirm,
      convo.id
    );
    if (!confirmed) {
      ctx.log(`[REMOVE_MEMBER] ${memberId.slice(0, 8)} removal declined at its confirmation`);
      return;
    }
    // THE ROSTER IS REREAD WHENEVER THE SERVER RECORDED THE REMOVAL - on success, and when only its
    // commit is owed (`MemberRemovalNotCommittedError`): the person is out either way. Outside the
    // `try`, so a failed reread is never reported as a failed removal.
    let recorded: boolean;
    if (mlsGestureHost().handsOver()) {
      recorded = await removeThroughLeader(convo.id, memberId, ctx);
    } else {
      recorded = await removeHere(convo.id, key, memberId, ctx);
    }
    if (!recorded) return;
    membershipCache.delete(convo.id);
    groupMembers = groupMembers.filter((m) => m !== memberId);
    await loadGroupMembers(convo.id, ctx, { fresh: true }).catch((e: unknown) =>
      ctx.log(`[REMOVE_MEMBER] member list not reread after the removal: ${String(e)}`)
    );
  }

  /** {@link handleRemoveMember} in the LEADER tab: whether the server recorded the removal. */
  async function removeHere(
    groupId: string,
    key: string,
    memberId: string,
    ctx: ConversationContext
  ): Promise<boolean> {
    try {
      // `already-out` is a complete removal too (another commit took their leaves): no error.
      const outcome = await removeMemberAndBroadcast({
        mlsService: ctx.ensureMls(),
        groupId,
        memberId,
        userId: ctx.userId,
        deviceKeyB64: ctx.deviceKeyB64,
        ownNotice: { contactName: key, addMessageToChat: ctx.addMessageToChat },
      });
      ctx.log(`[REMOVE_MEMBER] ${memberId.slice(0, 8)} removed from the group (${outcome})`);
      return true;
    } catch (e) {
      // NEVER A LOG LINE ALONE: every ending reaches the person who asked, classified by TYPE.
      ctx.log(`[REMOVE_MEMBER] ${memberId.slice(0, 8)} not fully removed: ${String(e)}`);
      // A tab demoted between the role read and the commit is refused by the service: said as such.
      if (!reportFollowerTabRefusal(e)) reportMemberRemovalFailure(e);
      // Recorded or not is the error's TYPE.
      return e instanceof MemberRemovalNotCommittedError;
    }
  }

  /**
   * {@link handleRemoveMember} in a FOLLOWER tab: handed to the leader (`tabCommitDelegation.ts`),
   * whose answer is told exactly as this tab's own removal would be. Whether the server recorded it.
   */
  async function removeThroughLeader(
    groupId: string,
    memberId: string,
    ctx: ConversationContext
  ): Promise<boolean> {
    const answer = await mlsGestureHost().handOver({ kind: 'remove', groupId, memberId });
    if (answer.status === 'refused') {
      ctx.log(`[REMOVE_MEMBER] ${memberId.slice(0, 8)} not removed: ${answer.reason}`);
      reportDelegationRefusal(answer.reason);
      return false;
    }
    ctx.log(`[REMOVE_MEMBER] ${memberId.slice(0, 8)} removal by the leader tab: ${answer.value}`);
    if (answer.value === 'committed' || answer.value === 'already-out') return true;
    const ending = answer.value === 'recorded-not-committed' ? 'recorded' : 'not-removed';
    reportMemberRemovalEnding(ending);
    return ending === 'recorded';
  }

  // ── Exposed API ───────────────────────────────────────────────────────────

  /**
   * "Tout marquer comme lu" on the Discussions list: every DM, group and self thread with a badge is
   * covered LOCALLY (count-only seed) and saved. It sends NO read receipt - the reader cleared a
   * badge, nobody learns they looked (principle 1; `read-receipt-privacy.md`). A failed save is said.
   */
  async function markAllDiscussionsRead(ctx: ConversationContext): Promise<void> {
    Log.d('READ', 'mark all discussions read: requested');
    const me = ctx.userId.toLowerCase();
    const changed = markAllDiscussionsReadLocally(conversations, me, serverTimeSeen(me));
    // The other tabs of this browser drop the badge too: the selection form of the tab channel (no
    // mark), which zeroes it only when nothing newer arrived there. No receipt, no network.
    for (const key of changed) {
      const row = conversations.get(key);
      publishConversationRead(
        key,
        row?.lastMessageAt ?? 0,
        undefined,
        row?.localReadSeed ?? undefined
      );
    }
    await saveClearedRows(
      changed,
      (key) => saveConversation(key, ctx),
      () => showToast(chat_mark_all_read_failed(), 'error')
    );
    await tellOtherDevicesOfCleared(changed, ctx);
  }

  /**
   * Tells the account's other devices which rows "Tout marquer comme lu" cleared, as ONE
   * `discussions_cleared` frame on the self thread (owner, 2026-12-13). The self thread is created
   * silently when this account has none yet - the frame needs a group only its own devices belong to.
   * Best effort and logged: the local clear already stands, and a failure here is a badge that stays
   * on another device, never a lost message.
   */
  async function tellOtherDevicesOfCleared(
    keys: readonly string[],
    ctx: ConversationContext
  ): Promise<void> {
    const marks = clearedMarksOf(keys.flatMap((k) => conversations.get(k) ?? []));
    if (marks.length === 0) return;
    try {
      const outcome = await openSelfConversation(ctx, { silent: true });
      if (!outcome.ok || !outcome.key) {
        Log.w(
          'READ',
          `discussions_cleared: no self thread to carry it (${outcome.ok ? 'no key' : outcome.reason})`
        );
        return;
      }
      await sendDiscussionsCleared(outcome.key, marks);
    } catch (e) {
      Log.w('READ', `discussions_cleared: not sent: ${String(e)}`);
    }
  }

  return {
    markAllDiscussionsRead,
    /** The leader half of a follower tab's gestures - registered by the session (`tabCommitDelegation`). */
    delegatedCommitExecutors,
    /** Reactive SvelteMap of all conversations keyed by conversation name. */
    conversations,
    /** True once the initial IndexedDB restore finished; the map is then authoritative. */
    get landingHoldTargets() {
      return landingHoldTargets;
    },
    noteLandingHolds(targets: ReadonlyArray<string | null>) {
      landingHoldTargets = targets;
      if (landingPreviewKey !== null && targets.includes(landingPreviewKey)) {
        heldLandingRow = landingPreviewKey;
      }
    },
    get localListAnswered() {
      return localListAnswered;
    },
    get conversationsRestored() {
      return conversationsRestored;
    },
    /**
     * True once this session's restore ran to its end and published every row's real unread count
     * (stored page and replay). Before it a 0 means "not counted yet"; the tab's seen baseline waits
     * on it (`navigation/placeBadge`).
     */
    get unreadCountsPublished() {
      return unreadCountsPublished;
    },
    /**
     * True once every pass that can add a conversation has finished - the restore AND the FCM
     * cache injections that follow it. What a deep-link landing must consult before deciding a
     * target is not on this device; see {@link pendingConversationSources}.
     */
    get conversationSourcesSettled() {
      return conversationsRestored && pendingConversationSources === 0;
    },
    /** Opens a span during which a conversation may still appear. Always paired in a `finally`. */
    beginConversationSource() {
      pendingConversationSources += 1;
    },
    /** Closes one such span. Floored at zero so an unbalanced call cannot wedge the landing shut. */
    endConversationSource() {
      pendingConversationSources = Math.max(0, pendingConversationSources - 1);
    },
    /** The conversation drawn from the local store before the session is up, or null (F1). */
    get landingPreviewKey() {
      return landingPreviewKey;
    },
    previewLandingTarget,
    previewSelect,
    adoptRailPreview,
    endLandingPreview,
    discardLandingPreview,

    // UI state
    /** Currently selected conversation name (null when no conversation is open). */
    get selectedContact() {
      return selectedContact;
    },
    set selectedContact(v: string | null) {
      selectedContact = v;
    },
    /** Returns 'chat' when a conversation is selected, 'list' otherwise (mobile layout helper). */
    get mobileView() {
      return selectedContact ? 'chat' : 'list';
    },
    /** Whether the conversation list drawer is open (mobile). */
    get isConversationDrawerOpen() {
      return isConversationDrawerOpen;
    },
    set isConversationDrawerOpen(v: boolean) {
      isConversationDrawerOpen = v;
    },
    /** Whether the channel members side drawer is open. */
    get sidePanel() {
      return sidePanel;
    },
    /** Whether the channel settings modal is open. */
    /** Deduplicated list of userIds currently in the selected group. */
    /** The members of `groupMembers` holding no active device in the group (shown muted). */
    get groupMembersWithoutDevice() {
      return groupMembersWithoutDevice;
    },
    /** The members of `groupMembers` whose device has not opened its Welcome yet. */
    get groupMembersJoining() {
      return groupMembersJoining;
    },
    get groupMembers() {
      return groupMembers;
    },
    set groupMembers(v: string[]) {
      groupMembers = v;
    },
    /** User IDs with an invite in flight for the currently selected group (optimistic UI). */
    get pendingGroupInvites(): string[] {
      if (!pendingInvites || !selectedContact) return [];
      const convo = conversations.get(selectedContact);
      return convo && convo.id === pendingInvites.groupId ? pendingInvites.ids : [];
    },
    /** True while history is being fetched and decrypted for the selected conversation. */
    get isLoadingHistory() {
      if (selectedContact === null) return false;
      return (
        (isLoadingHistory && skeletonSalon === selectedContact) ||
        heldDiscussions.includes(selectedContact)
      );
    },
    /** Last send or membership error message to display to the user. */
    get sendError() {
      return sendError;
    },
    set sendError(v: string) {
      sendError = v;
    },
    /** Controlled value of the "new channel" input field. */
    get newChannelInput() {
      return newChannelInput;
    },
    set newChannelInput(v: string) {
      newChannelInput = v;
    },
    /** Reference to the chat scroll container used for auto-scroll. */
    get chatContainer() {
      return chatContainer;
    },
    set chatContainer(v: HTMLElement | undefined) {
      chatContainer = v;
    },
    /** Derived conversation object for the currently selected contact (null if none). */
    get currentConvo() {
      return currentConvo;
    },

    // actions
    /** Persists the given conversation's metadata to IndexedDB. */
    saveConversation,
    /** Fetches and decrypts network history for a conversation, then reloads from DB. */
    loadHistoryForConversation,
    /** A tile tap's open: the stored page only before MLS is ready, the full load after. */
    openConversationThread,
    /** Full-text search over a channel's entire server history (decrypts + merges hits into view). */
    searchChannelHistory,
    /** Clears the in-memory channel history TTL cache (one channel or all). */
    invalidateChannelHistoryCache,
    noteLiveStreamTransition,
    /** Reads saved conversations from IndexedDB and populates the reactive map. */
    loadAndRestoreConversations,
    startLocalConversations,
    currentRestoreGenerationId,
    invalidateRestores,
    setReadMarkGate,
    acknowledgeRead,
    forgetUnconfirmedSalonDraws,
    /** Prepends an older page of messages from IndexedDB to the conversation. */
    loadOlderMessages,
    isMessageStored,
    /** Asks a peer for the page below what this device holds, once the local store is exhausted. */
    requestOlderFromPeers,
    /** Selects a conversation without a ctx (clears unread badge). */
    selectConversation,
    /** Selects a conversation with a ctx (also verifies membership). */
    selectConversationWithCtx,
    /** Deselects the active conversation and closes the drawer. */
    goBackToMenu,
    onThreadLeft,
    openConversationDrawer,
    closeConversationDrawer,
    openSidePanel,
    closeSidePanel,
    toggleSidePanel,
    /**
     * Reads and stores the user-level ADMITTED roster of an MLS group (`user-members`, seats awaiting
     * admission left out). `fresh` skips an identical read already in flight.
     */
    loadGroupMembers,
    /** Checks and caches whether the current user is still in the given conversation. */
    verifyCurrentUserMembership,
    /** Creates a new named MLS group and selects it. */
    createNewGroup,
    openSelfConversation,
    /** Invites one or more users to the currently selected group. */
    inviteMembersToCurrentGroup,
    createGroupWithMembers,
    approveJoinRequest,
    declineJoinRequest,
    /** Opens or creates a direct 1-to-1 conversation with the given user. */
    startNewConversation,
    /** Renames the currently selected group and broadcasts the change. */
    handleRenameGroup,
    canSendHistoryTo,
    startHistoryOfferReads,
    historyGrantStanding,
    handleSendHistory,
    /** Sets the currently selected group's avatar and broadcasts the change. */
    handleSetGroupImage,
    /** Deletes the currently selected group and clears the UI. */
    handleDeleteGroup,
    /** Deletes "Mes notes" on every device of the account, after a confirmation. */
    handleDeleteSelfConversation,
    /** Removes only the local conversation entry (no server call). Used when the group was deleted remotely. */
    handleDeleteGroupLocally,
    handleStartAgainWithSamePeople,
    handleHideUnopenable,
    /** Leaves the currently selected group and clears the UI. */
    handleLeaveGroup,
    /** Removes a member from the currently selected group. */
    handleRemoveMember,
  };
}
