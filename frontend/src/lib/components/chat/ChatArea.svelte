<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import type { SealedGroupPicture } from '$lib/utils/chat/groupActions';
  import { leavesPath } from '$lib/navigation/leavesPath';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import type { ConversationReactions } from '$lib/utils/chat/reactionsByConversation';
  import type { ChannelWritePolicy } from '$lib/services/ChannelService';
  import { writePolicyLine } from '$lib/utils/chat/channelWritePolicy';
  import { usesGlassChrome } from '$lib/mobile/glassChrome';
  import { excludeRightEdgeOver } from '$lib/mobile/edgeGestureExclusion';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { foldForSearch } from '$lib/utils/textFold';
  import { isSearchHit } from '$lib/utils/chat/threadSearch';
  import { ShieldCheck, TriangleAlert, LoaderCircle, CloudOff } from '@lucide/svelte';
  import { ArrowDown, Search, ChevronUp, ChevronDown, X, Pin, ChartColumn } from '@lucide/svelte';
  import { flushSync, onDestroy, tick, untrack } from 'svelte';
  import { createEditSession } from '$lib/utils/chat/editSession.svelte';
  import { slide } from 'svelte/transition';
  import ChatHeader from './ChatHeader.svelte';
  import OngoingCallBar from './OngoingCallBar.svelte';
  import SelfConversationLossNotice from './SelfConversationLossNotice.svelte';
  import ChatMessageGroups from './ChatMessageGroups.svelte';
  import ChatTypingBubble from './ChatTypingBubble.svelte';
  import JoinRequestRow from './JoinRequestRow.svelte';
  import ChatComposer from './ChatComposer.svelte';
  import PollComposerModal from '../channels/PollComposerModal.svelte';
  import type { ChannelPollDraft } from '$lib/utils/chat/channelCrypto';
  import EmptyState from '../shared/EmptyState.svelte';
  import { groupMessages, isMessageGroupRow } from '$lib/utils/messageGrouping';
  import {
    boxElementId,
    sliceAlignedToBatchRuns,
    stackLeadOfMembers,
  } from '$lib/utils/chat/mediaBatchGrouping';
  import { computeMessageListSwitchTime } from '$lib/utils/chat/messageUtils';
  import {
    entryWindowStart,
    resolveRenderWindow,
    fillStart,
    ENTRY_OVERFLOW_PX,
    OLDER_TRIGGER_PX,
    stepWindowOlder,
    widenedEntryStart,
    widenStepStart,
    returnedWindowStart,
    measureKeptContentPx,
  } from '$lib/utils/chat/renderWindow';
  import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
  import {
    chatViewCountLine,
    chatViewEntryLine,
    isPinnedToBottom,
    ownMessageAppended,
    respondToNewMessage,
    scrollMeasurementResponse,
    threadReach,
    keyboardChangeResponse,
    paneGeometryLine,
    type NewMessageResponse,
  } from '$lib/utils/chat/threadAnchor';
  import {
    describeGlideFall,
    observeThreadGrowth,
    pinThreadToEnd,
  } from '$lib/utils/chat/threadGrowthObserver';
  import { trackTouchHold, type TouchHold } from '$lib/utils/chat/touchHold';
  import { trackReaderInput, type ReaderInput } from '$lib/utils/chat/readerInput';
  import {
    keyboardTransitionCount,
    keyboardTransitionMoving,
    onKeyboardTransitionEdge,
  } from '$lib/stores/keyboardTransition';
  import { floatingDateIndex } from '$lib/utils/chat/stickyDate';
  import {
    countUnreadBelow,
    countingReadPoint,
    pillCountingPoint,
    type PillBaseline,
    dmReadAnchorId,
    seenByAnchors,
  } from '$lib/utils/chat/readState';
  import {
    lastRowAbove,
    resolveAnchor,
    viewportBottom,
    type VisibleAnchor,
    BoxlessLedger,
  } from '$lib/utils/chat/visibleRow';
  import { resolveConversationListPresentation } from '$lib/utils/chat/conversations';
  import { getPreviewText, parseEnvelope } from '$lib/envelope';
  import type { ChatMessage, Conversation } from '$lib/types';
  import type { PendingMediaFile } from '$lib/media';
  import type { VideoPreparationState } from '$lib/video/videoPreparationState.svelte';
  import { getKeyboardViewport } from '$lib/stores/keyboardViewport.svelte';
  import { swipeBack } from '$lib/actions/swipeBack';
  import { swipeDownDismissKeyboard } from '$lib/actions/swipeDownDismissKeyboard';
  import {
    armHistoryOverlayGesture,
    backHistoryOverlayFromGesture,
    type HistoryGestureArm,
  } from '$lib/utils/historyOverlayStack';
  import { typingUsersFor } from '$lib/stores/typingStore.svelte';
  import { pinnedMessageIds } from '$lib/stores/pinStore.svelte';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import { m } from '$lib/paraglide/messages';
  import type { MentionRosterMember } from '$lib/utils/users/mentionRoster';
  import { scrollMessageIntoList } from '$lib/utils/chat/scrollToMessage';
  import { takeMessageJump } from '$lib/utils/chat/pendingMessageJump';
  import { openSalonPolls, salonPolls } from '$lib/utils/chat/activePolls';
  import { getPollMeta } from '$lib/stores/pollStore.svelte';
  import { pollDeadlineClock } from '$lib/posts/pollDeadline.svelte';
  import { Log } from '$lib/utils/Log';
  import { showToast } from '$lib/stores/toast.svelte';
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import {
    dropAnchorsExcept,
    firstRowEndingBelow,
    peekConversationAnchor,
    rememberConversationAnchor,
    resolveEntryAnchor,
    takeConversationAnchor,
    type ConversationAnchor,
    type EntryAnchorDecision,
  } from '$lib/utils/chat/scrollAnchors';
  import { isNeverAdmitted } from '$lib/utils/chat/admissionState';
  import { isUnopenableHere } from '$lib/utils/chat/noHolder.svelte';
  import { isAskedAsANewPerson } from '$lib/utils/chat/newPersonAsk.svelte';
  import { isKindRewriteRefused } from '$lib/utils/chat/kindRewriteRefused.svelte';
  import { mayPinMessage, type PinStanding } from '$lib/utils/chat/pinPermission';
  import type { MediaLoudness } from '$lib/video/loudnessMeter';
  import {
    isNarrowChatLayout,
    isOverlayLayout,
    NARROW_CHAT_QUERY,
    OVERLAY_LAYOUT_QUERY,
    onViewportChange,
  } from '$lib/utils/viewport';

  interface Props {
    /** The active conversation to display, or null when nothing is selected. */
    conversation: Conversation | null;
    /**
     * The conversation is a notification landing's LOCAL PREVIEW, drawn before the session is up
     * (F1). Header and thread are shown but inert - every control there acts on the server - and
     * the composer stays live: its sends are held by the page until the session is up.
     */
    localPreview?: boolean;
    /**
     * The composer is present but inert (no focus, no typing, no send): `localReady` with MLS not ready,
     * for every thread but the notification landing's, whose held-send composer stays live. No new
     * marker - the band is simply dimmed until `mlsReady`.
     */
    composerLocked?: boolean;
    /**
     * Shown while sends typed during a local preview wait for the session (F1), so the member sees
     * them pending rather than lost and does not type them again. Empty when nothing waits.
     */
    heldNotice?: string;
    /** Attach, camera, poll and voice-note controls are disabled: the session is not up yet. */
    attachmentsLocked?: boolean;
    /** Current value of the composer text area (controlled). */
    messageText: string;
    /** Whether the active conversation is a community channel. */
    isChannel?: boolean;
    /** Callback fired on each keystroke in the composer. */
    onMessageChange: (value: string) => void;
    /** A writer bound to the draft of the conversation open now (an edit gives its draft back there). */
    bindDraftWriter: () => (text: string) => void;
    /**
     * The key the open conversation's draft is stored under (not always its id: a DM's is its map
     * key). An edit registers under it, so a text restored for that draft finds the edit.
     */
    draftKey?: string | null;
    /** Callback to submit the composed message. */
    onSend: () => void;
    /** Optional callback emitting throttled typing start/stop signals. */
    onTyping?: (isTyping: boolean) => void;
    /** Optional callback to send a picked GIF by direct URL. */
    onSendGif?: (url: string) => void;
    /** Optional callback to create a poll (channels only). Enables the "Sondage" button. */
    onCreatePoll?: (draft: ChannelPollDraft) => void | Promise<void>;
    /**
     * Opens the shared media / links / files panel. Omit to hide the button.
     *
     * THE PANEL ITSELF IS NOT MOUNTED HERE ANY MORE. It used to be, behind a `showMediaPanel`
     * local, which is why it could only ever draw itself OVER the thread: a child cannot become
     * its parent's sibling. It is one of three panels the page now mounts beside this one, and
     * this component's job stops at saying the button was pressed.
     */
    onOpenMedia?: () => void;
    /**
     * Full-conversation search over the entire local history. Returns matching message IDs
     * (oldest-first), or `null` to signal the caller to fall back to in-memory search
     * (e.g. community channels, whose messages are not persisted locally).
     */
    onSearchAll?: (conversationId: string, query: string) => Promise<string[] | null>;
    /**
     * One O(1) store read: is this message still in the conversation's local store? `null` when the
     * store cannot say (a channel keeps nothing locally). Asked BEFORE any paging by a jump from
     * outside the thread, so a deleted message is told at once instead of after the whole history.
     */
    onMessageStored?: (conversationId: string, messageId: string) => Promise<boolean | null>;
    /** Callback to toggle a message's pinned state. */
    onTogglePin?: (messageId: string) => void;
    /**
     * A conversation reel's viewer met its `410` at `atMs`: record it on the message's local row,
     * so its tile reads the tombstone across reloads (RC-6). Omit: the tile still draws it for
     * this mount.
     */
    /** `conversationId`: the thread the reel viewer was OPENED from, kept by the tile at the tap - never read from the selection or from this component's live props when the 410 arrives. */
    onReelPurged?: (messageId: string, atMs: number, conversationId: string) => void;
    /** Callback to invite one or more members by user ID. */
    onInviteMembers: (ids: string[]) => void;
    /** Callback to navigate back to the conversation list on mobile. */
    onBack?: () => void;
    /** Callback to open the full conversations drawer. */
    onOpenConversations?: () => void;
    /** Callback to open the channel settings modal. */
    onOpenSettings?: () => void;
    /** When true, the area is hidden on mobile (shown only on desktop). */
    isHidden?: boolean;
    // Group management
    /** List of member user IDs in the current group conversation. */
    groupMembers?: string[];
    /** User IDs with an invite currently in flight (optimistic pending rows). */
    pendingInvites?: string[];
    /** Error message to display when the last send operation failed. */
    sendError?: string;
    /** Callback to rename the group conversation. */
    onGroupRename?: (name: string) => void;
    /** Callback to set the group avatar (uploaded media-service id). */
    onGroupSetImage?: (picture: SealedGroupPicture) => void;
    /** Callback to delete the group conversation. */
    onGroupDelete?: () => void;
    /** Deletes "Mes notes" after a confirmation (its header's one action besides search and media). */
    onDeleteSelfConversation?: () => void;
    /** Callback to remove the conversation locally when it was deleted by another participant. */
    onGroupDeleteLocally?: () => void;
    /** A conversation this device can no longer open (D5): a new group with the same people. */
    onStartAgainWithSamePeople?: () => void;
    /** A conversation this device can no longer open (D5): off this account's list, nothing deleted. */
    onHideUnopenable?: () => void;
    /** Callback fired when the current user leaves the group. */
    onGroupLeave?: () => void;
    /** Callback to remove a specific member from the group. */
    onGroupRemoveMember?: (userId: string) => void;
    // Reactions & replies
    /** The reactions of the shown conversation's messages, by message id (`ReactionsByConversation.of`). */
    messageReactions?: Pick<ConversationReactions, 'get'>;
    /** Message currently being replied to, shown as a preview in the composer. */
    replyingTo?: ChatMessage | null;
    /** Callback fired when the user chooses to reply to a message. */
    onReply?: (message: ChatMessage) => void;
    /** Callback fired when the user chooses to forward a message to another conversation. */
    onForward?: (message: ChatMessage) => void;
    /** Callback to scroll/jump to a specific message by ID. */
    onNavigateToMessage?: (messageId: string) => void;
    /** Callback fired when the user adds an emoji reaction to a message. */
    onReact?: (messageId: string, emoji: string) => void;
    /** Callback fired when the user votes on a poll message (channels only). */
    onVotePoll?: (messageId: string, optionIds: string[]) => void;
    /** Callback fired when the poll's author or a moderator closes it early (channels only). */
    onClosePoll?: (messageId: string) => void;
    /** Callback to delete a message by ID (the real one returns its promise: a stack awaits it). */
    onDelete?: (messageId: string) => void | Promise<void>;
    /** "Annuler partout" / "Supprimer partout" on the sender's own chat reel (reels-in-chat 15.7). */
    onDeleteReelEverywhere?: (messageId: string) => void;
    /** Re-sends a salon message whose send failed (WP-OFF-2); the row offers it on `error`. */
    onRetrySend?: (messageId: string) => void;
    /** Gives a failed salon message up: removes its row. */
    onDiscardSend?: (messageId: string) => void;
    /** Puts an unconfirmed salon message back in the composer. */
    onTakeBackSend?: (messageId: string) => void;
    /** Whether the viewer may delete other members' messages here (`channel.moderate`). */
    canModerate?: boolean;
    /**
     * The scope of this conversation's nickname register (`conversationNicknames.svelte.ts`): the MLS
     * group id of a DM or group, the community's scope for a salon. Names drawn in the thread pass it
     * to the resolver, so a nickname set here shows here and nowhere else.
     */
    nicknameScope?: string | null;
    /**
     * Callback to save an edited message by ID with its new text. The editing itself is done in the
     * composer (see {@link editing}); this is called once, on confirmation.
     */
    onEdit?: (messageId: string, text: string) => void;
    /** Callback to cancel the current reply. */
    onCancelReply?: () => void;
    /** Called when the user clicks the "Rejoindre la communauté" button on a channel invitation card. */
    onJoinChannel?: (channelId: string) => void;
    /**
     * Called by the "Rappeler" button of a call record that never connected (`not-connected`): the
     * call to place again, in this conversation. Absent where no call can be placed from here.
     */
    onCallBack?: () => void;
    /**
     * Whether a `memberAdded` notice offers "Envoyer l'historique des messages" for this added user
     * (`canOfferHistoryTo`, the newcomer predicate). Absent where no grant can be made from here.
     */
    offerHistoryTo?: (userId: string, noticeId: string) => boolean;
    /** Opens the history grant for the people a notice added (`HistoryGrantDialog`). */
    onSendHistory?: (userIds: string[]) => void;
    /** When set, only users whose IDs are in this list appear in @mention suggestions. */
    mentionRoster?: MentionRosterMember[];
    /**
     * Whether the viewer may POST in the open channel, per its `writePolicy` and the viewer's roles.
     *
     * Server-decided; false replaces the composer with the reason rather than disabling it in place,
     * because a greyed-out control still reads as "try again later". Defaults to true - a DM has no
     * write policy, and a channel row that has not been refreshed must not silence anybody.
     */
    canWrite?: boolean;
    /** The open salon's write policy, so the read-only line can say who may write. */
    writePolicy?: ChannelWritePolicy;
    /** Callback fired when the user selects or drops files to attach. */
    onFilesSelected?: (files: File[]) => void;
    /** Sends a finished recording straight out, without staging it. Enables the microphone. */
    onSendVoiceNote?: (file: File, loudness: MediaLoudness | null) => void;
    /** Files staged for sending but not yet uploaded. */
    pendingFiles?: PendingMediaFile[];
    /** Callback to remove a staged file by its index. */
    onRemovePendingFile?: (index: number) => void;
    photoHd?: boolean;
    onTogglePhotoHd?: (hd: boolean) => void;
    /** A picked video being re-encoded before it is staged - handed to the composer. */
    videoPreparation?: VideoPreparationState;
    /** Callback to start an audio-only call. */
    onStartAudioCall?: () => void;
    /** Callback to start a video call. */
    onStartVideoCall?: () => void;
    /** Optional media ID for the group avatar image. Ignored for channels (name only, no avatar). */
    imageMediaId?: string | null;
    /** Callback to toggle the channel members sidebar (drawer on mobile, collapsible panel on desktop). */
    onOpenMembers?: () => void;
    /** Whether the channel members panel is currently open (desktop toggle active state). */
    membersActive?: boolean;
    /** ID of the currently authenticated user. */
    currentUserId?: string;
    /** Whether the conversation history is being loaded (shows a skeleton). */
    isLoadingHistory?: boolean;
    /**
     * Whether a multi-frame MLS drain is running. A CONCURRENCY answer, not a user-facing one: it
     * is raised from a count of CIPHERTEXTS (`pendingCount > 1`), which cannot tell a real message
     * from the reconciliation's own probe traffic. Use it to gate interaction, never to announce.
     */
    isCatchingUpMessages?: boolean;
    /**
     * Whether there are enough REAL, DECRYPTED messages arriving to be worth telling the user about.
     *
     * Separate from `isCatchingUpMessages` because the two questions have different answers: with
     * nine groups probed on every connection, two probe frames satisfied the old flag and the
     * conversation announced "Synchronisation MLS en cours" on a server carrying no traffic but our
     * own. A count taken before decryption cannot classify what it counts.
     */
    isCatchupAnnounced?: boolean;
    /** Called when in-memory groups are exhausted; should load older messages from DB. Returns true if more may be available. */
    onLoadOlderMessages?: () => Promise<boolean>;
    /**
     * Called when the LOCAL store is exhausted too, to ask a peer for the page below it. Resolves
     * with what happened, which is what the reader is shown - see `scrollbackState`.
     */
    onRequestOlderFromPeers?: () => Promise<Exclude<ScrollbackState, 'idle' | 'asking'>>;
    /** Exposes the scrollable messages element (for programmatic scroll from messaging). */
    onMessagesScrollEl?: (el: HTMLDivElement | null) => void;
  }

  let {
    conversation,
    localPreview = false,
    composerLocked = false,
    heldNotice = '',
    attachmentsLocked = false,
    messageText,
    isChannel = false,
    onMessageChange,
    bindDraftWriter,
    draftKey = null,
    onSend,
    onTyping,
    onSendGif,
    onCreatePoll,
    onVotePoll,
    onClosePoll,
    onOpenMedia,
    onSearchAll,
    onMessageStored,
    onTogglePin,
    onReelPurged,
    onInviteMembers,
    onBack,
    onOpenConversations: _onOpenConversations,
    onOpenSettings,
    isHidden = false,
    groupMembers = [],
    pendingInvites = [],
    mentionRoster,
    canWrite = true,
    writePolicy,
    sendError = '',
    onGroupRename,
    onGroupSetImage,
    onGroupDelete,
    onDeleteSelfConversation,
    onGroupDeleteLocally,
    onStartAgainWithSamePeople,
    onHideUnopenable,
    onGroupLeave,
    onGroupRemoveMember,
    messageReactions,
    replyingTo,
    onReply,
    onForward,
    onNavigateToMessage,
    onReact,
    onDelete,
    onDeleteReelEverywhere,
    onRetrySend,
    onDiscardSend,
    onTakeBackSend,
    canModerate = false,
    nicknameScope = null,
    onEdit,
    onCancelReply,
    onJoinChannel,
    onCallBack,
    offerHistoryTo,
    onSendHistory,
    onFilesSelected,
    onSendVoiceNote,
    pendingFiles = [],
    onRemovePendingFile,
    photoHd = false,
    onTogglePhotoHd,
    videoPreparation,
    onStartAudioCall,
    onStartVideoCall,
    imageMediaId = null,
    onOpenMembers,
    membersActive = false,
    currentUserId = '',
    isLoadingHistory = false,
    isCatchingUpMessages = false,
    isCatchupAnnounced = false,
    onLoadOlderMessages,
    onRequestOlderFromPeers,
    onMessagesScrollEl,
  }: Props = $props();

  /** Whether the poll composer modal is open (channels only). */
  let showPollComposer = $state(false);

  // A device waiting to be added says so, in plain words and with no key on screen. NOT for a
  // person's invitation-link ask (`isNeverAdmitted`): a member answering it is shown a person.
  // A HEAL THE HELD KIND REFUSED (`kindRewriteRefused.svelte.ts`) is over: a calm, neutral notice
  // replaces the waiting text, and the detail stays in the logs.
  const kindRewriteRefused = $derived(!!conversation && isKindRewriteRefused(conversation.id));
  const waitingToBeAdded = $derived(
    conversation?.lifecycle === 'pending' && !isNeverAdmitted(conversation) && !kindRewriteRefused
  );
  // ...UNLESS THE SERVER'S FACTS SAY NOTHING WILL EVER ADD IT (D5,
  // docs/wiki/protocols/mls-availability-no-holder.md): no base it can use, nothing on its way, no
  // member device online. Decided ONLY by `noHolder.svelte.ts` on one answer - never by a clock - so
  // a slow Welcome or an Add in flight keeps the waiting text, and any later answer takes it back.
  // A NEW PERSON'S ASK (slice 3 of the admission fix-forward): this device holds no leaf of the
  // account in the group's tree and asked a member, whose Add is its only door - so neither "it
  // happens by itself" nor "it cannot be opened here" is true. Typed by `requestReAdd`'s answer.
  const askedAsANewPerson = $derived(
    waitingToBeAdded && !!conversation && isAskedAsANewPerson(conversation.id)
  );
  const unopenableHere = $derived(
    waitingToBeAdded && !askedAsANewPerson && !!conversation && isUnopenableHere(conversation.id)
  );
  // THE JOINER'S OWN ASK, opened: nothing in the thread was ever readable here, so say what it waits
  // for rather than leave an empty thread and a live composer with no explanation.
  const waitingForAMember = $derived(!!conversation && isNeverAdmitted(conversation));
  // Initial render window when opening a conversation, intentionally capped at ~one screen:
  // rendering hundreds of bubbles in a single synchronous pass delays layout, and the
  // scroll-to-bottom fires while the height is still growing -> we overshoot and see a
  // loading flicker. 60 groups fill any viewport while remaining an instant render;
  // loadOlderGroups (scroll up) paginates older ones lazily (DF8).
  const INITIAL_RENDER_GROUPS = 60;
  const RENDER_GROUPS_STEP = 140;
  /**
   * What the FIRST frame of an entry mounts: the tail a phone viewport shows (~15-20 bubbles).
   * The rest of `INITIAL_RENDER_GROUPS` follows after that frame (`widenEntryWindow`), so the first
   * paint is not one long task over a whole page of rows (339-635 ms for 56-200 rows on a Mi 9T).
   */
  const ENTRY_FIRST_FRAME_GROUPS = 20;
  /** Least number of groups one fill pass adds when the first frame left the pane short. */
  const ENTRY_MIN_FILL_STEP = 4;
  /** Groups the post-reveal widen adds per task (about 45 ms of mount on the Mi 9T). */
  const ENTRY_WIDEN_STEP = 10;
  /**
   * How much history to open ABOVE a message the reader jumped to, so it lands with context rather
   * than glued to the top of the pane. It used to be a cap on rendered nodes, back when the window
   * had a fixed width and slid; the window is anchored to the newest message now and only grows, so
   * there is no cap to name and this is the only thing that number ever did that a reader could see.
   */
  const NAVIGATE_CONTEXT_GROUPS = INITIAL_RENDER_GROUPS + RENDER_GROUPS_STEP * 2;

  let chatContainer = $state<HTMLDivElement>();
  /**
   * The composer band - absolutely positioned OVER the scroller, and the source of its
   * `padding-bottom`. Bound so the follow effect can watch it grow; nothing else reads it.
   */
  let composerBand = $state<HTMLDivElement>();
  /**
   * **THE STICK-TO-BOTTOM FLAG, AND THERE IS ONLY ONE.** True while the reader is at the live end
   * of the conversation, false once they have gone up to read history. `handleScroll` is its only
   * writer; everything that could move the pane asks it first - the new-message effect, the follow
   * observers, the unread pill.
   */
  let isNearBottom = $state(true);
  /**
   * The last message row at least partly in view (id + display index), written by `measureScroll` with the flag
   * above. The unread pill counts the unread rows AFTER it (`countUnreadBelow`), so it is a statement
   * about what lies below the reader and not about the conversation as a whole.
   */
  let lastVisibleAnchor = $state<VisibleAnchor | null>(null);
  /** The boxless rows of the open thread already accused (see {@link BoxlessLedger}). */
  const boxlessLedger = new BoxlessLedger();
  let _isMobile = $state(false);
  let _composerFocused = $state(false);
  let lastConversationKey = $state('');
  /** Counts entries (fill passes): only the latest entry's fill and widen may go on. */
  let entryEpoch = 0;
  /** The entry's `[CHAT_VIEW] ... entry settled` line is still to be written (one per entry). */
  let entryReportOwed = false;
  let lastMessageCount = $state(0);
  /** The newest message's id at the last run of the message effect: what tells an append from an older page. */
  let lastNewestMessageId: string | undefined;
  /** First index (inclusive) of the sliding render window inside messageGroups. */
  let windowStart = $state(0);
  /** Messages at or before this time do not play the "just received" animation. */
  let switchTime = $state(Date.now());
  let catchupWasActive = $state(false);
  let stickyDateLabel = $state('');
  let showStickyDate = $state(false);
  let stickyDateTimer: ReturnType<typeof setTimeout> | null = null;
  /** The column hanging from the top of the visible thread: banners, then the day pill. */
  let threadBanners: HTMLDivElement | undefined = $state();
  /** The catch-up banner while it shows; the day pill's measurements start below it. */
  let catchupBanner: HTMLDivElement | null = $state(null);
  let searchQuery = $state('');
  let searchMatches = $state<string[]>([]);
  let activeSearchIndex = $state(-1);
  /** True when search could only cover the in-memory messages (channels). */
  let searchLimitedToLoaded = $state(false);
  /** Monotonic token to drop stale async search results. */
  let searchSeq = 0;
  let showSearch = $state(false);
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let chatHeaderRef = $state<{ focusSearchToggle: () => void } | null>(null);
  /** Whether local DB may have messages older than what's currently in memory. */
  let hasMoreInDb = $state(true);
  let isLoadingOlder = $state(false);
  /**
   * The older-history load in flight; a conversation switch retires it, so its late `scrollTop`
   * restore - computed from the PREVIOUS conversation's offsets - never lands on the new one, and its
   * `isLoadingOlder` does not hold the new entry's growth to `keep-row` (review of #3223).
   */
  let olderLoadToken = 0;
  /** `scrollTop` at the last `measureScroll` of this conversation (`stickToBottomAfterScroll`). */
  let lastMeasuredScrollTop: number | null = null;
  /**
   * Where this conversation's scrollback stands - the ask made once the LOCAL store is exhausted
   * and only a peer can supply what is older.
   *
   * `asked` is not a success: the answer arrives later as an ordinary bundle, or not at all. What
   * moves it back to `idle` is the list actually growing, which is the only honest evidence that a
   * peer answered - see the effect below. `no-peer` is the one state worth showing the reader,
   * because it is the only one they can act on (wait, or open the app where the history is).
   */
  // `complete` AND `unavailable` BOTH RENDER NOTHING, AND ARE STILL TWO STATES. One says this
  // conversation has no past to fetch - it began inside this device's retention window - and the
  // other says this device cannot fetch. They were one value until 2026-09-21, and a brand-new
  // conversation was told no device could serve its history because nothing had asked whether
  // there was any.
  type ScrollbackState =
    | 'idle'
    | 'asking'
    | 'asked'
    | 'no-peer'
    | 'complete'
    | 'unavailable'
    | 'main-tab';
  let scrollbackState = $state<ScrollbackState>('idle');
  /** The oldest instant held when the last scrollback ask went out, to notice an answer landing. */
  let scrollbackAskedAt = $state<number | null>(null);
  /**
   * True from the moment a conversation is switched until the list has been pinned to the
   * latest message. While set, the rendered messages are held invisible (layout still
   * computes, so the scroll math is valid) so the user never sees the pre-scroll "top"
   * frame - the conversation appears already scrolled to the bottom.
   */
  let entering = $state(false);
  /**
   * True from the reveal until the widen after it has reached the full entry window. While set, the
   * render window's floor stays the entry frame's (`ENTRY_FIRST_FRAME_GROUPS`): the full-window floor
   * read as soon as `entering` fell CLAMPED the window to 60 groups in the reveal's own flush, so the
   * 40 rows the stepped widen exists to spread out were mounted in ONE task before the reveal painted
   * (measured on the salon-mount bench, 2026-11-07: 60 rows at the reveal, never 20).
   */
  let entryWidening = $state(false);
  /** The touches on the thread, read by the widen so no step writes `scrollTop` under a finger. */
  let threadTouch: TouchHold | null = null;
  /** Whether, and when last, the READER moved the pane (`measureScroll`). */
  let readerInput: ReaderInput | null = null;
  /** `threadReach` at the last placement or measurement - the engine's keyboard move leaves it alone. */
  let lastMeasuredReach: number | null = null;
  /**
   * The keyboard transition the last put-back spent (`keyboardTransition.ts`): ONE put-back per
   * transition, so a move the engine repeats can never loop the pane (`scrollMeasurementResponse`).
   * Starts at the count of the pane's mount: a transition before it moved nothing here.
   */
  let spentKeyboardTransition = keyboardTransitionCount();
  /** Put-backs in this mount, carried by their log line. */
  let putBacks = 0;

  /**
   * Puts the pane on its last row.
   *
   * **INSTANT, NEVER SMOOTH** (2026-11-09). A smooth scroll is a span of frames in which the pane
   * is between two places: every `scroll` event of the glide is measured (`measureScroll`), so the
   * stick-to-bottom flag reads `false` mid-way, and a row growing then - a preview upgraded into its
   * reply bubble - was answered as growth under a reader in history: the glide ended at the OLD
   * bottom and the new rows stayed below the fold. Any plain `scrollTop` write also aborts a glide
   * (the jump-to-message defect of 2026-10-12, chat.md). An instant scroll has nothing in flight.
   *
   * **THE LAYOUT'S END, NEVER THE GLIDE'S OVERFLOW** (iPhone 12, 2026-11-25): `pinThreadToEnd` takes
   * a running glide off the rows before it writes and puts it back after, as the growth observer's own
   * pin does - a plain write mid-glide went past the end and the engine's clamp read as a fall.
   *
   * @param writer who asked, for the glide's trace (`describeGlideFall`)
   */
  function scrollToBottom(writer = 'scrollToBottom') {
    if (!chatContainer) return;
    placedAt(pinThreadToEnd(chatContainer, writer));
  }

  /**
   * The page put the pane at `scrollTop` (a scroll to the end, the growth observer's pin): the
   * baseline the next scroll measurement compares against, and the end of any reader's move.
   */
  function placedAt(scrollTop: number) {
    lastMeasuredScrollTop = scrollTop;
    if (chatContainer) lastMeasuredReach = threadReach(chatContainer);
    readerInput?.placed();
  }

  /**
   * Entering a conversation : the initial render window is kept small (one screenful) so the
   * first paint is instant. If that screenful happens to be shorter than the viewport while
   * older groups are still hidden in memory, the user could not scroll up to paginate them
   * (no scrollbar -> no scroll event -> loadOlderGroups never fires). Widen the in-memory
   * window a few times until the viewport is filled (cheap : just widens the slice, no
   * network), then pin to the latest message.
   */
  async function fillViewportThenPin() {
    // ONE ENTRY AT A TIME: a repin or an A -> B -> A inside one await starts a second pass, and the
    // first must not go on alongside it (nor start its own widen).
    const epoch = ++entryEpoch;
    for (let i = 0; i < 4 && chatContainer && renderWindow.start > 0; i++) {
      // THE FIRST FRAME'S OWN MEASURE SAYS HOW MANY ROWS ARE MISSING (`fillStart`), not a jump to the
      // full entry size: a thread of one-line rows fills the pane with the 20 of the first frame, and
      // mounting 60 hidden rows was ONE 260 ms task on the Mi 9T (2026-11-02 profile).
      // `widenEntryWindow` brings the rest AFTER the reveal. The overflow aimed for clears the
      // pagination trigger (`OLDER_TRIGGER_PX`), so the reveal's scroll does not paginate. The last
      // pass keeps the full-entry jump so the loop converges whatever the measure says.
      const fullEntryStart = entryWindowStart(messageGroups.length, INITIAL_RENDER_GROUPS);
      const rows = chatContainer.querySelectorAll<HTMLElement>('[id^="msg-"]');
      const first = rows.item(0)?.getBoundingClientRect();
      const last = rows.item(rows.length - 1)?.getBoundingClientRect();
      const style = getComputedStyle(chatContainer);
      const measured = fillStart(
        renderWindow.start,
        rows.length,
        first && last ? last.bottom - first.top : 0,
        (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0),
        chatContainer.clientHeight,
        ENTRY_OVERFLOW_PX,
        ENTRY_MIN_FILL_STEP,
        fullEntryStart
      );
      if (measured === null) break;
      windowStart =
        i === 3
          ? renderWindow.start > fullEntryStart
            ? fullEntryStart
            : Math.max(0, renderWindow.start - RENDER_GROUPS_STEP)
          : measured;
      await tick();
      if (epoch !== entryEpoch) return;
    }
    if (epoch !== entryEpoch) return;
    scrollToBottomSettled(() => {
      // A RETIRED ENTRY REVEALS NOTHING. The conversation may have been switched during this frame:
      // dropping `entering` here would reveal the NEW one before its own fill, with both flags
      // false - its floor at 60, so the 40 rows mounted in one flush.
      if (epoch !== entryEpoch) return;
      // In the SAME flush as the reveal, so the floor never rises between the two.
      entryWidening = true;
      entering = false;
      void widenEntryWindow(epoch).then(() => armShortThreadFill(epoch));
    });
  }

  /**
   * Where the reader stands, kept for their return from another page (a profile opened from a sender,
   * a members row or a direct header). MEASURED when a navigation to ANOTHER ROUTE begins
   * (`beforeNavigate`, the DOM still mounted), COMMITTED only when this pane is actually torn down
   * (`onDestroy`): a navigation that is cancelled, or that leaves this pane mounted, commits nothing
   * (`afterNavigate` drops the measure). Never a scroll listener or a timer. The next entry of this
   * conversation reads it (`decideEntryAnchor`). A reader at the bottom saves nothing: the usual
   * entry (first unread, bottom) is where they belong.
   */
  function measureReaderPosition(): ConversationAnchor | null {
    const c = conversation;
    if (!c) return null;
    if (!chatContainer || entering || isNearBottom) {
      Log.d('chat.anchor', `${c.id.slice(0, 8)} left at the bottom - nothing kept`);
      return null;
    }
    const drawnIds = new Set(
      visibleMessageGroups.filter(isMessageGroupRow).map((group) => group.message.id)
    );
    const rows = Array.from(chatContainer.querySelectorAll<HTMLElement>('[id^="msg-"]')).filter(
      (row) => drawnIds.has(row.id.slice('msg-'.length))
    );
    // The top of what the reader SEES: the scroller runs under the floating chrome, whose height is
    // its padding-top (the same edge the sticky date is measured from).
    const visibleTop =
      chatContainer.getBoundingClientRect().top +
      (parseFloat(getComputedStyle(chatContainer).paddingTop) || 0);
    const index = firstRowEndingBelow(
      rows.length,
      (i) => rows[i].getBoundingClientRect().bottom,
      visibleTop
    );
    if (index < 0) {
      Log.d('chat.anchor', `${c.id.slice(0, 8)} no row in view on leaving - nothing kept`);
      return null;
    }
    return {
      messageId: rows[index].id.slice('msg-'.length),
      windowStart: renderWindow.start,
      offsetPx: rows[index].getBoundingClientRect().top - visibleTop,
      lastMessageId: c.messages.at(-1)?.id ?? null,
    };
  }
  let pendingLeave: { conversationId: string; anchor: ConversationAnchor | null } | null = null;
  beforeNavigate((nav) => {
    // Only a real leave of this route: not a page unload (memory dies anyway), not a navigation that
    // stays on the same path (a query change, a shallow push of an overlay).
    if (!leavesPath(nav) || !conversation) return;
    pendingLeave = { conversationId: conversation.id, anchor: measureReaderPosition() };
  });
  afterNavigate(() => {
    // Still mounted after a navigation completed: this pane did not leave, so nothing is committed.
    if (!pendingLeave) return;
    Log.d('chat.anchor', 'navigation ended with the pane still mounted - nothing kept');
    pendingLeave = null;
  });
  onDestroy(() => {
    if (!pendingLeave) return;
    const { conversationId, anchor } = pendingLeave;
    pendingLeave = null;
    rememberConversationAnchor(conversationId, anchor);
    if (anchor) {
      Log.d(
        'chat.anchor',
        `${conversationId.slice(0, 8)} kept at ${anchor.messageId.slice(0, 8)} (window ${anchor.windowStart})`
      );
    }
  });

  /**
   * THE ONE PLACE A SAVED POSITION ENTERS THE ENTRY (`resolveEntryAnchor` decides).
   *
   * An anchor serves the IMMEDIATE return only: every other conversation's anchor ends at this entry,
   * and one whose conversation has newer messages than when the reader left is declined (the usual
   * entry puts them at the first unread). The anchor is TAKEN only once the entry has its groups: an
   * entry onto a list still loading leaves it in place, silently, for a later entry. A message gone
   * from a settled list is the one stale case, and it says so: a fallback is a signal.
   */
  function decideEntryAnchor(c: Conversation): EntryAnchorDecision {
    const dropped = dropAnchorsExcept(c.id);
    if (dropped > 0) Log.d('chat.anchor', `${dropped} position(s) of other conversations dropped`);
    const anchor = peekConversationAnchor(c.id);
    if (anchor === null) return { kind: 'bottom', reason: 'none' };
    const index = messageGroups.findIndex(
      (group) => isMessageGroupRow(group) && group.message.id === anchor.messageId
    );
    if (index < 0 && (messageGroups.length === 0 || isLoadingHistory || isCatchingUpMessages)) {
      Log.d(
        'chat.anchor',
        `${c.id.slice(0, 8)} list still loading - saved position kept for later`
      );
      return { kind: 'bottom', reason: 'none' };
    }
    takeConversationAnchor(c.id);
    const decision = resolveEntryAnchor(
      anchor,
      index,
      messageGroups.length,
      c.messages.at(-1)?.id ?? null
    );
    if (decision.kind === 'bottom' && decision.reason === 'message-not-in-list') {
      Log.w(
        'chat.anchor',
        `${c.id.slice(0, 8)} saved position is stale (${decision.reason}) - opening at the usual entry`
      );
    } else if (decision.kind === 'bottom' && decision.reason === 'newer-messages') {
      Log.d(
        'chat.anchor',
        `${c.id.slice(0, 8)} messages arrived since the reader left - usual entry`
      );
    }
    return decision;
  }

  /** A restore is running (the window opened, the row not yet revealed): a late merge must not pin. */
  let restoringEntry = false;

  /**
   * Opens the conversation where the reader left it: the render window opens at the saved start, the
   * anchor row is put back at its saved offset, and only then is the list revealed. It goes through
   * the entry's own machinery - the hidden frame, `entering`, the widen after the reveal - so nothing
   * about it is a second mechanism; only the landing differs from `fillViewportThenPin`.
   */
  async function restoreEntryAnchor(decision: Extract<EntryAnchorDecision, { kind: 'restore' }>) {
    const epoch = ++entryEpoch;
    windowStart = decision.windowStart;
    await tick();
    if (epoch !== entryEpoch) return;
    const place = (): boolean => {
      const row = document.getElementById(`msg-${decision.messageId}`);
      if (!row || !chatContainer) return false;
      const visibleTop =
        chatContainer.getBoundingClientRect().top +
        (parseFloat(getComputedStyle(chatContainer).paddingTop) || 0);
      chatContainer.scrollTop += row.getBoundingClientRect().top - visibleTop - decision.offsetPx;
      return true;
    };
    if (!place()) {
      Log.w(
        'chat.anchor',
        `row ${decision.messageId.slice(0, 8)} not mounted after the window opened at ${decision.windowStart} - usual entry`
      );
      restoringEntry = false;
      isNearBottom = true;
      void fillViewportThenPin();
      return;
    }
    Log.d(
      'chat.anchor',
      `restored ${decision.messageId.slice(0, 8)} (window ${decision.windowStart})`
    );
    requestAnimationFrame(() => {
      if (epoch !== entryEpoch) return;
      place();
      restoringEntry = false;
      // The same reveal as the usual entry: one flush, the floor held at the entry frame's until the
      // widen after it has finished.
      entryWidening = true;
      entering = false;
      void widenEntryWindow(epoch).then(() => armShortThreadFill(epoch));
    });
  }

  /**
   * A THREAD SHORTER THAN ITS PANE ASKS FOR ITS PAST AT ENTRY, NOT AT THE NEXT STRAY SCROLL (owner's
   * Pixel 6a, 1.6.12, 2026-11-14: a six-row DM showed the older-history spinner in the middle of a
   * keyboard CLOSE, and the thread jumped twice). Such a pane cannot be scrolled, so `measureScroll`'s
   * trigger was reached only by whatever scroll event came first - a box changing under the keyboard.
   *
   * DRIVEN BY STATE, NOT BY ONE PASS (review of #3545): once the entry has widened, the effect below
   * asks for one more older page each time the state it reads moves - a load ending, a store page read
   * (even one that adds no group), the window stepping, the peer's answer returning `scrollbackState`
   * to `idle` - while the pane is still short and a source can still bring something. It ends because
   * nothing moves any more, never on a count or a clock. The fill is SILENT: neither the spinner nor
   * the scrollback banners show for it (`olderAskedBy`, chat.md).
   */
  let shortFillEpoch = $state<number | null>(null);
  let shortFillInFlight = $state(false);
  /** Whether the load the thread is showing was asked by the reader, or by the silent entry fill. */
  let olderAskedBy = $state<'reader' | 'fill'>('reader');
  /** Store pages read in this conversation: every page moves this, whatever it brought. */
  let storePagesRead = $state(0);
  /** The pane's laid-out height, from its `ResizeObserver`: a pane that gains its box re-arms the fill. */
  let paneHeight = $state(0);
  /**
   * The entry whose fill stopped on a FACT that no later state change can undo: the store threw, or
   * answered "more" without moving its cursor. Without it, either one re-asked at once, forever.
   */
  let shortFillStoppedEpoch: number | null = null;

  /** Where the store's pages stand, as this view can see it: the rows held and the oldest one. */
  function storeCursor(): string {
    const messages = chatView?.conversation.messages ?? [];
    return `${messages.length}:${messages[0]?.id ?? ''}`;
  }

  $effect(() => {
    const el = chatContainer;
    if (!el) return;
    paneHeight = el.clientHeight;
    const observer = new ResizeObserver(() => {
      paneHeight = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  function armShortThreadFill(epoch: number) {
    if (epoch !== entryEpoch) return;
    shortFillEpoch = epoch;
  }

  $effect(() => {
    const armed = shortFillEpoch;
    // Every value whose change can make one more page worth asking for.
    void [
      paneHeight,
      shortFillInFlight,
      isLoadingOlder,
      scrollbackState,
      storePagesRead,
      renderWindow.start,
      messageGroups.length,
      hasMoreInDb,
    ];
    if (armed === null) return;
    untrack(() => continueShortThreadFill(armed));
  });

  function continueShortThreadFill(epoch: number) {
    if (epoch !== entryEpoch || !chatContainer || shortFillInFlight) return;
    if (shortFillStoppedEpoch === epoch) return;
    // A load already running - the reader's or the fill's - is waited for: its end re-runs this.
    if (isLoadingOlder || scrollbackState === 'asking') return;
    // A pane with no box measures as "short" whatever it holds: never page the store on it. Its
    // `ResizeObserver` (`paneHeight`) re-runs this when it gains one.
    if (chatContainer.clientHeight === 0) {
      Log.d(
        'chat.entry',
        'short thread: the pane has no height yet - nothing measured, nothing asked'
      );
      return;
    }
    if (chatContainer.scrollHeight > chatContainer.clientHeight) return;
    const fromStore = renderWindow.start === 0 && !!onLoadOlderMessages && hasMoreInDb;
    const canBring =
      renderWindow.start > 0 ||
      fromStore ||
      (!!onRequestOlderFromPeers && !hasMoreInDb && scrollbackState === 'idle');
    if (!canBring) return;
    Log.d('chat.entry', `short thread: asking for older history (window ${renderWindow.start})`);
    const cursorBefore = storeCursor();
    shortFillInFlight = true;
    void loadOlderGroups('fill')
      .then(
        () => {
          if (epoch !== entryEpoch) return;
          if (fromStore && hasMoreInDb && storeCursor() === cursorBefore) {
            Log.w(
              'chat.entry',
              'short thread: the store answered "more" without moving its cursor - the fill stops for this entry'
            );
            shortFillStoppedEpoch = epoch;
          }
        },
        (e: unknown) => {
          if (epoch !== entryEpoch) return;
          Log.w(
            'chat.entry',
            `short thread: the older-history load threw (${e instanceof Error ? e.name : typeof e}) - the fill stops for this entry`
          );
          shortFillStoppedEpoch = epoch;
        }
      )
      .finally(() => {
        if (epoch === entryEpoch) shortFillInFlight = false;
      });
  }

  /**
   * Grows the entry window from its first-frame size to `INITIAL_RENDER_GROUPS`, AFTER the frame
   * that showed the tail, so a page of rows is never one long task before the first paint.
   *
   * The new rows go ABOVE the viewport, and the widen writes NO `scrollTop` for them: the thread's
   * observer is the one writer of a prepend, as for `loadOlderGroups` - it pins a reader at the
   * bottom and keeps the top row of one in history (`observeThreadGrowth`). The widen's own write,
   * `prevTop + (scrollHeight - prevHeight)`, was a second writer of the same change, computed from
   * heights a glide in flight inflates (owner's Android, 1.8.0, 2026-11-25: chat.md). It only lowers
   * the start: a reader who has paginated further up keeps their wider window.
   */
  async function widenEntryWindow(epoch: number) {
    try {
      await yieldToMainThread();
      if (epoch !== entryEpoch) return;
      const target = widenedEntryStart(
        renderWindow.start,
        messageGroups.length,
        INITIAL_RENDER_GROUPS
      );
      if (target === null) return;
      // `target` IS COMPUTED ONCE: a message arriving during the widen moves the list's end, so the
      // window ends a few groups wider than 60. Harmless - the window only ever grows - and cheaper
      // than re-deriving the target at every step.
      // ONE STEP PER TASK: the rows come ENTRY_WIDEN_STEP at a time with a yield between, so no
      // task of the widen is longer than that many rows whatever the thread holds.
      for (;;) {
        if (epoch !== entryEpoch || !chatContainer) return;
        // A FINGER ON THE PANE OWNS ITS SCROLL: the step's `scrollTop` write would fight the drag
        // (on iOS WebKit it can cancel it), so the step waits for the release - an event, not a clock.
        if (threadTouch?.held) {
          Log.d('chat.entry', 'widen waits for the touch on the thread to end');
          await threadTouch.whenReleased();
          continue;
        }
        const next = widenStepStart(renderWindow.start, target, ENTRY_WIDEN_STEP);
        if (next === null) return;
        Log.d(
          'chat.entry',
          `widening window: ${renderWindow.start - next} more group(s) above (window start index ${renderWindow.start} -> ${next}, target ${target})`
        );
        windowStart = next;
        await tick();
        if (epoch !== entryEpoch || !chatContainer) return;
        await yieldToMainThread();
      }
    } finally {
      // A retired widen leaves the flag to the entry that retired it, which resets it.
      if (epoch === entryEpoch) entryWidening = false;
    }
  }

  /**
   * Pins the view to the bottom now and again on the next frame, where `onPinned` reveals the list -
   * so the entry never flashes the top.
   *
   * **WHAT SETTLES LATER IS FOLLOWED, NOT WAITED FOR** (2026-11-09). This used to re-pin for four
   * more frames and at 250 and 600 ms, guessing when late content (a medium, a font, a preview
   * upgraded into its reply) would have landed. Content that landed after the guess was not
   * followed, and a reader who scrolled up inside it was pulled back down. `observeThreadGrowth`
   * follows every change of the thread's extent while the entry runs and while the reader is at the
   * bottom after it (`threadGrowthResponse`), so the guess is gone.
   */
  function scrollToBottomSettled(onPinned?: () => void) {
    if (!chatContainer) {
      onPinned?.();
      return;
    }
    scrollToBottom();
    requestAnimationFrame(() => {
      scrollToBottom();
      onPinned?.();
    });
  }

  /**
   * The frame a scroll measurement is already scheduled for, or `null`.
   *
   * ONE MEASUREMENT PER FRAME, BECAUSE A SCROLL IS NOT AN EVENT, IT IS A STREAM. A touch drag
   * fires `scroll` far more often than the screen redraws, and everything below reads layout -
   * `scrollTop`, `scrollHeight`, a `getBoundingClientRect` per date separator. Reading layout in a
   * handler that runs several times per frame is work the reader pays for and cannot see: the
   * frames it lengthens are exactly the frames of the drag. Coalescing onto the frame is not a
   * throttle with a number in it - it is the rate at which a result can possibly be visible.
   */
  let scrollFrame: number | null = null;

  function handleScroll() {
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      measureScroll();
    });
  }

  /**
   * @param origin `scroll` for a scroll event, the reader's or the engine's; `glide-end` for the
   * re-measure a glide's end owes (`observeThreadGrowth`'s `onGlideEnd`), which nobody asked for: it
   * revises the stick-to-bottom flag and corrects or withdraws a day pill a scroll raised, and never
   * raises a pill nor asks for older history - both are answers to a scroll.
   */
  function measureScroll(origin: 'scroll' | 'glide-end' = 'scroll') {
    const byScroll = origin === 'scroll';
    if (!chatContainer) return;
    // THE ONLY WRITER of the thread's stick-to-bottom flag. A scroll is the only thing that can
    // express the reader's intent to leave the live end, so it is the only thing that revises it.
    // Leaving the bottom takes a move UP: a growth seen here before the observer could follow it
    // must not drop the flag the observer is about to read (`stickToBottomAfterScroll`), and the
    // engine's own move around the keyboard - and only it - is put back (`scrollMeasurementResponse`).
    const wasNearBottom = isNearBottom;
    const c = chatContainer;
    const transitions = keyboardTransitionCount();
    const reach = threadReach(c);
    const measured = scrollMeasurementResponse({
      pinned: isPinnedToBottom(c),
      scrollTop: c.scrollTop,
      wasNearBottom,
      previousScrollTop: lastMeasuredScrollTop,
      readerMoving: readerInput?.moving ?? true,
      unspentKeyboardTransition:
        readerInput !== null &&
        keyboardTransitionMoving() &&
        transitions > Math.max(readerInput.lastInputTransition, spentKeyboardTransition),
      reachUnchanged: lastMeasuredReach !== null && Math.abs(reach - lastMeasuredReach) < 1,
    });
    // A glide's end writes nothing: the engine's keyboard move it may find is put back by the scroll
    // that move fires, so here it only holds the flag (`put-back` holds it by definition).
    const response = !byScroll && measured === 'put-back' ? 'at-end' : measured;
    if (wasNearBottom && response !== 'at-end' && !readerInput?.moving) {
      // A FALL WITH NO READER INPUT, the evidence the iPhone's photo DM was diagnosed from
      // (1.7.3-alpha.4 to 1.8.0-alpha.1, every opening: `scrollTop 5813 (last placed 6188), 375 px
      // from the end` with the keyboard up). ONE line per such move, never per frame: a put-back spends
      // its keyboard transition, and a fall leaves the flag down. BOTH ARE INFO (2026-11-23): the
      // home-button return of the iPhone left the thread above its end 4 times in 10 and the exported
      // log (which records no DEBUG) said nothing, because the fall was the line that would have named
      // it. A fall is also every assistive scroll from the end (VoiceOver, TalkBack, find-in-page) - one
      // line per departure, the evidence that separates the two.
      const where =
        `left the bottom with no finger on the pane: scrollTop ${Math.round(c.scrollTop)} (last ` +
        `placed ${lastMeasuredScrollTop === null ? 'none' : Math.round(lastMeasuredScrollTop)}), ` +
        `${Math.round(reach - c.scrollTop)} px from the end${byScroll ? '' : ' (measured at a glide end)'} - `;
      if (response === 'put-back') {
        Log.i(
          'ChatArea',
          where +
            `the engine's keyboard move, put back at the end (put-back ${putBacks + 1} of this ` +
            `pane, keyboard transition #${transitions})`
        );
      } else {
        Log.i(
          'ChatArea',
          where +
            `not a keyboard move of the engine, the flag falls (keyboard transition #${transitions}` +
            `${keyboardTransitionMoving() ? ' moving' : ' at rest'})`
        );
      }
      // INSIDE A GLIDE the fall also prints the glide's buffered `follow()` passes and scroll moves
      // (iPhone 12, an image arriving): the only INFO lines of that trace, so an ordinary arrival writes none.
      for (const line of describeGlideFall(c) ?? []) Log.i('ChatArea', line);
    }
    if (response === 'put-back') {
      spentKeyboardTransition = transitions;
      putBacks++;
      scrollToBottom();
    }
    isNearBottom = response !== 'in-history';
    lastMeasuredScrollTop = c.scrollTop;
    lastMeasuredReach = threadReach(c);
    lastVisibleAnchor = measureLastVisibleAnchor();
    updateStickyDateIndicator(byScroll);
    if (!byScroll) return;
    // BACK AT THE LIVE END: give the rows paginated through on the way up back, but only while the
    // rows kept still overflow the pane (`returnedWindowStart`: the short-thread fill never fights it).
    // Only rows ABOVE the viewport go and the pane is pinned, so the growth observer follows the shorter thread with no
    // scrollTop compensation. Never during an entry or an older load, which own the window.
    if (!entering && !entryWidening && !isLoadingOlder) {
      const returned = returnedWindowStart(
        renderWindow.start,
        messageGroups.length,
        INITIAL_RENDER_GROUPS,
        isPinnedToBottom(c),
        c.clientHeight,
        (target) => {
          // The first MESSAGE row at or after the candidate start is the first row that stays.
          for (let i = target; i < messageGroups.length; i++) {
            const g = messageGroups[i];
            if (isMessageGroupRow(g)) {
              return measureKeptContentPx(c, document.getElementById(`msg-${g.message.id}`));
            }
          }
          return null;
        }
      );
      if (returned !== null) {
        Log.d(
          'ChatArea',
          `back at the live end: window ${renderWindow.start} -> ${returned} (${returned - renderWindow.start} group(s) above released)`
        );
        windowStart = returned;
        void tick().then(() => {
          if (chatContainer === c && isNearBottom) scrollToBottom('windowReturn');
        });
      }
    }
    // A pane its thread does not fill cannot be scrolled by the reader: a scroll event there is a box
    // changing (the keyboard), and its past is the silent entry fill's to bring.
    if (
      chatContainer.scrollTop < OLDER_TRIGGER_PX &&
      chatContainer.scrollHeight > chatContainer.clientHeight
    ) {
      void loadOlderGroups();
    }
  }

  /**
   * The last message row whose top edge is above the bottom of what the reader sees - the scroller's
   * bottom MINUS its padding, which is the floating composer's height - or `null`. Rows are in DOM
   * order, so it is a binary search over `messageRows` (O(log n) rects); a row above the drawn window
   * is above by definition, one below it or not mounted yet is below.
   */
  function measureLastVisibleAnchor(): VisibleAnchor | null {
    if (!chatContainer || messageRows.length === 0) return null;
    const drawn = visibleMessageGroups.filter(isMessageGroupRow);
    if (drawn.length === 0) return null;
    const drawnStart = messageRows.findIndex((msg) => msg.id === drawn[0].message.id);
    if (drawnStart < 0) return null;
    const limit = viewportBottom(
      chatContainer.getBoundingClientRect().bottom,
      parseFloat(getComputedStyle(chatContainer).paddingBottom)
    );
    let leadOfMember: Map<string, string> | undefined;
    const index = lastRowAbove(
      messageRows.length,
      (i) => {
        if (i < drawnStart) return -Infinity;
        const row = drawn[i - drawnStart];
        // A row below the window, or not yet drawn, is below; a DRAWN row with no element is boxless
        // (`null`): it must not steer the search (`lastRowAbove`).
        if (!row) return Infinity;
        // A hidden member of a multi-media stack has no element of its own: it is drawn by its lead.
        leadOfMember ??= stackLeadOfMembers(visibleMessageGroups);
        const el = document.getElementById(boxElementId(row.message.id, leadOfMember));
        return el ? el.getBoundingClientRect().top : null;
      },
      limit,
      (boxless) => {
        const id = messageRows[boxless]?.id ?? '';
        // ONCE per row per thread: the same row stays boxless through hundreds of scroll measures.
        if (!boxlessLedger.note(id).first) return;
        // The evidence that tells the causes apart: is the row a stack member (lead drawn elsewhere),
        // and does the DOM hold as many rows as the window draws (a measure ahead of the flush)?
        const role = leadOfMember?.has(id) ? 'stack member' : 'plain row';
        const inDom = chatContainer?.querySelectorAll('[id^="msg-"]').length ?? 0;
        Log.w(
          'ChatArea',
          `last-visible measure: row ${boxless} (${id.slice(0, 8)}, ${role}) is drawn but has no msg- element (drawn ${drawn.length}, in DOM ${inDom})`
        );
      }
    );
    return index < 0 ? null : { id: messageRows[index].id, index };
  }

  function clearStickyDateTimer() {
    if (!stickyDateTimer) return;
    clearTimeout(stickyDateTimer);
    stickyDateTimer = null;
  }

  function updateStickyDateIndicator(raise = true) {
    if (!chatContainer) return;
    if (!raise && !showStickyDate) return;
    const dates = Array.from(
      chatContainer.querySelectorAll<HTMLElement>('[data-chat-date-separator]')
    );
    if (dates.length === 0) return;

    // MEASURED FROM THE TOP OF WHAT THE READER SEES, NOT FROM THE SCROLLER'S BOX. Under the phone
    // apps' floating chrome the scroller starts at the top of the panel, behind the header, so a
    // line measured from its box named the previous day over a separator just come into view.
    // The banner column starts exactly where the visible thread does, in both chromes.
    const visibleTop = (threadBanners ?? chatContainer).getBoundingClientRect().top;
    // A BINARY SEARCH, BECAUSE THE SCAN WAS LINEAR IN THE HISTORY ABOVE THE READER: the old walk
    // started at the FIRST separator and measured every one above the viewport before reaching the
    // one it wanted. `floatingDateIndex` measures only what it visits, which is why it takes an
    // accessor rather than a list of boxes.
    const index = floatingDateIndex(
      dates.length,
      (i) => {
        const box = dates[i].getBoundingClientRect();
        return { top: box.top - visibleTop, bottom: box.bottom - visibleTop };
      },
      catchupBanner?.offsetHeight ?? 0
    );
    if (index === null) {
      clearStickyDateTimer();
      showStickyDate = false;
      return;
    }
    const currentDate = dates[index].dataset.chatDateSeparator ?? '';

    if (!currentDate) return;
    stickyDateLabel = currentDate;
    if (!raise) return;
    showStickyDate = true;
    clearStickyDateTimer();
    stickyDateTimer = setTimeout(() => {
      showStickyDate = false;
    }, 1400);
  }

  /**
   * Single snapshot for the open chat UI. Props passed to children use `chatView?.xxx ?? default`
   * (optional chaining) even inside `{#if chatView}` because Svelte 5 re-evaluates prop expressions
   * during component teardown, after `chatView` has already transitioned to null. Without the
   * optional chain, `chatView.contactName` throws "Cannot read properties of null" at teardown,
   * which corrupts the signal graph and freezes the app on Android.
   */
  const chatView = $derived.by(() => {
    const c = conversation;
    if (!c?.id) return null;
    void c.messages.length;
    void c.lifecycle;
    void c.lastMessageAt;
    const pres = resolveConversationListPresentation(
      {
        id: c.id,
        name: c.name,
        contactName: c.contactName ?? c.id,
        conversationType: c.conversationType,
        directPeerId: c.directPeerId,
        nameAt: c.nameAt ?? null,
      },
      currentUserId ?? ''
    );
    const convType = c.conversationType ?? 'group';
    return {
      conversation: c,
      contactName: c.contactName ?? pres.contactId,
      displayName: pres.displayName,
      unnamedGroup: pres.unnamedGroup === true,
      isReady: c.lifecycle === 'active',
      isGroup: convType === 'group',
      isDirect: convType === 'direct',
      isSelf: convType === 'self',
    };
  });

  /** Pinned message IDs for the active conversation (reactive). */
  const pinnedIds = $derived(chatView ? pinnedMessageIds(chatView.conversation.id) : []);
  let showPinned = $state(false);

  /**
   * Open polls in the active channel: not closed by the server (an early close by the author or a
   * moderator included), and no deadline reached. The deadline is judged against
   * `pollDeadlineClock`, which moves when one arrives - `Date.now()` in a `$derived` never re-ran.
   */
  let showPolls = $state(false);
  const threadPolls = $derived(
    chatView && isChannel ? salonPolls(chatView.conversation.messages, getPollMeta) : []
  );
  const pollShortcutClock = pollDeadlineClock(() => threadPolls);
  const activePolls = $derived(openSalonPolls(threadPolls, pollShortcutClock.at));

  /** Resolves a short preview for a pinned message, or null when it isn't loaded in memory. */
  /**
   * Where the viewer stands for pinning here - the input of `mayPinMessage`, the one rule the bubble
   * menus and the banner's unpin share with the handler that sends the request.
   */
  const pinStanding = $derived<PinStanding>({ inChannel: isChannel, canModerate });

  /**
   * Whether the composer offers `@tous` (owner, 2026-11-25): in a group every member may call
   * everyone; in a salon only a reader with the moderation grant - the same grant the server checks
   * before it vouches for the call (`ChannelService.sendMessage`), so the offer and the honour agree.
   */
  const mentionEveryone = $derived(isChannel ? canModerate : (chatView?.isGroup ?? false));

  function pinnedPreview(messageId: string): string | null {
    const msg = chatView?.conversation.messages.find((x) => x.id === messageId);
    if (!msg) return null;
    const text = readableText(msg.content).replace(/\s+/g, ' ').trim();
    return text.length > 80
      ? `${text.slice(0, 77)}…`
      : text || m.chat_pinned_message_default_label();
  }

  /**
   * The people typing in the active conversation, never the reader themselves. ONE derivation feeds
   * both halves of the indicator - the avatars it draws and the prose it announces - so the two
   * cannot disagree about who is typing.
   */
  const typingUserIds = $derived.by((): string[] => {
    const convId = chatView?.conversation.id;
    if (!convId) return [];
    const me = currentUserId.trim().toLowerCase();
    return typingUsersFor(convId).filter((u) => u !== me);
  });

  /** Reactive "X is typing…" label for the active conversation, excluding the current user. */
  const typingLabel = $derived.by(() => {
    const typers = typingUserIds;
    if (typers.length === 0) return '';
    const names = typers.map((u) => getUserDisplayNameSync(u, u, nicknameScope ?? undefined));
    if (names.length === 1) return m.chat_typing_one_person({ names: names[0] });
    if (names.length === 2) return m.chat_typing_two_people({ name1: names[0], name2: names[1] });
    return m.chat_typing_multiple_people();
  });

  // Group messages by date and time gaps
  let messageGroups = $derived(chatView ? groupMessages(chatView.conversation.messages) : []);
  /**
   * The stored `windowStart` is a pointer into a list this component does not own: every path that
   * reloads a page from the local store REPLACES `conversation.messages`, and a replacement shorter
   * than what was in memory leaves the pointer past the end - `slice` then returns nothing and the
   * conversation renders no messages at all (WP-EMPTYVIEW-1). So the read side clamps against the
   * current length; `windowStart` stays the state pagination writes.
   */
  /** What makes a conversation a new ENTRY for this pane (compared with `lastConversationKey`). */
  function entryKeyOf(c: Conversation): string {
    return `${c.id}-${c.contactName}`;
  }

  /**
   * The conversation on screen has not been ENTERED yet: the entry effect below has not run for it,
   * so `windowStart` still belongs to the previous conversation, or is the initial 0. Rendering
   * from that start mounted the WHOLE thread on a first mount (0 = from the oldest message) and
   * whatever window the last conversation had on a switch - one synchronous pass over every row,
   * thrown away by the entry frame a moment later. Until the entry runs, the window IS the entry
   * frame.
   */
  const awaitingEntry = $derived(
    conversation ? entryKeyOf(conversation) !== lastConversationKey : false
  );
  let renderWindow = $derived(
    awaitingEntry
      ? {
          start: entryWindowStart(messageGroups.length, ENTRY_FIRST_FRAME_GROUPS),
          end: messageGroups.length,
        }
      : resolveRenderWindow(
          windowStart,
          messageGroups.length,
          // The 20-group floor belongs to the entry - its hidden frame and the widen after the
          // reveal - alone: any other time a list replaced by a shorter one (WP-EMPTYVIEW-1) must
          // settle on a full window, not on a first frame that nothing widens.
          entering || entryWidening ? ENTRY_FIRST_FRAME_GROUPS : INITIAL_RENDER_GROUPS
        )
  );
  let windowEnd = $derived(renderWindow.end);
  let visibleMessageGroups = $derived(
    sliceAlignedToBatchRuns(messageGroups, renderWindow.start, renderWindow.end)
  );
  /**
   * In a group or a salon, each member's head sits under the last message THEY read (user,
   * 2026-10-02). Computed over every group, sorted, never the render window: a window ending above
   * a reader's true anchor would pin the head to its last row. A DM keeps its own receipt shape.
   */
  /** Every message row in DISPLAY order, derived once: the seen heads and the unread pill read it. */
  let messageRows = $derived(messageGroups.filter(isMessageGroupRow).map((g) => g.message));
  let seenBy = $derived(
    chatView && !chatView.isDirect
      ? seenByAnchors(
          messageRows,
          chatView.conversation.readWatermarks,
          currentUserId,
          chatView.conversation.serverReadWatermarks
        )
      : undefined
  );
  /**
   * A DM: the one own message that carries the "Lu" marker, under the newest message the peer has
   * read (owner, 2026-11-13), computed over every row like `seenBy`, never the render window.
   */
  let dmReadAnchor = $derived(
    chatView?.isDirect
      ? dmReadAnchorId(
          messageRows,
          chatView.conversation.readWatermarks,
          currentUserId,
          chatView.conversation.serverReadWatermarks
        )
      : null
  );
  /** Groups hidden above the render window (older messages). */
  let _hiddenGroupCount = $derived(renderWindow.start);
  /**
   * THE MARKS AS THEY STOOD WHEN THE READER LEFT THE LIVE END (`pillCountingPoint`). Taken by the
   * effect below on the first run away from the bottom of a conversation, dropped on the way back
   * or on another conversation: the open window marks every arrival read, so counting against the
   * live marks drew an arrow with no number after a catch-up into a scrolled-up thread.
   */
  let pillBaseline = $state<PillBaseline | null>(null);
  /**
   * HOW MANY MESSAGES THE READER HAS NOT READ - the app's own definition, a watermark that advances.
   *
   * The badge used to show `messageGroups.length - windowEnd`, the count of groups the component
   * had chosen not to draw. That number has no relation to anything the reader did: it GREW as they
   * scrolled up, because scrolling up is what pushes groups out of the bottom of the window, and it
   * was painted as the amber pill every messaging app uses for "new messages". A user reported it
   * as "28 unread" on a conversation with nothing unread in it (2026-09-09), which is exactly what
   * it looked like. Rendering bookkeeping may decide whether a control appears; it may never be
   * dressed up as a fact about the conversation.
   */
  let unreadBelowCount = $derived.by(() => {
    // The pill is only drawn away from the live end: nothing to count while pinned.
    if (isNearBottom) return 0;
    const convo = chatView?.conversation;
    if (!convo) return 0;
    const mine = pillCountingPoint(
      countingReadPoint(convo, currentUserId.trim().toLowerCase()),
      pillBaseline,
      convo.id
    );
    return countUnreadBelow(messageRows, lastVisibleAnchor, mine.stamped, mine.server);
  });
  $effect(() => {
    const conversationId = conversation?.id ?? '';
    if (isNearBottom || !conversationId) {
      if (pillBaseline) pillBaseline = null;
      return;
    }
    untrack(() => {
      if (pillBaseline?.conversationId === conversationId) return;
      const convo = chatView?.conversation;
      if (!convo) return;
      const point = countingReadPoint(convo, currentUserId.trim().toLowerCase());
      pillBaseline = { conversationId, stamped: point.stamped, server: point.server };
      Log.d(
        'CHAT_VIEW',
        `${conversationId.slice(0, 12)} pill baseline frozen at stamped=${point.stamped} server=${point.server}`
      );
    });
  });
  /**
   * Show the loading skeleton ONLY when there is genuinely nothing to render yet (cold
   * conversation, empty local page). When cached messages already exist they render
   * immediately and the network refresh updates them in place - no skeleton flash.
   */
  let showSkeleton = $derived(isLoadingHistory && visibleMessageGroups.length === 0);
  /** Hold the message list invisible during entry, but never hide the skeleton placeholder. */
  let hideDuringEntry = $derived(entering && !showSkeleton);

  async function loadOlderGroups(by: 'reader' | 'fill' = 'reader') {
    // A reader reaching the top owns whatever load is running from then on: its spinner shows.
    if (by === 'reader' || !isLoadingOlder) olderAskedBy = by;
    // Paginate from where the window ACTUALLY is, never from the stored index: after the list has
    // been replaced by a shorter page the two differ, and stepping back from the stale one would
    // walk a window that is already past the end.
    if (renderWindow.start > 0) {
      windowStart = stepWindowOlder(renderWindow.start, RENDER_GROUPS_STEP);
      return;
    }
    if (onLoadOlderMessages && hasMoreInDb && !isLoadingOlder) {
      const token = ++olderLoadToken;
      isLoadingOlder = true;
      // THE READER'S PLACE ACROSS THIS PREPEND IS THE GROWTH OBSERVER'S ROW ANCHOR, as for the window
      // step above - never a `scrollTop` captured before the await (2026-11-14). That write restored
      // the pane as it stood BEFORE the store answered: a keyboard rising meanwhile, and the thread
      // taken to its end for it, were undone, and the reader landed a keyboard height up, on older
      // messages (`threadGrowthObserver.test.ts`, "an older page prepended").
      try {
        const hasMore = await onLoadOlderMessages();
        if (token !== olderLoadToken) {
          Log.d('ChatArea', 'older-history load retired by a conversation switch');
          return;
        }
        if (!hasMore) hasMoreInDb = false;
        storePagesRead++;
        // The prepend is rendered while `isLoadingOlder` still holds the observer to `keep-row`.
        await tick();
      } finally {
        if (token === olderLoadToken) isLoadingOlder = false;
      }
      return;
    }
    // The local store is exhausted. Everything above this point may still exist on a peer that
    // retains more than this device does - a browser keeps ninety days, a phone five years - so ask
    // for it. Once per conversation-visit: a scroll gesture fires this handler repeatedly, and the
    // answer arrives as an ordinary bundle rather than as a return value.
    if (onRequestOlderFromPeers && !hasMoreInDb && scrollbackState === 'idle') {
      // The answer belongs to the conversation that asked: a switch during the ask resets the state
      // for the next one, and this call must not write over it (review of #3545).
      const askedIn = entryEpoch;
      scrollbackState = 'asking';
      scrollbackAskedAt = oldestHeldAt;
      // `unavailable` IS one of the answers this call returns deliberately, so mapping a throw
      // onto it makes a failed ask and a declined one the same value at every reader. The state
      // still collapses - the UI has one thing to say either way - but the log keeps them apart,
      // which is all a reader gets when someone reports that history stopped here.
      const answer = (await onRequestOlderFromPeers().catch((e: unknown) => {
        console.warn(
          `[ChatArea] peer scrollback request threw for ${chatView?.conversation.id.slice(0, 8) ?? 'no-conversation'}… - reported as unavailable: ${String(e).slice(0, 200)}`
        );
        return 'unavailable';
      })) as Exclude<ScrollbackState, 'asking'>;
      if (askedIn !== entryEpoch) {
        Log.d('ChatArea', `peer scrollback answer (${answer}) retired by a conversation switch`);
        return;
      }
      scrollbackState = answer;
    }
  }

  /** The oldest instant currently in the rendered list, or `null` when it is empty. */
  const oldestHeldAt = $derived.by(() => {
    const first = chatView?.conversation.messages[0]?.timestamp;
    if (first === undefined) return null;
    const at = first instanceof Date ? first.getTime() : new Date(first as never).getTime();
    return Number.isFinite(at) ? at : null;
  });

  /**
   * A scrollback answer landed: the list now reaches further back than it did when we asked.
   *
   * This is what ends the `asked` state, rather than a timer. A peer's bundle is merged into the
   * conversation like any other, so the list growing downwards IS the answer arriving - and going
   * back to `idle` is what lets the reader scroll up again for the page below this one.
   */
  $effect(() => {
    if (scrollbackState !== 'asked' || scrollbackAskedAt === null || oldestHeldAt === null) return;
    if (oldestHeldAt < scrollbackAskedAt) {
      scrollbackState = 'idle';
      scrollbackAskedAt = null;
    }
  });

  function jumpToLatest() {
    windowStart = Math.max(0, messageGroups.length - INITIAL_RENDER_GROUPS);
    tick().then(() => requestAnimationFrame(() => scrollToBottom()));
    isNearBottom = true;
  }

  /** Scrolls to a HELD message and outlines it; false when the message is not in the list. */
  async function navigateToMessage(messageId: string): Promise<boolean> {
    const targetIndex = messageGroups.findIndex(
      (group) => isMessageGroupRow(group) && group.message.id === messageId
    );
    if (targetIndex === -1) {
      onNavigateToMessage?.(messageId);
      return false;
    }

    if (targetIndex < renderWindow.start || targetIndex >= renderWindow.end) {
      windowStart = Math.max(0, targetIndex - Math.floor(NAVIGATE_CONTEXT_GROUPS / 2));
      await tick();
    }

    const targetElement = document.getElementById(`msg-${messageId}`);
    if (targetElement && chatContainer) {
      Log.d('chat.jumpToMessage', `${messageId.slice(0, 8)} at group ${targetIndex}`);
      // The reader asked for this row: the move away from the end is theirs (`measureScroll`).
      readerInput?.declare();
      // Instant, never smooth: see `scrollMessageIntoList` for the anchor write that cancelled it.
      scrollMessageIntoList(chatContainer, targetElement);
      // The outline follows the BUBBLE's own corners, never the row (header, quote chip and
      // reactions would be boxed in a rectangle). A row with no bubble - a system notice, a channel
      // invite card - is its own shape, so it carries the outline itself.
      const outlined =
        targetElement.querySelector<HTMLElement>('[data-message-bubble]') ?? targetElement;
      outlined.classList.add('chat-message-jump-highlight');
      setTimeout(() => {
        outlined.classList.remove('chat-message-jump-highlight');
      }, 1800);
      return true;
    }
    return false;
  }

  /** The text the user reads for a stored content: what a search matches against. */
  function searchPreview(content: string): string {
    return getPreviewText(parseEnvelope(content));
  }

  /** The preview text of a content, the raw content when it is not an envelope. */
  function readableText(content: string): string {
    try {
      return searchPreview(content);
    } catch {
      return content;
    }
  }

  /** Filters the in-memory loaded messages (fallback / channels). */
  function inMemoryMatches(q: string): string[] {
    if (!chatView) return [];
    return chatView.conversation.messages
      .filter((m) => isSearchHit(m, q, searchPreview))
      .map((m) => m.id);
  }

  async function refreshSearchMatches() {
    const q = foldForSearch(searchQuery.trim());
    if (!chatView || q.length < 2) {
      searchMatches = [];
      activeSearchIndex = -1;
      searchLimitedToLoaded = false;
      return;
    }
    const seq = ++searchSeq;
    const convId = chatView.conversation.id;

    // Full-history search via the local store (DMs/groups); null falls back to in-memory
    // (channels, whose messages aren't persisted locally).
    let ids: string[] | null = null;
    if (onSearchAll) {
      try {
        ids = await onSearchAll(convId, q);
      } catch (e: unknown) {
        // `null` is also how a channel says "nothing is persisted locally, use the loaded
        // window", so the two land on the same fallback and the user is told the same thing.
        // Only this line separates a search that COULD NOT RUN from one that had nothing to run
        // over - and without it a report of "search finds nothing" leaves no trace at all.
        console.warn(
          `[ChatArea] full-history search FAILED for ${convId.slice(0, 8)}… - falling back to the ${chatView?.conversation.messages.length ?? 0} loaded message(s): ${String(e).slice(0, 200)}`
        );
        ids = null;
      }
    }
    if (seq !== searchSeq) return; // a newer query superseded this one

    if (ids === null) {
      // NEWEST FIRST: match 1 is the one nearest the bottom, as Messenger and WhatsApp land.
      searchMatches = inMemoryMatches(q).reverse();
      searchLimitedToLoaded = isChannel;
    } else {
      searchMatches = [...ids].reverse();
      searchLimitedToLoaded = false;
    }
    activeSearchIndex = searchMatches.length > 0 ? 0 : -1;
    // The list for THIS term is now known (a superseded one returned above): take the reader to
    // the match the counter calls 1, paging older history in exactly as the arrows do.
    if (activeSearchIndex === 0) {
      Log.d(
        'chat.search',
        `term settled: ${searchMatches.length} match(es), jumping to 1 (the newest)`
      );
      await navigateToMessageEnsureLoaded(searchMatches[0]);
    }
  }

  /** The newest jump from outside the thread: an older one still paging stops at its next page. */
  let outsideJumpSeq = 0;
  /** The jump in flight, by message: a second tap on the same item joins it instead of paging again. */
  let outsideJump: { messageId: string; conversationId: string; run: Promise<boolean> } | null =
    null;

  /**
   * Scrolls to a message, first paging older history into memory if it isn't loaded yet. The loop
   * ends by a proof, never a page count: the caller knows the message is stored, so the pages reach
   * it, and `hasMore` false (the store is exhausted) ends it anyway. `isCurrent` lets a newer jump
   * retire this one.
   */
  async function navigateToMessageEnsureLoaded(
    messageId: string,
    isCurrent: () => boolean = () => true
  ): Promise<boolean> {
    // The loop awaits network pages: the reader may open another conversation meanwhile, and the
    // pages (and the scroll) must not keep running against the one that replaced it.
    const startedIn = conversation?.id;
    let attempts = 0;
    while (
      onLoadOlderMessages &&
      !(chatView?.conversation.messages.some((m) => m.id === messageId) ?? false)
    ) {
      const hasMore = await onLoadOlderMessages();
      attempts++;
      await tick();
      if (conversation?.id !== startedIn) {
        Log.d(
          'chat.jumpToMessage',
          `stopped paging: the open conversation changed (${attempts} page(s))`
        );
        return false;
      }
      if (!isCurrent()) {
        Log.d('chat.jumpToMessage', `stopped paging: a newer jump replaced this one (${attempts})`);
        return false;
      }
      if (!hasMore) break;
    }
    if (conversation?.id !== startedIn || !isCurrent()) return false;
    return navigateToMessage(messageId);
  }

  /**
   * THE ONE ENTRY FOR "TAKE ME TO THAT MESSAGE" FROM OUTSIDE THE THREAD (the attachments tab): the
   * same paging-then-scroll-then-outline path a search hit takes, never a second one.
   *
   * 1. ONE STORE READ FIRST (`onMessageStored`): a message the store no longer holds (deleted) is told
   *    to the reader at once - toast plus a warning line - with no paging at all.
   * 2. A stored one is reached by the thread's contiguous older-history paging, which stops by proof
   *    (the message is held, or the store is exhausted), not by a page count: a conversation of any
   *    size reaches it. The memory cost is the distance to the message, what scrolling up to it would
   *    cost; a window around it with a newer-side gap is a separate chantier (backlog entry).
   * 3. ONE JUMP IN FLIGHT: a second tap on the same message joins the first, a tap on another
   *    message retires the first at its next page. No parallel loops.
   *
   * Resolves true when the row was reached.
   */
  export function jumpToMessage(messageId: string): Promise<boolean> {
    const convId = conversation?.id;
    if (
      outsideJump &&
      outsideJump.messageId === messageId &&
      outsideJump.conversationId === convId
    ) {
      Log.d('chat.jumpToMessage', `${messageId.slice(0, 8)} joins the jump already running`);
      return outsideJump.run;
    }
    const seq = ++outsideJumpSeq;
    Log.d('chat.jumpToMessage', `asked from outside the thread: ${messageId.slice(0, 8)}`);
    const run = runOutsideJump(messageId, convId, seq).finally(() => {
      if (outsideJump?.run === run) outsideJump = null;
    });
    outsideJump = { messageId, conversationId: convId ?? '', run };
    return run;
  }

  async function runOutsideJump(
    messageId: string,
    convId: string | undefined,
    seq: number
  ): Promise<boolean> {
    const held = () => chatView?.conversation.messages.some((msg) => msg.id === messageId) ?? false;
    // true / false from the store's own read; null when it could not say (a channel keeps nothing
    // locally, the lookup threw, or no lookup was wired).
    let stored: boolean | null = null;
    if (!held() && convId && onMessageStored) {
      try {
        stored = await onMessageStored(convId, messageId);
      } catch (e: unknown) {
        console.warn(
          `[ChatArea] store lookup of ${messageId.slice(0, 8)} FAILED - paging as if it were stored: ${String(e).slice(0, 200)}`
        );
      }
      if (conversation?.id !== convId || seq !== outsideJumpSeq) return false;
      if (stored === false) {
        Log.w(
          'chat.jumpToMessage',
          `${messageId.slice(0, 8)} is not in the local store: it was deleted or never stored here`
        );
        showToast(m.chat_attachment_message_gone());
        return false;
      }
    }
    const reached = await navigateToMessageEnsureLoaded(messageId, () => seq === outsideJumpSeq);
    // A reader who left meanwhile, or a newer jump, is owed no toast about this one.
    if (reached || conversation?.id !== convId || seq !== outsideJumpSeq) return reached;
    if (held()) {
      Log.w(
        'chat.jumpToMessage',
        `${messageId.slice(0, 8)} is held but its row was not found in the list: no scroll was made`
      );
    } else {
      Log.w(
        'chat.jumpToMessage',
        stored === true
          ? `${messageId.slice(0, 8)} is not reachable though the store holds it: history exhausted without it`
          : `${messageId.slice(0, 8)} is not in the loaded history (the store could not vouch for it: channel, failed lookup or none): treated as gone`
      );
      showToast(m.chat_attachment_message_gone());
    }
    return false;
  }

  /**
   * Opens the bar and focuses its field in the SAME call stack as the tap: `flushSync` mounts the
   * input now, because iOS raises the keyboard only for a focus made inside the user gesture.
   */
  function openSearch() {
    showSearch = true;
    flushSync();
    Log.d('chat.search', `opened, field ${searchInputEl ? 'focused' : 'missing'}`);
    searchInputEl?.focus();
  }

  /** Closes the bar, resets the search and hands the focus back to the magnifier. */
  function closeSearch() {
    showSearch = false;
    searchQuery = '';
    searchMatches = [];
    activeSearchIndex = -1;
    searchLimitedToLoaded = false;
    Log.d('chat.search', 'closed, focus returned to the magnifier');
    chatHeaderRef?.focusSearchToggle();
  }

  function onSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void jumpSearch(e.shiftKey ? 'older' : 'newer');
    }
  }

  /** Steps through the newest-first list: `older` is the up arrow, `newer` the down arrow. */
  async function jumpSearch(direction: 'older' | 'newer') {
    const delta = direction === 'older' ? 1 : -1;
    if (searchMatches.length === 0) return;
    const next = (activeSearchIndex + delta + searchMatches.length) % searchMatches.length;
    activeSearchIndex = next;
    await navigateToMessageEnsureLoaded(searchMatches[next]);
  }

  /**
   * EDITING A MESSAGE HAPPENS IN THE COMPOSER, NOT IN THE BUBBLE (user, 2026-10-02) - see
   * `createEditSession`, which keeps the draft the edit replaced and gives it back.
   */
  const editSession = createEditSession({
    getText: () => messageText,
    setText: (text) => onMessageChange(text),
    bindDraftWriter: () => bindDraftWriter(),
    conversationKey: () => draftKey,
    save: (messageId, text) => onEdit?.(messageId, text),
  });

  // An edit belongs to ONE conversation: on a switch the session gives its saved draft back to the
  // conversation that was left, so the edited message's text never stays there as a draft.
  // The id goes through a $derived on purpose: an effect reading `conversation?.id` depends on the
  // `conversation` OBJECT, which the parent replaces on every incoming message (same id, new
  // object) - that re-ran the reset and dropped the banner. A derived is compared by value, so
  // the effect below fires only when the id really changes.
  const conversationId = $derived(conversation?.id ?? null);
  $effect(() => {
    void conversationId;
    untrack(() => editSession.reset());
  });
  // THE READER'S POSITION IS RE-MEASURED WHEN THE THREAD CHANGES, NOT ONLY ON SCROLL: a row deleted,
  // a list reloaded or a local id swapped for the server's moves rows under a reader who never
  // scrolled, and a conversation switch must not carry the last thread's anchor into the next.
  let anchorConversationId: string | null = null;
  let anchorLoggedMissing = false;
  /**
   * Re-measures the reader's position and ONLY THEN judges it: the anchor is an id, and the id of a
   * row that was swapped (a local id for the server's) or deleted is gone until the measure lands.
   * The old warning ran on the SAME tick as the thread change - before the measure it says is
   * missing - so it accused every swap (owner's log, 2026-11-22, 3 lines) while the pill kept
   * counting correctly from the nearest row. It now fires only if the id is STILL gone after the
   * re-measure, which means the measure itself failed to find a row.
   */
  function remeasureAnchor() {
    void tick().then(() =>
      requestAnimationFrame(() => {
        lastVisibleAnchor = measureLastVisibleAnchor();
        const resolved = resolveAnchor(
          messageRows.map((msg) => msg.id),
          lastVisibleAnchor
        );
        if (resolved.exact || anchorLoggedMissing) return;
        anchorLoggedMissing = true;
        console.warn(
          `[ChatArea] unread-pill anchor ${lastVisibleAnchor?.id.slice(0, 8)} is not in the thread right after a re-measure - counting from row ${resolved.index}`
        );
      })
    );
  }
  $effect(() => {
    void messageRows;
    void visibleMessageGroups;
    const switched = conversationId !== anchorConversationId;
    untrack(() => {
      if (switched) {
        anchorConversationId = conversationId;
        anchorLoggedMissing = false;
        boxlessLedger.reset();
        lastVisibleAnchor = null;
      }
      if (isNearBottom) return;
      remeasureAnchor();
    });
  });
  // The page holding this composer unmounts on any route change (/chat <-> /communities, a profile
  // link, a notification's landing) while the drafts outlive it in `useMessaging`: an edit left open
  // then would leave the edited message's text as the draft, with no banner, for Send to post twice
  // (review of #2614, 2026-10-27).
  onDestroy(() => editSession.reset('its composer unmounted'));

  $effect(() => {
    const c = conversation;
    const convoKey = c ? entryKeyOf(c) : '';
    const messageCount = c?.messages.length ?? 0;
    const catchupActive = isLoadingHistory || isCatchingUpMessages;

    untrack(() => {
      if (!c) {
        lastConversationKey = '';
        lastMessageCount = 0;
        lastNewestMessageId = undefined;
        catchupWasActive = false;
        return;
      }

      if (catchupWasActive && !catchupActive) {
        switchTime = computeMessageListSwitchTime(c.messages);
      }
      catchupWasActive = catchupActive;

      const hasConversationChanged = convoKey !== lastConversationKey;
      const hasNewMessage = messageCount > lastMessageCount;
      let viewResponse: NewMessageResponse | null = null;

      if (hasConversationChanged) {
        switchTime = computeMessageListSwitchTime(c.messages);
        windowStart = entryWindowStart(messageGroups.length, ENTRY_FIRST_FRAME_GROUPS);
        const entryAnchor = decideEntryAnchor(c);
        restoringEntry = entryAnchor.kind === 'restore';
        hasMoreInDb = !isChannel;
        // The previous conversation's older-history load and scroll offset are not this one's.
        olderLoadToken++;
        isLoadingOlder = false;
        lastMeasuredScrollTop = null;
        lastMeasuredReach = null;
        scrollbackState = 'idle';
        scrollbackAskedAt = null;
        // Hold the list invisible until fillViewportThenPin() lands it at the bottom, so the
        // entry never flashes the top of the conversation before teleporting down.
        entering = true;
        entryWidening = false;
        // A new entry retires the previous one's fill and widen at once, not a tick later.
        entryEpoch++;
        shortFillEpoch = null;
        shortFillStoppedEpoch = null;
        shortFillInFlight = false;
        olderAskedBy = 'reader';
        entryReportOwed = true;
        if (entryAnchor.kind === 'restore') {
          isNearBottom = false;
          tick().then(() => restoreEntryAnchor(entryAnchor));
        } else {
          tick().then(() => fillViewportThenPin());
          isNearBottom = true;
        }
      } else if (hasNewMessage) {
        // WHAT A NEW MESSAGE MAY DO TO THE READER'S POSITION IS ONE DECISION, AND IT IS NOT HERE.
        // `respondToNewMessage` holds it, tested on its own; this branch only carries it out.
        //
        // `repin-entry` is growth while the conversation is still being entered, or while a
        // catch-up runs and the reader has not left the bottom: the initial page for THIS
        // conversation still arriving late - a cold-started app landing here from a notification
        // before local history finished loading, so `hasConversationChanged` fired on a near-empty
        // list and pinned `windowStart` near 0. Left alone, that stale `windowStart` would go on
        // pointing at the same small slice forever; nothing ever advances it forward as the list
        // grows underneath it, only clamps it from going past the end.
        //
        // `follow-bottom` is the ordinary live message. Either way the WINDOW MOVES WITH THE PANE:
        // `scrollToBottom` moves the pane, not the slice, and with the window stopped short of the
        // list it scrolled to the bottom of something that did not contain the message that had
        // just arrived - so the message was, to the reader, simply not delivered.
        // A RESTORE IN FLIGHT IS NOT AN ENTRY TO PIN: a late merge or catch-up lands as `stay`, and the
        // row the reader is put back on is kept by the thread's row anchor.
        //
        // THIS PIN MAY LAND INSIDE THE ARRIVAL'S GLIDE (iPhone 12, 2026-11-25): the growth observer
        // pinned and started it in the mutation's task, a tick earlier. It is still owed - while an
        // older page loads the observer keeps the row and writes nothing - and it is harmless there
        // because `scrollToBottom` pins the LAYOUT end (`pinThreadToEnd`), never the glide's overflow.
        const response: NewMessageResponse = restoringEntry
          ? 'stay'
          : respondToNewMessage({
              entering,
              catchupActive,
              isNearBottom,
              ownMessageAdded: ownMessageAppended(lastNewestMessageId, c.messages.at(-1)),
            });
        viewResponse = response;
        if (response !== 'stay') {
          // A re-pin of the entry never RAISES the start: a window already widened to 60 stays
          // mounted while a late history merge lands, instead of being cut to 20 and widened again.
          const entryStart = entryWindowStart(
            messageGroups.length,
            response === 'repin-entry' ? ENTRY_FIRST_FRAME_GROUPS : INITIAL_RENDER_GROUPS
          );
          windowStart =
            response === 'repin-entry' ? Math.min(renderWindow.start, entryStart) : entryStart;
          if (response === 'repin-entry') tick().then(() => fillViewportThenPin());
          else tick().then(() => scrollToBottom('new-message'));
        }
      }

      // The pane's side of the `[ADD_MSG] ... selected=` pair: one line per change of the
      // displayed count, never per effect run, and none for a switch (another list, not an arrival).
      const viewLine = hasConversationChanged
        ? null
        : chatViewCountLine(c.id, lastMessageCount, messageCount, viewResponse);
      if (viewLine) Log.d('CHAT_VIEW', viewLine);

      lastConversationKey = convoKey;
      lastMessageCount = messageCount;
      lastNewestMessageId = c.messages.at(-1)?.id;
    });
  });

  /**
   * A SEARCH HIT ASKED TO OPEN THIS CONVERSATION AT ONE MESSAGE (universal search,
   * `pendingMessageJump.ts`): once the entry of that conversation is revealed and its window has
   * widened - the entry pins the list to the bottom until then, and a jump made earlier would be
   * undone by it - the list goes to the message through the same path the in-conversation search
   * takes, paging older history into memory first when the message is not held yet. The ask is
   * taken (and so cleared) here, once.
   */
  $effect(() => {
    const id = conversation?.id;
    if (!id || entering || entryWidening || isLoadingHistory) return;
    const messageId = takeMessageJump(id);
    if (!messageId) return;
    untrack(() => {
      Log.d(
        'chat.jumpToMessage',
        `a search hit opens ${id.slice(0, 8)} at ${messageId.slice(0, 8)}`
      );
      void navigateToMessageEnsureLoaded(messageId);
    });
  });

  /**
   * THE ENTRY'S OUTCOME, ONCE, IN THE EXPORTED LOG (owner's Android 1.6.8, 2026-11-09).
   *
   * The owner's log showed every row of a notification-tap open reaching the conversation map, and
   * nothing of where the pane then stood - the count line above is debug, which the in-app log does
   * not record. So one INFO line per entry, written when the entry is revealed AND its catch-up has
   * ended (the history replay's upgrades and withdrawal have landed by then), measured on the next
   * frame so the layout of those last changes is the one read. One line per entry, never per frame:
   * `entryReportOwed` is set by the switch and spent here.
   */
  $effect(() => {
    const settled = !entering && !(isLoadingHistory || isCatchingUpMessages);
    const c = conversation;
    if (!settled || !c) return;
    untrack(() => {
      if (!entryReportOwed) return;
      entryReportOwed = false;
      const epoch = entryEpoch;
      requestAnimationFrame(() => {
        // A switch inside this frame owes its own line; this one would measure the other list.
        if (epoch !== entryEpoch || !chatContainer) return;
        const newest = messageRows.at(-1);
        Log.i(
          'CHAT_VIEW',
          chatViewEntryLine(c.id, {
            pinned: isPinnedToBottom(chatContainer),
            isNearBottom,
            newestVisible: newest !== undefined && measureLastVisibleAnchor()?.id === newest.id,
            rows: c.messages.length,
            fromBottom: Math.round(threadReach(chatContainer) - chatContainer.scrollTop),
          })
        );
      });
    });
  });

  /**
   * THE PANE'S GEOMETRY AT EVERY EDGE THAT CAN MOVE IT WITH NO FINGER ON IT: the page hidden or shown
   * (the home-button return of the iPhone, `1.8.0-alpha.4`), a keyboard transition starting (the
   * viewport resized for it) or coming to rest (after WebKit's reveal). One `[CHAT_VIEW]` line per
   * edge, never per frame (`paneGeometryLine`).
   */
  $effect(() => {
    const el = chatContainer;
    if (!el) return;
    // The transition is the one AT the edge, captured there: a line read a frame later must not claim
    // the state of a later edge (a start printed after its own rest).
    const report = (
      edge: string,
      at = { transition: keyboardTransitionCount(), moving: keyboardTransitionMoving() }
    ) => {
      const c = conversation;
      if (!c) return;
      const keyboard = getKeyboardViewport();
      Log.i(
        'CHAT_VIEW',
        paneGeometryLine(c.id, edge, el, isNearBottom, {
          open: keyboard.isOpen,
          height: keyboard.keyboardHeight,
          transition: at.transition,
          moving: at.moving,
        })
      );
    };
    // A keyboard edge is heard inside the keyboard's own update, before its variables are written: each
    // is read in the frame that lays them out, which also keeps a layout read out of the announcement's
    // task (the Android ride's first frame waits on it). Edges queue in the order they happened, so a
    // start and a rest heard in one task print in that order, both from the laid-out frame.
    const pending: { label: string; transition: number; moving: boolean }[] = [];
    let edgeFrame: number | null = null;
    const flushEdges = () => {
      if (edgeFrame !== null) cancelAnimationFrame(edgeFrame);
      edgeFrame = null;
      for (const edge of pending.splice(0)) untrack(() => report(edge.label, edge));
    };
    const offEdge = onKeyboardTransitionEdge((edge, transition) => {
      pending.push({
        label: `keyboard transition #${transition} ${edge} (its frame)`,
        transition,
        moving: edge === 'starts',
      });
      if (edgeFrame === null) edgeFrame = requestAnimationFrame(flushEdges);
    });
    // A hidden page runs no frame: the visibility edge is read at once, after any edge still queued.
    const onVisibility = () => {
      flushEdges();
      untrack(() => report(`page ${document.visibilityState}`));
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      offEdge();
      if (edgeFrame !== null) cancelAnimationFrame(edgeFrame);
    };
  });

  // The query lives in `viewport.ts`: this file and ChatComposer had the same hand-written one, and
  // it was a pixel wider than the `md:` classes it was meant to mirror.
  $effect(() => {
    _isMobile = isNarrowChatLayout();
    return onViewportChange(NARROW_CHAT_QUERY, (narrow) => {
      _isMobile = narrow;
    });
  });

  // Where the conversation holds a history entry (the overlay layout) - the predicate the swipe
  // must share with the entries, see `onSwipedBack`.
  let overlayLayout = $state(false);
  $effect(() => {
    overlayLayout = isOverlayLayout();
    return onViewportChange(OVERLAY_LAYOUT_QUERY, (overlay) => {
      overlayLayout = overlay;
    });
  });

  $effect(() => {
    // Captured: a prop read in a teardown can re-run a parent derived with stale values and rewire
    // it (frontend/architecture, on teardowns).
    const report = onMessagesScrollEl;
    report?.(chatContainer ?? null);
    return () => report?.(null);
  });

  /**
   * THE PANE FOLLOWS ITS OWN BOTTOM WHEN ANYTHING BELOW THE READER GROWS - and a message count
   * could see none of it.
   *
   * The re-pin above keys on `messageCount`, which is a proxy for "the thread got taller" - and it
   * is the wrong one. A reaction chip appears, a link preview resolves, an image settles into its
   * real aspect: the thread grows and the count does not move, so nothing re-pinned and every row
   * below the change slid DOWN. On the last message that put the reaction under the composer, which
   * is what the user reported on 2026-09-18 (*"mettre une reaction devrait faire monter la
   * discussion, pas la descendre"* - the same request read from the other end).
   *
   * **FOUR TRIGGERS, ONE CLOSURE, ONE QUANTITY** - `observeThreadGrowth`, which holds the wiring
   * and the anchor. The pane can grow from its content (a row added or re-laid out), from a child's
   * box (a medium decoding to its size), from its own box (the soft keyboard, a resize, a panel
   * opening) or from the composer band, whose measured height IS this scroller's `padding-bottom`.
   * All of them ask the same question about the same number - which is why a typing bubble, a
   * wrapping composer and a new message cannot disagree about where the bottom is. That disagreement was the defect (user, 2026-09-22:
   * *"suivre les mouvements de maniere fluide plutot que de cacher involontairement des morceaux de
   * l'interface"*).
   *
   * AN OBSERVER, NOT A TIMER. Every trigger is the change itself, so there is nothing to tune and
   * nothing that fires when nothing happened; `threadGrowthResponse` holds the judgement and is
   * tested on its own. `isNearBottom` is read as it stood BEFORE the growth, which is what it is:
   * nothing recomputes it without a scroll event, and content growing under a stationary reader
   * fires none.
   *
   * `column-reverse` on the scroller would have been the property-level answer and was refused: it
   * inverts `handleScroll`'s `scrollTop < 80` older-messages trigger, the prepend restore in
   * `loadOlderGroups`, the sticky date walk and the toolbar's clipping maths - five mechanisms
   * rewritten to fix one, with no measurement saying the defect needed it.
   */
  $effect(() => {
    const el = chatContainer;
    if (!el) return;
    const hold = trackTouchHold(el);
    const input = trackReaderInput(el, hold);
    threadTouch = hold;
    readerInput = input;
    return () => {
      input.dispose();
      hold.dispose();
      if (threadTouch === hold) threadTouch = null;
      if (readerInput === input) readerInput = null;
    };
  });

  $effect(() => {
    const el = chatContainer;
    if (!el) return;
    return observeThreadGrowth(
      el,
      () => ({
        wasNearBottom: isNearBottom,
        isLoadingOlder,
        isEntering: entering && !restoringEntry,
      }),
      composerBand,
      // The pane's place is the baseline the next scroll measurement compares against: a move the
      // observer made (a pin after a clamp included) is not the reader leaving the bottom.
      placedAt,
      // A glide's end moves nothing and fires no `scroll`: what was measured while the rows were
      // drawn off their place (the flag behind the arrow, the day pill) is re-taken at rest.
      () => {
        Log.d('ChatArea', 'glide ended: the pane is measured at rest');
        measureScroll('glide-end');
      }
    );
  });

  $effect(() => {
    if (!_composerFocused || !chatContainer) return;
    // Taking up the composer is the reader asking for the end: whatever they did on the pane before
    // is over, so a move the keyboard brings is not read as theirs.
    readerInput?.placed();
    untrack(() => {
      tick().then(() => requestAnimationFrame(() => scrollToBottom()));
    });
  });

  let keyboardWasOpen = false;
  $effect(() => {
    const kbOpen = getKeyboardViewport().isOpen;
    if (!chatContainer) {
      keyboardWasOpen = kbOpen;
      return;
    }
    const response = keyboardChangeResponse({
      wasOpen: keyboardWasOpen,
      isOpen: kbOpen,
      composerFocused: _composerFocused,
      isNearBottom,
    });
    if (keyboardWasOpen !== kbOpen) {
      // A reader at the bottom is held there by `observeThreadGrowth` in the keyboard's own layout:
      // this effect answers only for one above it (`keyboardChangeResponse`).
      Log.d(
        'ChatArea',
        `keyboard ${kbOpen ? 'opened' : 'closed'}: ${response}${isNearBottom ? ' (the thread observer holds the bottom)' : ''}`
      );
    }
    if (response === 'follow-bottom') {
      tick().then(() => requestAnimationFrame(() => scrollToBottom()));
    }
    keyboardWasOpen = kbOpen;
  });

  /**
   * Re-run the search when the QUERY changes, or when a different conversation is opened.
   *
   * `untrack` is load-bearing, not tidiness. Calling `refreshSearchMatches()` bare inside an effect
   * makes every reactive value it reads synchronously into a dependency of that effect - and it
   * reads `chatView`, hence the conversation itself. The channel branch of the search merges the
   * history it fetched back into that conversation, so the search was its own trigger: search,
   * merge, conversation changes, effect re-runs, search again. SEARCH-4 measured one query in a
   * 1052-message channel firing 4956 requests to `/messages` without ever settling on a result.
   *
   * The conversation's MESSAGES are deliberately not a dependency. A message arriving while the
   * panel is open does not re-run a full-history search: that would re-fetch and re-decrypt the
   * whole channel on every inbound frame, which is the same cost the loop was paying.
   */
  $effect(() => {
    void searchQuery;
    void chatView?.conversation.id;
    untrack(() => void refreshSearchMatches());
  });

  $effect(() => {
    return () => {
      clearStickyDateTimer();
      // A frame scheduled on the way out would measure a container that is being torn down.
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
      scrollFrame = null;
    };
  });

  /** The system Back gesture must not take a reply swipe started on an own bubble (see the module). */
  $effect(() => {
    if (!chatContainer) return;
    return excludeRightEdgeOver(chatContainer);
  });

  /**
   * The phone apps float the chrome over the thread (`usesGlassChrome`); the website keeps it in
   * the flow. Read once: the platform does not change under a running app.
   */
  const glassChrome = usesGlassChrome();
  /** The thread panel, where the chrome's height is published for its descendants' CSS. */
  let threadPanel: HTMLElement | undefined = $state();
  /** Header, search, polls and pinned - the layer that floats over the thread on a phone. */
  let chromeSlot: HTMLDivElement | undefined = $state();

  // `--chat-header-height`: what the floating chrome covers, re-measured as it grows (the search bar
  // sliding in, a poll strip appearing). Read by `.chat-messages-scroll` and `.chat-thread-banners`.
  $effect(() => {
    const slot = chromeSlot;
    const panel = threadPanel;
    if (!slot || !panel) return;
    // `--chat-chrome-bottom` goes on the ROOT, because the toast layer is a sibling of the whole
    // app and cannot inherit from this panel: it is the viewport Y where the chrome ends, so a
    // phone toast sits below the header whatever its height (safe area included, no constant).
    const root = document.documentElement;
    const publish = () => {
      const box = slot.getBoundingClientRect();
      panel.style.setProperty('--chat-header-height', `${box.height}px`);
      root.style.setProperty('--chat-chrome-bottom', `${box.bottom}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(slot);
    return () => {
      observer.disconnect();
      panel.style.removeProperty('--chat-header-height');
      root.style.removeProperty('--chat-chrome-bottom');
    };
  });

  /**
   * THE EDGE SWIPE IS A BACK, so it closes what is ON TOP: the composer's "+" menu, a sheet, the side
   * panel - and the conversation only when nothing is open over it (on a phone it holds an entry of
   * its own, so the stack closes it exactly as Android's Back does). Calling `onBack` directly closed
   * the conversation from under an open menu with ONE swipe (iPhone 12, v1.2.9-alpha.2, 2 of 2).
   * Outside the overlay layout (a touch screen of 1280 px and more: the conversation sits beside
   * its list and holds NO entry) the swipe is the conversation's own `onBack`, never the stack's:
   * the stack's top there is something else (a community admin panel), and the swipe closed it
   * instead of the conversation. One predicate for the swipe and the entries.
   */
  function onSwipedBack() {
    const arm = gestureArm;
    gestureArm = null;
    // No arm: a second commit of a spent gesture - it closes nothing, wherever it runs.
    if (overlayLayout ? backHistoryOverlayFromGesture(arm) : !arm) return;
    onBack?.();
  }
  /**
   * The stack's top when the swipe's finger came down: ONE swipe closes at most that overlay. With
   * the "+" menu open, a swipe closed the menu AND the conversation under it on the iPhone 12
   * (v1.2.9-alpha.3, 3 of 3) - the menu was gone by the commit, and the commit closed what was left.
   */
  let gestureArm: HistoryGestureArm | null = null;
</script>

<section
  bind:this={threadPanel}
  class="chat-thread-panel {glassChrome
    ? 'chat-glass-chrome'
    : ''} relative flex min-h-0 min-w-0 flex-1 flex-col bg-transparent {isHidden
    ? 'hidden md:flex'
    : ''}"
  {@attach fromAction(swipeBack, () => ({
    onBack: onSwipedBack,
    onArm: () => (gestureArm = armHistoryOverlayGesture()),
    enabled: _isMobile && !!onBack,
  }))}
>
  {#if chatView}
    <!--
      THE CHROME ABOVE THE THREAD - header, search, polls, pinned - IN ONE LAYER THAT FLOATS OVER THE
      MESSAGES IN THE PHONE APPS (`chat-glass-chrome`), so the thread scrolls under the header's glass (user, 2026-09-30: "only
      static ui element, that are apart from content, should be liquid glass"). Its height is
      published as `--chat-header-height`, which the list and the banner column (day pill included) reserve, the way
      the composer publishes `--chat-composer-height` at the bottom. In the flow on a desktop.
    -->
    <div bind:this={chromeSlot} class="chat-chrome-slot" inert={localPreview}>
      <ChatHeader
        contactName={chatView?.contactName ?? ''}
        groupId={chatView?.conversation.id ?? ''}
        displayName={chatView?.displayName ?? ''}
        unnamedGroup={chatView?.unnamedGroup ?? false}
        isReady={chatView?.isReady ?? false}
        {isChannel}
        isGroupConversation={chatView?.isGroup ?? false}
        isSelfConversation={chatView?.isSelf ?? false}
        {imageMediaId}
        {onInviteMembers}
        {onBack}
        {onOpenSettings}
        {groupMembers}
        {pendingInvites}
        {currentUserId}
        {onGroupRename}
        {onGroupSetImage}
        {onGroupDelete}
        {onDeleteSelfConversation}
        {onGroupLeave}
        {onGroupRemoveMember}
        {onStartAudioCall}
        {onStartVideoCall}
        {onOpenMembers}
        {membersActive}
        bind:this={chatHeaderRef}
        onToggleSearch={() => (showSearch ? closeSearch() : openSearch())}
        searchActive={showSearch}
        {onOpenMedia}
      />

      <!-- A group call that goes on after its ring: the way in. Only where this build can place a group call (`onStartAudioCall`), and for a group conversation. -->
      {#if onStartAudioCall && chatView?.isGroup}
        <OngoingCallBar groupId={chatView.conversation.id} />
      {/if}

      {#if showSearch}
        <div class="px-3 pt-2 pb-0.5 md:px-6" transition:slide={{ duration: 180 }}>
          <div class="chat-search-panel">
            <div class="chat-search-input-wrap">
              <Search size={15} class="opacity-60" />
              <Input
                type="text"
                quiet
                density="compact"
                bind:el={searchInputEl}
                value={searchQuery}
                onkeydown={onSearchKeydown}
                oninput={(e) => (searchQuery = e.currentTarget.value)}
                placeholder={m.chat_search_in_conversation_placeholder()}
                class="min-w-0 flex-1"
                inputClass="chat-search-input"
              />
              {#if searchQuery}
                <Button
                  variant="bare"
                  type="button"
                  onclick={() => {
                    searchQuery = '';
                    searchMatches = [];
                    activeSearchIndex = -1;
                    searchLimitedToLoaded = false;
                  }}
                  class="ui-icon-button chat-search-action"
                  aria-label={m.chat_clear_search_label()}
                >
                  <X size={15} />
                </Button>
              {/if}
            </div>
            <div class="chat-search-nav">
              <span class="chat-search-count">
                {searchMatches.length > 0 && activeSearchIndex >= 0
                  ? `${activeSearchIndex + 1}/${searchMatches.length}`
                  : '0/0'}
              </span>
              <Button
                variant="bare"
                type="button"
                onclick={() => void jumpSearch('older')}
                class="ui-icon-button chat-search-action"
                aria-label={m.chat_previous_match_label()}
                disabled={searchMatches.length === 0}
              >
                <ChevronUp size={16} />
              </Button>
              <Button
                variant="bare"
                type="button"
                onclick={() => void jumpSearch('newer')}
                class="ui-icon-button chat-search-action"
                aria-label={m.chat_next_match_label()}
                disabled={searchMatches.length === 0}
              >
                <ChevronDown size={16} />
              </Button>
            </div>
          </div>
          {#if searchLimitedToLoaded && searchQuery.trim().length >= 2}
            <p class="text-text-muted text-2xs px-1 pt-1">
              {m.chat_search_limited_loaded_warning()}
            </p>
          {/if}
        </div>
      {/if}

      {#if activePolls.length > 0}
        <div class="chat-chrome-strip px-3 pt-1 md:px-6">
          <Button
            variant="bare"
            type="button"
            onclick={() => (showPolls = !showPolls)}
            class="chat-chrome-bar border-cn-border text-text-main bg-cn-surface flex w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-left text-sm transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <ChartColumn size={14} class="text-accent-icon shrink-0" />
            <span class="font-semibold">
              {m.chat_active_polls_count({ activePolls: activePolls.length })}
            </span>
            <ChevronDown
              size={15}
              class="ml-auto transition-transform {showPolls ? 'rotate-180' : ''}"
            />
          </Button>
          {#if showPolls}
            <div
              transition:slide={{ duration: 150 }}
              class="chat-chrome-panel border-cn-border mt-1 flex max-h-60 flex-col gap-0.5 overflow-y-auto rounded-xl border bg-(--cn-surface) p-1"
            >
              {#each activePolls as poll (poll.id)}
                <Button
                  variant="bare"
                  type="button"
                  class="text-text-main truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                  onclick={() => {
                    showPolls = false;
                    void navigateToMessageEnsureLoaded(poll.id);
                  }}
                >
                  📊 {poll.question}
                </Button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      {#if pinnedIds.length > 0}
        <div class="chat-chrome-strip px-3 pt-1 md:px-6">
          <Button
            variant="bare"
            type="button"
            onclick={() => (showPinned = !showPinned)}
            class="chat-chrome-bar border-cn-border text-text-main bg-cn-surface flex w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-left text-sm transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Pin size={14} class="text-accent-text shrink-0" />
            <span class="font-semibold">
              {m.chat_pinned_messages_count({ pinnedIds: pinnedIds.length })}
            </span>
            <ChevronDown
              size={15}
              class="ml-auto transition-transform {showPinned ? 'rotate-180' : ''}"
            />
          </Button>
          {#if showPinned}
            <div
              transition:slide={{ duration: 150 }}
              class="chat-chrome-panel border-cn-border mt-1 flex max-h-60 flex-col gap-0.5 overflow-y-auto rounded-xl border bg-(--cn-surface) p-1"
            >
              {#each pinnedIds as pid (pid)}
                <div
                  class="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <Button
                    variant="bare"
                    type="button"
                    class="text-text-main min-w-0 flex-1 truncate text-left text-sm"
                    onclick={() => {
                      showPinned = false;
                      void navigateToMessageEnsureLoaded(pid);
                    }}
                  >
                    <EmojiText text={pinnedPreview(pid) ?? m.chat_pinned_message_default_label()} />
                  </Button>
                  {#if onTogglePin && mayPinMessage(pinStanding)}
                    <Button
                      variant="bare"
                      type="button"
                      onclick={() => onTogglePin?.(pid)}
                      class="ui-icon-button text-text-muted rounded-lg hover:bg-red-500/10 hover:text-red-500"
                      aria-label={m.chat_unpin_label()}
                      title={m.chat_unpin_label()}
                    >
                      <X size={14} />
                    </Button>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- Messages (bottom padding so they scroll under the glass composer) -->
    <div class="relative flex min-h-0 flex-1 flex-col" inert={localPreview}>
      <!-- Sync banners live HERE, not beside the header: `absolute top-0` resolves against the
           nearest positioned ancestor, and the enclosing <section> is the one that also holds
           <ChatHeader> - so anchored there they paint over the avatar and the contact name. -->
      <!-- One column, so two simultaneous banners STACK instead of hiding one another: both were
           `absolute top-0` and the amber one simply covered the sky one. -->
      <div
        bind:this={threadBanners}
        class="chat-thread-banners pointer-events-none absolute inset-x-0 top-0 z-40 flex flex-col"
      >
        {#if isCatchupAnnounced}
          <div
            bind:this={catchupBanner}
            class="chat-pending-pill"
            role="status"
            aria-live="polite"
            aria-busy="true"
          >
            <LoaderCircle
              size={11}
              class="shrink-0 animate-spin"
              strokeWidth={2.5}
              aria-hidden="true"
            />
            {m.chat_mls_sync_in_progress()}
          </div>
        {/if}
        <!--
          AND NOTHING ELSE STACKS HERE. A second banner for "this device has not joined this
          conversation yet" was written on 2026-09-04 and removed the same day, on the product call
          that the reader should see as little of the machinery as possible: that state resolves
          itself (a roster seat with nothing behind it is joined by external commit on the next pass),
          and it is not something a person can act on. The banner above is the exception, and the
          reason it earns its place is that MESSAGES ARRIVING is what the reader is waiting for.
        -->
        <!-- THE DAY PILL IS THE LAST ROW OF THIS COLUMN, NOT A BOX POSITIONED OVER THE PANEL. Absolute
             at `left: 50%` its width could only shrink to the half of the panel right of centre, so
             a long day wrapped onto two left-aligned lines and read as off-centre on a phone; and
             at its own `top` it slid UNDER the catch-up banner above (z-40 over 35). In the column it
             is centred by layout, stacks below any banner, and starts under the header in both the
             floating and the in-flow chrome, because the column already does. -->
        {#if showStickyDate && stickyDateLabel}
          <div class="chat-sticky-date-indicator">{stickyDateLabel}</div>
        {/if}
      </div>

      <div
        bind:this={chatContainer}
        data-keyboard-ride="last-row"
        data-keyboard-leaf
        {@attach fromAction(swipeDownDismissKeyboard)}
        onscroll={handleScroll}
        class="chat-messages-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto px-3 py-3 transition-opacity duration-150 md:px-6 md:py-6 {hideDuringEntry
          ? 'opacity-0'
          : 'opacity-100'}"
      >
        {#if showSkeleton}
          <!-- Loading skeleton - hides per-message pop-in while history replays -->
          <div class="flex animate-pulse flex-col gap-3 px-1 py-4" aria-hidden="true">
            {#each [0.55, 0.8, 0.4, 0.7, 0.5, 0.65, 0.45] as w, i (i)}
              <div class="flex {i % 2 === 0 ? 'justify-end' : 'justify-start'} gap-2">
                {#if i % 2 !== 0}
                  <div
                    class="h-7 w-7 shrink-0 self-end rounded-full bg-black/10 dark:bg-white/10"
                  ></div>
                {/if}
                <div
                  class="h-9 rounded-2xl bg-black/8 dark:bg-white/8"
                  style="width: {Math.round(w * 100)}%; max-width: 22rem;"
                ></div>
              </div>
            {/each}
          </div>
        {:else}
          <!--
            The top of what this device holds. Everything above it, if anything exists, is on a peer
            that retains more - so reaching it is an ask over the network, and the reader is told
            when that ask is running and when nobody could answer it. Silence on success: the
            messages simply appear.
          -->
          {#if olderAskedBy === 'fill'}
            <!-- The entry fill is silent (review of #3545): no spinner, no banner. -->
          {:else if scrollbackState === 'asking'}
            <div
              class="text-muted-foreground flex items-center justify-center gap-2 py-2 text-xs"
              role="status"
              aria-live="polite"
              aria-busy="true"
            >
              <LoaderCircle size={12} class="shrink-0 animate-spin" strokeWidth={2.5} />
              {m.chat_scrollback_loading()}
            </div>
          {:else if scrollbackState === 'no-peer'}
            <div
              class="text-muted-foreground flex items-center justify-center gap-2 px-4 py-2 text-xs"
              role="status"
              aria-live="polite"
            >
              <CloudOff size={12} class="shrink-0" strokeWidth={2.5} />
              {m.chat_scrollback_no_peer()}
            </div>
          {:else if scrollbackState === 'main-tab'}
            <div
              class="text-muted-foreground flex items-center justify-center gap-2 px-4 py-2 text-xs"
              role="status"
              aria-live="polite"
            >
              <CloudOff size={12} class="shrink-0" strokeWidth={2.5} />
              {m.chat_scrollback_main_tab()}
            </div>
          {/if}
          {#if chatView?.isSelf}
            <SelfConversationLossNotice groupId={chatView.conversation.id} />
          {/if}
          <ChatMessageGroups
            {visibleMessageGroups}
            isLoadingOlder={isLoadingOlder && olderAskedBy === 'reader'}
            {messageReactions}
            {currentUserId}
            readWatermarks={conversation?.readWatermarks}
            serverReadWatermarks={conversation?.serverReadWatermarks}
            {seenBy}
            {dmReadAnchor}
            searchQuery={searchQuery.trim()}
            {onReply}
            {onForward}
            {onJoinChannel}
            {onCallBack}
            {offerHistoryTo}
            {onSendHistory}
            onNavigateToMessage={navigateToMessage}
            {onReact}
            {onVotePoll}
            {onClosePoll}
            {onDelete}
            {onDeleteReelEverywhere}
            {onRetrySend}
            {onDiscardSend}
            {onTakeBackSend}
            {canModerate}
            {nicknameScope}
            onBeginEdit={onEdit ? editSession.begin : undefined}
            {onTogglePin}
            {onReelPurged}
            conversationId={conversation?.id}
            {pinStanding}
            {pinnedIds}
            {switchTime}
            isDirect={chatView?.isDirect ?? false}
            isMobile={_isMobile}
          />
        {/if}

        <!-- A new person asking to join this group: its ask is drawn at the end of the thread it is
             about, for any member to answer (`JoinRequestRow`). Empty for every other thread. -->
        {#if conversationId}
          <JoinRequestRow groupId={conversationId} />
        {/if}

        <!-- THE TYPING INDICATOR IS A ROW OF THE THREAD, NOT A BAND OVER IT (user, 2026-09-22).
             Above the composer it appeared and vanished UNDER the conversation, hiding the last
             message each time somebody touched their keyboard. Here it grows the scroller like any
             other row, so the follow observers raise the thread for it and lower it again when it
             goes - the movement the user asked to be able to follow.

             THE WRAPPER IS PERMANENT, and deliberately so. A `role="status"` created at the moment
             it gains text is announced unreliably: assistive technology has to be watching the
             region BEFORE the mutation. It is also the cross-client rig's only hook on this
             indicator - `state.mjs` tests its existence and `archive/type.mjs` reads its
             `innerText` - so the class name is load-bearing beyond this file.

             AND IT CARRIES THE THREAD'S TRAILING SPACE (`pb-4`), because it is ALWAYS the last row.
             That space used to be the message groups' own `pb-4`, which put it ABOVE this row: the
             last message stood 24px clear of the composer and the bubble, once it showed, stood 0px
             clear - flush on the composer's top edge, its avatar on the "+" (user, 2026-10-12).
             Moved here, nothing changes while nobody types (8px gap + 16px = the same 24px) and the
             bubble gets the clearance the last message had. -->
        <div class="chat-typing-indicator pb-4" role="status" aria-live="polite">
          {#if typingUserIds.length > 0}
            <div transition:slide={{ duration: 150, axis: 'y' }} class="pt-1">
              <ChatTypingBubble userIds={typingUserIds} label={typingLabel} />
            </div>
          {/if}
        </div>
      </div>
    </div>

    {#if !isNearBottom}
      <Button
        variant="bare"
        type="button"
        onclick={jumpToLatest}
        class="chat-scroll-bottom-button"
        aria-label={m.chat_scroll_to_bottom_label()}
        title={m.chat_scroll_to_bottom_title()}
      >
        <span class="inline-flex h-full w-full items-center justify-center">
          <ArrowDown size={18} />
        </span>
        {#if unreadBelowCount > 0}
          <span
            class="text-on-accent text-2xs bg-accent shadow-accent/30 pointer-events-none absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1 font-bold shadow-sm"
            aria-hidden="true"
          >
            {unreadBelowCount > 99 ? '99+' : unreadBelowCount}
          </span>
        {/if}
      </Button>
    {/if}

    {#if conversation?.lifecycle === 'removed'}
      <div class="chat-docked-banner">
        <p class="text-center text-sm text-(--color-text-muted)">
          {m.chat_conversation_deleted_message()}
        </p>
        <Button variant="danger-outline" size="compact" onclick={() => onGroupDeleteLocally?.()}>
          {m.chat_delete_locally_button()}
        </Button>
      </div>
    {:else if kindRewriteRefused}
      <div class="chat-docked-banner" role="status" data-kind-rewrite-refused>
        <p class="text-center text-sm text-(--color-text-muted)">
          {m.chat_kind_rewrite_refused()}
        </p>
      </div>
    {:else if unopenableHere}
      <div class="chat-docked-banner" role="status" data-unopenable-here>
        <p class="text-center text-sm text-(--color-text-muted)">
          {m.chat_unopenable_here()}
        </p>
        <div class="flex flex-wrap items-center justify-center gap-2">
          {#if (conversation?.conversationType ?? 'group') === 'group'}
            <Button variant="soft" size="compact" onclick={() => onStartAgainWithSamePeople?.()}>
              {m.chat_unopenable_start_again()}
            </Button>
          {/if}
          <Button variant="secondary" size="compact" onclick={() => onHideUnopenable?.()}>
            {m.chat_unopenable_hide()}
          </Button>
        </div>
      </div>
    {:else if !canWrite}
      <!-- THE PRODUCT SAYS WHY INSTEAD OF OFFERING A CONTROL IT WILL REFUSE. `canWriteToChannel`
           refuses the post server-side, correctly, and until 2026-08-20 that was the whole feature:
           the composer stayed editable, the person typed, and the 403 came back as a red toast
           reading as a broken app rather than as a rule. Same shape as the deleted-conversation
           branch above, and deliberately not a disabled composer - a greyed-out field says "later",
           and this is not later. -->
      <div class="chat-docked-banner">
        <p class="text-center text-sm text-[var(--color-text-muted)]">
          {writePolicyLine(writePolicy)}
        </p>
      </div>
    {:else}
      <!-- THE SEND'S OWN LINE - its refusal, or what it waits for - drawn INSIDE the composer stack
           (`notice`), never floating over the thread: it floated at `bottom: 10rem`, translucent,
           and its text collided with the messages under it (user's screenshot, 2026-10-13). In the
           footer it is counted in `--chat-composer-height`, so the thread makes room for it. -->
      {#snippet sendNotice()}
        {#if sendError}
          <div class="chat-send-notice" role="alert">
            <TriangleAlert size={16} class="shrink-0" />
            <span>{sendError}</span>
          </div>
        {:else if heldNotice}
          <div class="chat-send-notice is-pending" role="status">
            <LoaderCircle size={16} class="shrink-0 animate-spin" />
            <span>{heldNotice}</span>
          </div>
        {:else if askedAsANewPerson}
          <div class="chat-send-notice is-pending" role="status" data-new-person-ask-notice>
            <LoaderCircle size={16} class="shrink-0 animate-spin" />
            <span>{m.chat_asked_as_new_person_notice()}</span>
          </div>
        {:else if waitingToBeAdded}
          <div class="chat-send-notice is-pending" role="status" data-own-device-key>
            <LoaderCircle size={16} class="shrink-0 animate-spin" />
            <span>{m.chat_waiting_own_device()}</span>
          </div>
        {:else if waitingForAMember}
          <div class="chat-send-notice is-pending" role="status" data-awaiting-admission-notice>
            <LoaderCircle size={16} class="shrink-0 animate-spin" />
            <span>{m.chat_awaiting_admission_notice()}</span>
          </div>
        {/if}
      {/snippet}
      <div
        bind:this={composerBand}
        class={[
          'pointer-events-none absolute inset-x-0 bottom-0 z-20',
          composerLocked && 'opacity-60',
        ]}
        inert={composerLocked}
        data-composer-locked={composerLocked || undefined}
      >
        <!-- NOT LOCKED DURING A DRAIN. `interactionLocked={isCatchingUpMessages}` used to sit on
             <ChatComposer> below - a fourth, undocumented reader of a flag whose three real guards
             are named elsewhere. It had no protocol justification in either venue: a CHANNEL send
             shares no key material, no lock and no code path with MLS (AES-GCM epoch key, WebCrypto,
             REST), and a DM send is captured into the durable outbox, whose flusher already awaits
             queue-idle before encrypting - that barrier is the correctness mechanism, not this.
             Inline MEDIA is the one case needing a live group, and it keeps its own guard in
             `handleSendChat`. Raised on `pendingCount > 1`, this closed the composer for two
             reconciliation probes on a server carrying no other traffic. -->
        <ChatComposer
          {messageText}
          {mentionRoster}
          {mentionEveryone}
          {conversationId}
          {onMessageChange}
          {onTyping}
          {onSendGif}
          onCreatePoll={isChannel && onCreatePoll ? () => (showPollComposer = true) : undefined}
          onFocusChange={(focused) => (_composerFocused = focused)}
          {onSend}
          {replyingTo}
          {onCancelReply}
          {nicknameScope}
          editingText={editSession.original}
          editingAllowsEmpty={editSession.emptyAllowed}
          onCancelEdit={editSession.cancel}
          onConfirmEdit={editSession.confirm}
          {onFilesSelected}
          reelMessages
          cameraTarget={
            chatView ? { id: chatView.conversation.id, name: chatView.displayName } : null
          }
          {onSendVoiceNote}
          {attachmentsLocked}
          {pendingFiles}
          {onRemovePendingFile}
          {photoHd}
          {onTogglePhotoHd}
          {videoPreparation}
          notice={
            sendError || heldNotice || waitingToBeAdded || waitingForAMember
              ? sendNotice
              : undefined
          }
        />
      </div>
    {/if}

    {#if isChannel && onCreatePoll}
      <PollComposerModal
        open={showPollComposer}
        onClose={() => (showPollComposer = false)}
        onCreate={onCreatePoll}
      />
    {/if}
  {:else}
    {#if onBack}
      <!-- Safety net: when a conversation ID is selected but its object is null (e.g. load race),
           the back button must still be reachable on mobile or the user is completely stuck. -->
      <header
        class="bg-cn-surface z-20 flex items-center border-b border-black/5 px-3 py-3 md:hidden dark:border-white/10"
      >
        <BackArrow
          variant="bare"
          iconSize={24}
          onclick={onBack}
          label={m.chat_back_label()}
          class="ui-icon-button text-text-muted hover:text-text-main rounded-xl transition-all hover:bg-black/5 active:scale-95 dark:hover:bg-white/10"
        />
      </header>
    {/if}
    <EmptyState
      icon={ShieldCheck}
      title={m.chat_no_conversation_selected_title()}
      description={m.chat_mls_protection_description()}
    />
  {/if}
</section>
