<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { retryMediaOnReconnect } from '$lib/composables/useMediaReconnectRetry.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { CornerDownRight, Building2, Forward, History, Phone } from '@lucide/svelte';
  import GroupAvatar from '$lib/components/shared/GroupAvatar.svelte';
  import { m } from '$lib/paraglide/messages';
  import { MediaService } from '$lib/media';
  import { releaseDecryptedMediaBlobUrl } from '$lib/utils/mediaBlobCache';
  import { elementDistance, shouldAutoLoadMedia } from '$lib/utils/mediaLoadPolicy';
  import { scrollRoot } from '$lib/actions/nearViewport';
  import { createTapDisambiguator, tapBelongsToInnerControl } from '$lib/utils/tapDisambiguator';
  import {
    logMediaFailure,
    mediaFailureCause,
    type MediaFailureCause,
  } from '$lib/utils/mediaErrors';
  import { callRecordDisplayText, parseEnvelope, type NoticeSpec } from '$lib/envelope';
  import { noticeDisplayText, noticeUserIds } from '$lib/utils/chat/noticeText';
  import { deviceAddedLineUser } from '$lib/utils/chat/listPreview';
  import Modal from '../shared/Modal.svelte';
  import MessageEmojiPicker from './MessageEmojiPicker.svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import MessageMediaRenderer from './MessageMediaRenderer.svelte';
  import {
    retryUpload,
    unsentReasonOf,
    uploadViewOf,
    textWaitOf,
    uploadCancelOf,
    type TextWait,
    type UnsentReason,
    type UploadView,
  } from '$lib/utils/chat/uploadProgress.svelte';
  import { isReelMessage } from '$lib/reels/chatReel';
  import ChannelPoll from '../channels/ChannelPoll.svelte';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import { getPollMeta } from '$lib/stores/pollStore.svelte';
  import type { ChannelPollMeta } from '$lib/services/ChannelService';
  import MessageReactions from './MessageReactions.svelte';
  import type { MessageReaction, MessageSendStatus } from '$lib/types';
  import ControlRefusedNotice from './ControlRefusedNotice.svelte';
  import { isOrphanMediaCandidate } from '$lib/utils/chat/orphanMedia';
  import {
    isOutboxEntryQueued,
    outboxReelTakeReachOf,
    storedUnsentReasonOf,
  } from '$lib/utils/chat/outbox';
  import { reelEverywhereActOf } from '$lib/reels/chatReelTake';
  import Button from '../ui/Button.svelte';
  import {
    isOutboxEnqueueInflight,
    outboxQueueVersion,
  } from '$lib/utils/chat/outboxActivity.svelte';
  import { activeReactions } from '$lib/utils/chat/messageReactions';
  import type { MessagePickerOrigin } from '$lib/utils/chat/reactionPicker';
  import MessageInfoTooltip from './MessageInfoTooltip.svelte';
  import MessageReplyQuote from './MessageReplyQuote.svelte';
  import { forwardedCaption } from '$lib/utils/chat/forwardedCaption';
  import type { QuotedVisual } from '$lib/utils/chat/quotedMedia';
  import MessageTextBody from './MessageTextBody.svelte';
  import MessageMetadata from './MessageMetadata.svelte';
  import MessageBubbleToolbar from './MessageBubbleToolbar.svelte';
  import { phoneViewport } from '$lib/stores/phoneViewport.svelte';
  import MessageMobileActions from './MessageMobileActions.svelte';
  import { canShareOut, runShareOut, shareMediaOut, shareTextOut } from '$lib/sharing/shareOut';
  import { copyText } from '$lib/utils/clipboard';
  import { showToast } from '$lib/stores/toast.svelte';
  import { clickOutside } from '$lib/actions/clickOutside';
  import { settings } from '$lib/stores/settingsStore.svelte';
  import { onDestroy, untrack } from 'svelte';
  import {
    getUserDisplayNameSync,
    getUserFirstNameSync,
    peekUserDisplayName,
    resolveUserDisplayName,
  } from '$lib/utils/users/displayName';
  import {
    splitTextWithLinks,
    extractFirstUrl,
    getBubbleShapeClass,
    stackedQuotePosition,
    isPictureQuote,
    isGifUrl,
  } from '$lib/utils/chat/messageDisplay';
  import { isEmojiOnlyText } from '$lib/utils/emoji';
  import { Log } from '$lib/utils/Log';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { isPhotoRef } from '$lib/utils/portablePicture';
  import { stackFolder, type MediaBatchStack } from '$lib/utils/chat/mediaBatchGrouping';
  import {
    canStartReplySwipe,
    createReplySwipeGesture,
    replySwipeDragOffset,
    replySwipeArmed,
    replySwipeProgress,
    shouldTriggerReplySwipe,
    updateReplySwipeGesture,
    type ReplySwipeGestureState,
  } from '$lib/utils/messageSwipeReply';
  import { hasActiveTextSelection } from '$lib/utils/textSelection';
  import { isCoarsePointerDevice, onCoarsePointerChange } from '$lib/utils/pointerDevice';
  import { claimTouchMove } from '$lib/utils/touchClaim';

  interface Props {
    /** The conversation's nickname scope ("Modifier les pseudos"): names drawn here are read in it. */
    nicknameScope?: string | null;
    /** Unique identifier of the message, used as the DOM anchor for scroll navigation. */
    messageId: string;
    /** User ID of the message author, used to resolve display names and profile links. */
    senderId: string;
    /** Raw encrypted/serialised envelope content of the message. */
    content: string;
    /** Send time of the message. */
    timestamp: Date;
    /** Last edit time, shown in the info tooltip when isEdited is true. */
    editedAt?: Date;
    /** When true, renders the amber bubble variant and enables edit/delete controls. */
    isOwn: boolean;
    /** When true, renders the message as a system notification pill instead of a bubble. */
    isSystem?: boolean;
    /** The message this bubble is replying to, shown as a quote above the content. */
    replyTo?: {
      id: string;
      senderId: string;
      content: string;
    };
    /** The quoted photo or video when the thread holds the original (`quotedVisualMedia`). */
    replyToMedia?: QuotedVisual | null;
    /** The quoted message is deleted now: the quote shows the placeholder, not its snapshot. */
    replyToDeleted?: boolean;
    /** Emoji reactions attached to this message. */
    reactions?: MessageReaction[];
    /** User IDs who have read the message, shown in the info tooltip. */
    readBy?: string[];
    /** When true, shows send status on the last own message. */
    isLastOwn?: boolean;
    /** When true, shows the read receipt below this message. */
    isReadReceiptAnchor?: boolean;
    /** When true, shows an "(modifié)" label. */
    isEdited?: boolean;
    /** When true, marks a restored message nothing proves the author of (see `MessageMetadata`). */
    restoredUnverified?: boolean;
    /** When true, renders the content as struck-through italic and hides action buttons. */
    isDeleted?: boolean;
    /** True when the sender's name is drawn right above this bubble, so the reply caption omits it. */
    senderHeaderShown?: boolean;
    /** Controls which corners of the bubble are rounded based on adjacent messages. */
    groupPosition?: 'single' | 'start' | 'middle' | 'end';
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
    /** Called when the user triggers the reply action. */
    onReply?: (messageId: string) => void;
    /**
     * The stack this message leads: the messages of one multi-media send, drawn as ONE item with this
     * one in front (`collapseMediaBatches`). Reactions, replies and every action stay this
     * message's own; the other members are not rows.
     */
    mediaStack?: MediaBatchStack;
    /** The emojis the viewer's user put on any member of the send: highlights the viewer's bar. */
    stackMine?: string[];
    /** Called when the user triggers the forward action. */
    onForward?: (messageId: string) => void;
    /** Called when the user clicks a quoted reply to scroll to the original message. */
    onNavigateToMessage?: (messageId: string) => void;
    /** Called when the user selects an emoji reaction. */
    onReact?: (messageId: string, emoji: string) => void;
    /** Called when the user votes on a poll message (channels only). */
    onVotePoll?: (messageId: string, optionIds: string[]) => void;
    /** Called when the poll's author or a moderator (`canModerate`) closes it early (channels only). */
    onClosePoll?: (messageId: string) => void;
    /** Called when the user confirms message deletion. */
    onDelete?: (messageId: string) => void;
    /**
     * The delete of THIS message alone, never a stack's: what cancelling its own upload falls back to.
     * On a stack row `onDelete` deletes every member, which a cancel must never do.
     */
    onDeleteOne?: (messageId: string) => void;
    /**
     * "Annuler partout" / "Supprimer partout" on the sender's own chat reel (reels-in-chat 15.2,
     * 15.7): ends every message its take was queued as. Offered in the delete confirmation only when
     * this device's outbox says the take names two messages or more. Omit to never offer it.
     */
    onDeleteReelEverywhere?: (messageId: string) => void;
    /**
     * Whether the viewer holds `channel.moderate` in this conversation's community, letting
     * them delete other members' messages. False everywhere else (DMs, groups, plain members).
     */
    canModerate?: boolean;
    /** Whether this message is currently pinned in the conversation. */
    pinned?: boolean;
    /** Called to toggle this message's pinned state. Omit to hide the pin action. */
    onTogglePin?: (messageId: string) => void;
    /** When this device met this reel message's `410` (`ChatMessage.mediaPurgedAt`), RC-6. */
    reelPurgedAt?: number;
    /** The reel viewer met this message's `410` at `atMs`: record it on the local row (RC-6). */
    onReelPurged?: (messageId: string, atMs: number, conversationId: string) => void;
    /** The conversation this row is drawn in: the reel viewer keeps it when it opens (RC-6). */
    conversationId?: string;
    /** See `MessageInlineText`'s `everyoneHonoured`: false for a salon row the server did not vouch `@tous` for. */
    everyoneHonoured?: boolean;
    /**
     * Called when the user chooses "edit" on their own text message, with its current text. The
     * edit itself happens in the conversation's composer (user, 2026-10-02: *"modification des
     * messages -> pas dans la bulle, dans le composer de message classique"*), so the bubble only
     * announces it. Omit to hide the edit action.
     */
    onBeginEdit?: (messageId: string, text: string, captionOnly?: boolean) => void;
    /** ID of the authenticated user, used to highlight own reactions and gate edit/delete. */
    currentUserId?: string;
    /** When true, applies the rise-in entrance animation to the bubble. */
    shouldAnimate?: boolean;
    /** When true, pulses a ring around the bubble to highlight it as the search result. */
    isHighlighted?: boolean;
    /** Active search term for in-message text highlighting. */
    searchTerm?: string;
    /** Delivery status of an outbound message; controls the status indicator icon. */
    status?: MessageSendStatus;
    /** When true, enables mobile-specific interactions: long press toolbar, double-tap heart. */
    isMobile?: boolean;
    /** Re-sends this message after a failed send; shown on the `error` status. */
    onRetry?: () => void;
    /** Gives this failed message up; shown beside `onRetry`. */
    onDiscard?: () => void;
    /** Puts this unconfirmed message back in the composer. */
    onRestore?: () => void;
  }

  let {
    messageId,
    senderId,
    content,
    timestamp,
    editedAt,
    isOwn,
    isSystem = false,
    replyTo,
    replyToMedia = null,
    replyToDeleted = false,
    reactions = [],
    readBy = [],
    isLastOwn = false,
    isReadReceiptAnchor = false,
    isEdited = false,
    restoredUnverified = false,
    isDeleted = false,
    groupPosition = 'single',
    senderHeaderShown = false,
    onJoinChannel,
    onCallBack,
    offerHistoryTo,
    onSendHistory,
    onReply,
    mediaStack,
    stackMine,
    onForward,
    onNavigateToMessage,
    onReact,
    onVotePoll,
    onClosePoll,
    onDelete,
    onDeleteOne,
    onDeleteReelEverywhere,
    canModerate = false,
    onBeginEdit,
    pinned = false,
    onTogglePin,
    reelPurgedAt,
    onReelPurged,
    conversationId,
    everyoneHonoured = true,
    currentUserId = '',
    shouldAnimate = false,
    isHighlighted = false,
    searchTerm = '',
    status,
    isMobile = false,
    onRetry,
    onDiscard,
    onRestore,
    nicknameScope = null,
  }: Props = $props();

  let bubbleAnchor = $state<HTMLElement | null>(null);
  /**
   * WHICH CONTROL OPENED THE FULL PICKER - the panel cannot tell, and it needs to know.
   *
   * This is the open/closed state as well: `null` is closed, and there is no way to spell "open,
   * from nowhere". Two openers set it, and each names itself; the reasoning is in
   * `$lib/utils/chat/reactionPicker`.
   */
  let emojiPickerOrigin = $state<MessagePickerOrigin>(null);
  const showEmojiPicker = $derived(emojiPickerOrigin !== null);
  /**
   * The picker the long-press sheet hands over to holds a history entry of its own, as the sheet
   * does: on a phone the system Back closes the picker, not the conversation under it. The hover
   * toolbar's picker is a desktop popover and is left out.
   */
  const emojiPickerHistory = bindHistoryOverlay(
    () => emojiPickerOrigin === 'sheet',
    () => (emojiPickerOrigin = null)
  );
  let showInfo = $state(false);
  let showMobileActions = $state(false);
  let showDeleteModal = $state(false);
  /**
   * THE FOUR CLOSED OVERLAYS ARE MOUNTED ON THE FIRST INTENT, NOT WITH THE BUBBLE.
   *
   * The picker, the info panel, the actions sheet and the delete confirmation draw nothing while
   * closed, yet each bubble paid their setup at mount - effects, a history binding, a storage read -
   * about 0.3 ms a bubble at x4, inside every salon open (community-open-budget, "Per-bubble and
   * per-day work"). They are mounted on the bubble's first `pointerdown` or `focusin` instead: every
   * opener (a tap, a hold, a right-click, a toolbar button, a key on the focused bubble) starts with
   * one, in an EARLIER event, so the overlay exists closed before it opens and its local intro still
   * plays - a transition plays only when its own `{#if}` is created after its parent is mounted.
   * Mounting it in the same flush as the open would draw it with no intro, which is why the open
   * states are in `overlaysMounted` only as a guarantee: an open with no intent before it (an
   * assistive click, a test) still draws its overlay. Once armed, a bubble keeps them for its life.
   */
  let overlaysArmed = $state(false);
  const overlaysMounted = $derived(
    overlaysArmed || showEmojiPicker || showInfo || showMobileActions || showDeleteModal
  );
  function armOverlays() {
    if (!overlaysArmed) overlaysArmed = true;
  }
  /**
   * The "everywhere" act the delete confirmation offers beside the plain delete (15.2, 15.7), asked
   * of the outbox when the confirmation OPENS - an event, never polled - for my own reel message
   * only. `null` (nothing offered) until it answers, and for a take naming one message.
   */
  let everywhereAct = $state<'cancel-all' | 'delete-everywhere' | null>(null);
  let everywhereCount = $state(0);
  /** The confirm was pressed: a second tap during the outro ends nothing (`handleDeleteReelEverywhere` guards a run too). */
  let everywherePressed = $state(false);
  $effect(() => {
    if (showDeleteModal) everywherePressed = false;
  });
  $effect(() => {
    if (!showDeleteModal || !isOwn || !isReelMessageRow || !onDeleteReelEverywhere) {
      everywhereAct = null;
      return;
    }
    let stale = false;
    void outboxReelTakeReachOf(messageId).then((reach) => {
      if (stale) return;
      everywhereAct = reelEverywhereActOf(reach);
      everywhereCount = reach ? reach.queued.length + reach.standing.length : 0;
      Log.d(
        'MESSAGE',
        `delete of reel ${messageId.slice(0, 8)}: ${everywhereAct ?? 'no everywhere act'} (${everywhereCount} message(s) of its take here)`
      );
    });
    return () => {
      stale = true;
    };
  });
  let blobUrl = $state<string | null>(null);
  /**
   * Why the attachment could not be shown, typed at the throw. It replaced two booleans that could
   * disagree: a purge set `mediaPurgedByRetention` and left `loadError` false, and every branch of
   * the renderer tested `loadError` first - so a purged photo or video pulsed as a skeleton forever.
   */
  let mediaFailure = $state<MediaFailureCause | null>(null);
  /** Bumped by the renderer's "Reessayer": the download effect reads it and runs again. */
  let mediaAttempt = $state(0);
  // WAS `let supportsHover = $state(true)` - and NOTHING EVER WROTE TO IT, so `canSwipeReply` said
  // no on every device from 2026-03-26 to 2026-09-20. `isCoarsePointerDevice()` is the predicate
  // this repo already owns for exactly this question, and it is READ here rather than assumed.
  let coarsePointer = $state(isCoarsePointerDevice());
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerStartX = $state(0);
  let pointerStartY = $state(0);
  let swipeHandled = $state(false);
  let replyGesture = $state<ReplySwipeGestureState | null>(null);
  /**
   * The engine took this stroke (a touchmove was uncancelable): it gates the claim AND its log, so
   * the bubble stops claiming and writes ONE line per stroke. Reset at every touch start.
   */
  let replyStrokeLost = false;
  let replyDragPx = $state(0);

  let envelope = $derived(parseEnvelope(content));
  let effectiveSystem = $derived(isSystem || envelope.kind === 'system');
  /** A call record whose media never connected: it offers the call again (`onCallBack`). */
  let callNotConnected = $derived(
    envelope.kind === 'system' && envelope.callEvent?.outcome === 'not-connected'
  );
  let channelInvite = $derived(
    envelope.kind === 'system' ? (envelope.channelInvite ?? null) : null
  );
  /**
   * A NOTICE ROW NAMES ITS PEOPLE BY ID AND DRAWS THE NAMES HERE, NEVER FROM A FROZEN SENTENCE.
   * A name unknown when the row was written (a newcomer's profile not yet readable) is fetched by the
   * one display-name resolver (single-flight, cached) and lands in `noticeNames`, which redraws the
   * row. Until EVERY name is known the stored sentence shows (`noticeDisplayText`): the writer drew it
   * with the names it held, so a cold cache never degrades it. The resolver keeps a 404 or a nameless
   * profile as the unknown label for the session, so a row written during that state redraws at the
   * next launch, not before (review of #3232).
   */
  let noticeNames = $state<Record<string, string>>({});
  /**
   * The typed fact this row is worded from: the envelope's own, or a device line's id - its stored
   * sentence is in the writer's language, so the reader words it again. Only a system row's id is
   * read that way: a peer's message naming itself `device-added:` stays its own text.
   */
  let notice = $derived.by((): NoticeSpec | null => {
    if (envelope.kind === 'system' && envelope.notice) return envelope.notice;
    const actor = effectiveSystem ? deviceAddedLineUser(messageId) : null;
    return actor ? { event: 'deviceAdded', actor } : null;
  });
  $effect(() => {
    if (!notice) return;
    for (const id of noticeUserIds(notice)) {
      if (peekUserDisplayName(id) !== null) continue;
      void resolveUserDisplayName(id).then((name) => {
        if (name && noticeNames[id] !== name) noticeNames = { ...noticeNames, [id]: name };
      });
    }
  });
  /**
   * The added users this `memberAdded` notice offers "Envoyer l'historique des messages" for - the
   * newcomer predicate is the caller's (`offerHistoryTo`, `canOfferHistoryTo`), never a device's.
   */
  let historyGrantTargets = $derived(
    notice?.event === 'memberAdded' && offerHistoryTo && onSendHistory
      ? (notice.targets ?? []).filter((t) => offerHistoryTo(t, messageId))
      : []
  );
  /**
   * Everyone this addition named but the viewer: the dialog lists them all, and says for each one
   * who already has the history or left (the button itself is drawn only while someone can still
   * receive it).
   */
  let historyGrantPeople = $derived(
    (notice?.targets ?? []).filter(
      (t) => t.trim().toLowerCase() !== currentUserId?.trim().toLowerCase()
    )
  );
  /**
   * A call row with a typed outcome is worded from it, in the active locale (`callRecordDisplayText`);
   * a missed one names its starter, fetched by the same resolver as a notice's names.
   */
  let callStarterId = $derived(
    envelope.kind === 'system' && envelope.callEvent?.outcome ? envelope.callEvent.starterId : null
  );
  $effect(() => {
    const id = callStarterId;
    if (!id || peekUserDisplayName(id) !== null) return;
    void resolveUserDisplayName(id).then((name) => {
      if (name && noticeNames[id] !== name) noticeNames = { ...noticeNames, [id]: name };
    });
  });
  let textContent = $derived(
    notice && (envelope.kind === 'system' || envelope.kind === 'text')
      ? noticeDisplayText(notice, envelope.text, (id) => noticeNames[id] ?? peekUserDisplayName(id))
      : envelope.kind === 'system' && envelope.callEvent
        ? callRecordDisplayText(
            envelope.callEvent,
            envelope.text,
            currentUserId,
            noticeNames[envelope.callEvent.starterId] ??
              peekUserDisplayName(envelope.callEvent.starterId)
          )
        : envelope.kind === 'text' || envelope.kind === 'system'
          ? envelope.text
          : envelope.kind === 'media'
            ? (envelope.caption ?? '')
            : ''
  );
  let effectiveReplyTo = $derived(
    replyTo ??
      (envelope.kind === 'text' || envelope.kind === 'media' ? envelope.replyTo : undefined)
  );
  /** True for a message its author forwarded (`TextMsg.forwarded` / `MediaMsg.forwarded`). */
  let isForwarded = $derived(
    !isDeleted &&
      (envelope.kind === 'text' || envelope.kind === 'media') &&
      envelope.forwarded === true
  );
  let mediaRef = $derived(envelope.kind === 'media' ? envelope.media : null);
  /**
   * A CanaReel sent in this conversation: a tile that fetches NOTHING until it is tapped (the
   * viewer downloads), and a message that is NOT forwarded - forwarding copies the media ref, so
   * the key, and a reel message is as widely seen as the audience it was sent to
   * ([reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md)).
   */
  const isReelMessageRow = $derived(isReelMessage(mediaRef));
  const forwardAction = $derived(onForward && !isReelMessageRow ? onForward : undefined);
  // Image/video with no caption and no reply quote - render naked (no bubble background)
  /**
   * "Partager" in the long-press sheet: the system share sheet on the attachment, decrypted, or on
   * the text (`sharing/shareOut.ts`). Phone apps only. Not a CanaReel - it is not forwarded either
   * - and not an attachment still uploading, which has no blob to decrypt yet.
   */
  const shareAction = $derived.by(() => {
    if (!canShareOut() || isDeleted || isReelMessageRow) return undefined;
    const ref = mediaRef;
    const what = `message ${messageId.slice(0, 8)}`;
    if (ref) {
      return ref.mediaId ? () => void runShareOut(what, () => shareMediaOut(ref)) : undefined;
    }
    const text = textContent;
    return text ? () => void runShareOut(what, () => shareTextOut(text)) : undefined;
  });

  /**
   * "Telecharger" in the long-press sheet and the hover menu: saves the photo or video. It replaced
   * the round button that sat on every thumbnail (owner, 2026-12-09); the full-screen viewer has its
   * own. Only once the bytes are decrypted (a blob exists) and never for a CanaReel.
   */
  const downloadAction = $derived.by(() => {
    const ref = mediaRef;
    const url = blobUrl;
    if (isDeleted || isReelMessageRow || !ref || !url) return undefined;
    if (ref.type !== 'image' && ref.type !== 'video') return undefined;
    return () => {
      Log.d(
        'MessageBubble',
        `download requested from the actions of message ${messageId.slice(0, 8)}`
      );
      void downloadDecryptedFile(url, ref.fileName ?? ref.type, { photo: isPhotoRef(ref) });
    };
  });

  // BEING A REPLY NEVER CHANGES HOW THE MESSAGE ITSELF IS FRAMED (owner, 2026-11-27: "c'est pas parce
  // que c'est une reponse qu'il faut mettre un contour"): the quote is a separate block stacked above
  // (`MessageReplyQuote`), so every naked render below (media of any kind, link, GIF, emoji, poll)
  // holds with or without `effectiveReplyTo`.
  const isMediaOnly = $derived(!!mediaRef && !textContent && !isDeleted);
  // A photo or a video WITH text: the media fills the top of the bubble and the caption sits under
  // it in the same bubble, instead of a framed thumbnail inside the bubble's padding (user,
  // 2026-10-02: "l'image est au dessus de la bulle, pas dans la bulle"). A reply keeps it: the quote
  // is its own block above, and the bubble's top corner facing it is flattened by `stackedQuotePosition`.
  const bleedsMedia = $derived(
    !!mediaRef &&
      (mediaRef.type === 'image' || mediaRef.type === 'video') &&
      !!textContent &&
      !isDeleted
  );

  /**
   * The height the folder tabs of a captioned stack take above its front photo (0 when there are
   * none). The bubble's own background must start BELOW it: painted from the bubble's top edge it
   * showed as grey behind and beside the narrower tabs, with the grouped corner radii on top
   * (owner, 2026-12-25). Under a reply quote the pile is not at the bubble's top, so it keeps the
   * plain background.
   */
  const pileReserveRem = $derived(
    bleedsMedia && mediaStack && !effectiveReplyTo
      ? stackFolder(mediaStack.members.length).reserveRem
      : 0
  );

  // Poll message: rendered as a self-contained card (no bubble chrome). The live
  // tally comes from the poll store (keyed by message id); falls back to an empty
  // tally derived from the envelope until the server state arrives.
  let pollEnvelope = $derived(envelope.kind === 'poll' && !isDeleted ? envelope : null);
  const isPollOnly = $derived(!!pollEnvelope);
  let pollSpec = $derived(
    pollEnvelope
      ? {
          kind: 'poll' as const,
          question: pollEnvelope.question,
          options: pollEnvelope.options,
          multipleChoice: pollEnvelope.multipleChoice,
          endsAt: pollEnvelope.endsAt,
        }
      : null
  );
  let pollMeta = $derived.by<ChannelPollMeta | null>(() => {
    if (!pollEnvelope) return null;
    return (
      getPollMeta(messageId) ?? {
        optionIds: pollEnvelope.options.map((o) => o.id),
        multipleChoice: pollEnvelope.multipleChoice,
        endsAt: pollEnvelope.endsAt,
        votesByUser: {},
        // THE MESSAGE'S OWN DEFINITION, before the server has stated anything - and a poll nobody
        // has answered about yet is not one this side may declare over. The server's `closed`
        // replaces this whole object the moment it lands.
        closed: false,
      }
    );
  });
  let firstLink = $derived(!mediaRef && !isDeleted ? extractFirstUrl(textContent) : null);
  /**
   * The preview its sender sealed into the message (`TextMsg.link_preview`). A message that carries the
   * field has DECIDED: when the preview is of another link than the one drawn (an edit that moved it
   * and an older client that did not carry the marker over), the card shows the bare address - never
   * the reader's own fetch, which is what the sealed preview exists to end.
   */
  let sealedPreview = $derived.by(() => {
    if (envelope.kind !== 'text' || !envelope.linkPreview || !firstLink) return undefined;
    return envelope.linkPreview.url === firstLink ? envelope.linkPreview : { url: firstLink };
  });
  let textSegments = $derived(splitTextWithLinks(textContent));
  // Link-only message (no surrounding text, not a GIF) - also renders naked
  const isLinkOnly = $derived.by(() => {
    if (!firstLink || isGifUrl(firstLink)) return false;
    return textSegments.every(
      (s) => s.type === 'link' || (s.type === 'text' && s.value.trim() === '')
    );
  });
  // GIF-only message (no surrounding text) - renders naked like an image/media,
  // with no bubble frame around it.
  const isGifOnly = $derived.by(() => {
    if (!firstLink || !isGifUrl(firstLink) || isDeleted) return false;
    return textSegments.every(
      (s) => s.type === 'link' || (s.type === 'text' && s.value.trim() === '')
    );
  });

  /** Up to this many emoji (the user's own answer) still counts as "jumbomoji". */
  const JUMBO_EMOJI_MAX_COUNT = 5;
  // Emoji-only message (no media or poll) - renders naked like an image/media, at a larger
  // size (see MessageTextBody's `jumbo` prop), like WhatsApp/Messenger.
  const isEmojiOnly = $derived.by(() => {
    if (mediaRef || isPollOnly || isDeleted) return false;
    return isEmojiOnlyText(textContent, JUMBO_EMOJI_MAX_COUNT);
  });

  /**
   * The author of THIS message, needed only by the reply caption, which names the replier
   * whenever that is not the reader. It is
   * resolved only while a quote is stacked, so an ordinary bubble asks the directory for nothing.
   */
  let senderDisplayName = $state('');
  $effect(() => {
    if (!effectiveReplyTo || isOwn) {
      senderDisplayName = '';
      return;
    }
    const sid = senderId;
    senderDisplayName = getUserDisplayNameSync(sid, sid);
    resolveUserDisplayName(sid).then((resolved) => {
      if (resolved && senderId === sid) senderDisplayName = resolved;
    });
  });
  /** A directory answer worth printing: not empty, not the id itself, not the "unknown user" label. */
  const knownName = (name: string | null | undefined, id: string): string =>
    name && name !== id && name !== m.user_unknown_label() ? name : '';
  /** The quoted author, resolved the same way: the caption names them ("A répondu à ..."). */
  let quotedDisplayName = $state('');
  $effect(() => {
    const qid = effectiveReplyTo?.senderId;
    if (!qid) {
      quotedDisplayName = '';
      return;
    }
    // NEVER A RAW ID: an unknown author stays '' and the caption takes its name-less form.
    quotedDisplayName = knownName(getUserDisplayNameSync(qid, ''), qid);
    resolveUserDisplayName(qid).then((resolved) => {
      if (effectiveReplyTo?.senderId === qid) quotedDisplayName = knownName(resolved, qid);
    });
  });

  /** The caption names people already on the page, so it carries given names (the profile's `firstName`), not "Nils FERAL". */
  const senderFirstName = $derived(
    getUserFirstNameSync(senderId, senderDisplayName, nicknameScope ?? undefined)
  );
  const forwardedLine = $derived(
    forwardedCaption({ headerShown: senderHeaderShown, isOwn, senderName: senderFirstName })
  );
  const quotedFirstName = $derived(
    getUserFirstNameSync(
      effectiveReplyTo?.senderId ?? '',
      quotedDisplayName,
      nicknameScope ?? undefined
    ) || ''
  );

  // A reaction the user took back is KEPT in the list, carrying the time it was taken back, so the
  // removal can reach devices that still hold the placement. Only what still stands is rendered.
  const standingReactions = $derived(activeReactions(reactions));

  const groupedReactions = $derived(
    standingReactions.reduce(
      (acc, reaction) => {
        if (!acc[reaction.emoji]) acc[reaction.emoji] = [];
        acc[reaction.emoji].push(reaction.userId);
        return acc;
      },
      {} as Record<string, string[]>
    )
  );

  const userOwnReactions = $derived(
    standingReactions.filter((r) => r.userId === currentUserId).map((r) => r.emoji)
  );

  /** Hands the message to the composer for editing, and closes whatever panel was open on it. */
  function startEdit() {
    onBeginEdit?.(messageId, textContent, !!mediaRef);
    emojiPickerOrigin = null;
    showInfo = false;
    showMobileActions = false;
  }

  /**
   * The author's own text message can be edited, and a media message's CAPTION (owner, 2026-11-11:
   * the media stays, the bubble shows "modifié" like an edited text) - only where the parent can take
   * it. A CanaReel sent here is a media message like a photo and its caption is text like a photo's;
   * a voice note has no caption to edit, and a poll cannot be edited.
   */
  const canEdit = $derived(
    !isDeleted && isOwn && !pollEnvelope && !mediaRef?.voiceNote && !!onBeginEdit
  );

  /**
   * ONE TAP OPENS THE INFO PANEL, TWO TAPS LIKE - NEVER BOTH (user, 2026-10-12). The first tap used
   * to toggle the panel at once and the second to like and close it, so every heart flashed the
   * readers' panel. The single tap now waits out the double-tap window in `tapDisambiguator`, and
   * only where a second tap could mean something (`heartOnDoubleTap`); elsewhere it is immediate.
   */
  const bubbleTaps = createTapDisambiguator(
    {
      onSingle: () => {
        Log.d('MESSAGE', `bubble tap on ${messageId.slice(0, 8)}: single, info panel`);
        emojiPickerOrigin = null;
        showInfo = !showInfo;
      },
      onDouble: () => {
        Log.d('MESSAGE', `bubble tap on ${messageId.slice(0, 8)}: double, heart`);
        showInfo = false;
        onReact?.(messageId, '❤️');
        if (
          settings.vibrationsEnabled &&
          typeof navigator !== 'undefined' &&
          'vibrate' in navigator
        ) {
          navigator.vibrate(12);
        }
      },
    },
    // A third quick tap after a heart is part of the same gesture: no panel opens behind the like.
    { quietAfterDouble: true }
  );
  // A bubble unmounted mid-window must not open a panel on a component that is gone.
  $effect(() => () => bubbleTaps.cancel());

  /** A double tap means a heart only on a phone, on a live message, where reacting is wired. */
  const heartOnDoubleTap = $derived(isMobile && !isDeleted && !!onReact);

  function handleBubbleClick(e: MouseEvent) {
    // A link, a mention, a poll option or a media button inside the bubble owns its tap: it acted,
    // and it neither opens the panel nor counts towards a heart.
    if (e.currentTarget instanceof Element && tapBelongsToInnerControl(e.target, e.currentTarget)) {
      Log.d('MESSAGE', `bubble tap on ${messageId.slice(0, 8)}: inner control, ignored`);
      return;
    }
    if (!heartOnDoubleTap) {
      toggleInfo(e);
      return;
    }
    e.stopPropagation();
    // When the tap happened, not when it was handled: see `doubleTapLike`'s click handler.
    bubbleTaps.tap({ x: e.clientX, y: e.clientY, t: e.timeStamp });
  }

  function confirmDelete() {
    onDelete?.(messageId);
    showDeleteModal = false;
  }

  function confirmDeleteEverywhere() {
    if (everywherePressed) return;
    everywherePressed = true;
    onDeleteReelEverywhere?.(messageId);
    showDeleteModal = false;
  }

  function toggleInfo(e: MouseEvent) {
    e.stopPropagation();
    emojiPickerOrigin = null;
    showInfo = !showInfo;
  }

  function canSwipeReply(pointerType?: string): boolean {
    return canStartReplySwipe({
      coarsePointer,
      pointerType,
      isDeleted,
      isSystem: effectiveSystem,
      hasReplyHandler: Boolean(onReply),
    });
  }

  function pointerCoords(e: PointerEvent | TouchEvent): { x: number; y: number } {
    if ('touches' in e && e.touches.length > 0) {
      return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
    if ('changedTouches' in e && e.changedTouches.length > 0) {
      return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    }
    const pe = e as PointerEvent;
    return { x: pe.clientX, y: pe.clientY };
  }

  /**
   * A PRESS THAT STARTS ON A VIDEO IS ITS PLAYER'S (owner, 2026-11-09): held there, it pauses the
   * video and ONLY that - the action sheet stays reachable from the rest of the bubble. The player
   * says so by being a `[data-video-player]`; the bubble reads that fact at the press rather than
   * opening the sheet and racing the pause.
   */
  function pressOwnedByVideo(e: Event): boolean {
    const target = e.target as Element | null;
    return (
      target !== null &&
      typeof target.closest === 'function' &&
      target.closest('[data-video-player]') !== null
    );
  }

  /**
   * A PRESS THAT STARTS ON A VOICE NOTE'S WAVEFORM IS ITS SCRUBBER'S (owner, 1.8.2: "I cannot seek").
   * The bubble read every press as one of its own: held for 420 ms it opened the actions sheet, and
   * dragged sideways it became a reply swipe whose `touchmove` claim cancelled the stroke - so the
   * finger that was moving the playhead moved the message instead. The scrubber says so by being a
   * `[data-scrub]`; the bubble reads that fact at the press and arms neither gesture.
   */
  function pressOwnedByScrub(e: Event): boolean {
    const target = e.target as Element | null;
    return (
      target !== null &&
      typeof target.closest === 'function' &&
      target.closest('[data-scrub]') !== null
    );
  }

  /** The actions sheet, opened from a video's chip - the long press it replaces over a video. */
  function openActionsFromVideo() {
    Log.d('MESSAGE', `actions of ${messageId} opened from its video's chip`);
    bubbleTaps.cancel();
    showMobileActions = true;
    emojiPickerOrigin = null;
    showInfo = false;
  }

  function beginLongPress(e: PointerEvent | TouchEvent) {
    const { x, y } = pointerCoords(e);
    pointerStartX = x;
    pointerStartY = y;
    swipeHandled = false;
    replyStrokeLost = false;
    replyDragPx = 0;

    const pointerType = 'pointerType' in e ? e.pointerType : 'touch';

    if (pressOwnedByScrub(e)) {
      replyGesture = null;
      return;
    }

    // Long press: arm on any non-mouse touch event on mobile - never over a video, whose hold pauses.
    if (pointerType !== 'mouse' && isMobile && !pressOwnedByVideo(e)) {
      if (longPressTimer) clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => {
        if (replyGesture?.phase === 'horizontal') return;
        // A TOMBSTONE HAS NOTHING TO OFFER. `MessageMobileActions` gates every one of its items on
        // `!isDeleted` individually, so opening it on a deleted message produced an EMPTY sheet -
        // each action correctly hidden, the panel itself never asked whether it should exist. Same
        // family as the picker button below: the actions were gated, the surfaces were not.
        if (isDeleted) return;
        // The sheet supersedes a tap still waiting out the double-tap window.
        bubbleTaps.cancel();
        showMobileActions = true;
        emojiPickerOrigin = null;
        showInfo = false;
        if (
          settings.vibrationsEnabled &&
          typeof navigator !== 'undefined' &&
          'vibrate' in navigator
        ) {
          navigator.vibrate(10);
        }
      }, 420);
    }

    if (!canSwipeReply(pointerType)) return;
    // A touch that lands on a live selection is dragging the selection, not the bubble.
    if (hasActiveTextSelection()) return;
    replyGesture = createReplySwipeGesture(x, y);
  }

  function handleSwipeReply(e: PointerEvent | TouchEvent) {
    const pointerType = 'pointerType' in e ? e.pointerType : 'touch';
    if (!canSwipeReply(pointerType) || swipeHandled || !replyGesture) return;

    // The long press that opens a selection keeps its finger, and the drag then extends the range:
    // abandon the reply swipe (bubble back to rest) rather than let that stroke become a reply.
    if (hasActiveTextSelection()) {
      replyGesture = null;
      replyDragPx = 0;
      cancelLongPress();
      return;
    }

    const { x, y } = pointerCoords(e);
    const before = replyGesture.phase;
    const updated = updateReplySwipeGesture(replyGesture, x, y);
    replyGesture = updated;
    if (before === 'pending' && updated.phase !== 'pending') {
      Log.d(
        'MESSAGE',
        `reply swipe on ${messageId.slice(0, 8)} locked ${updated.phase} (dx ${Math.round(x - updated.startX)}, dy ${Math.round(y - updated.startY)})`
      );
    }

    if (updated.phase === 'horizontal') {
      if ('touches' in e) {
        e.stopPropagation();
        // THE STROKE IS CLAIMED, NOT HOPED FOR. `touch-action: pan-y` leaves the vertical axis to
        // the engine, and WebKit applies a diagonal's vertical component to the thread unless the
        // page cancels the move (iPhone 12, 2026-11-15: a 110 px stroke with 45 px of drift
        // scrolled the thread 35 px and staged no reply). Chromium never needed it - its first
        // direction decides - which is why Android kept replying without it. Cancelable until the
        // engine has started a scroll; the lock is at 8 px so the first delivered move already
        // claims.
        if (!replyStrokeLost && !claimTouchMove(e)) {
          replyStrokeLost = true;
          Log.w(
            'MESSAGE',
            `reply swipe on ${messageId.slice(0, 8)} locked horizontal but its touchmove is not cancelable: the engine already owns the stroke`
          );
        }
      }
      const dx = x - updated.startX;
      // `null` is an OUTWARD drag, which is no longer a gesture - the bubble simply does not move.
      replyDragPx = replySwipeDragOffset(dx, isOwn) ?? 0;
      cancelLongPress();
      return;
    }

    if (Math.abs(x - pointerStartX) > 12 || Math.abs(y - pointerStartY) > 12) {
      cancelLongPress();
    }
  }

  function endSwipeReply(e: PointerEvent | TouchEvent) {
    cancelLongPress();
    if (!replyGesture || swipeHandled) {
      replyGesture = null;
      replyDragPx = 0;
      return;
    }

    const { x } = pointerCoords(e);
    const dx = x - replyGesture.startX;

    if (shouldTriggerReplySwipe(dx, isOwn, replyGesture.phase)) {
      swipeHandled = true;
      onReply?.(messageId);
      if (
        settings.vibrationsEnabled &&
        typeof navigator !== 'undefined' &&
        'vibrate' in navigator
      ) {
        navigator.vibrate(12);
      }
    } else if (replyGesture.phase === 'horizontal') {
      Log.d(
        'MESSAGE',
        `reply swipe released short on ${messageId.slice(0, 8)} (dx ${Math.round(dx)})`
      );
    }

    replyGesture = null;
    replyDragPx = 0;
  }

  /** Non-passive `touchmove` so horizontal reply swipes do not bubble to tab navigation. */
  function replySwipeTouchMove(node: HTMLElement) {
    const onMove = (e: TouchEvent) => handleSwipeReply(e);
    node.addEventListener('touchmove', onMove, { passive: false });
    return {
      destroy() {
        node.removeEventListener('touchmove', onMove);
      },
    };
  }

  // A tablet gaining a mouse, or a desktop browser toggling device emulation, changes the answer
  // under the reader's hands - and this is also the read that corrects a server render, where
  // `matchMedia` cannot be asked and the helper answers `false`.
  $effect(() => {
    coarsePointer = isCoarsePointerDevice();
    return onCoarsePointerChange((coarse) => (coarsePointer = coarse));
  });

  let replyHintOpacity = $derived(replySwipeProgress(replyDragPx, isOwn));
  let replyArmed = $derived(replySwipeArmed(replyDragPx));

  // One tick the moment the drag crosses the threshold - releasing now sends the reply.
  $effect(() => {
    if (!replyArmed) return;
    Log.d('MESSAGE', `reply swipe armed for ${messageId}`);
    if (settings.vibrationsEnabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(8);
    }
  });

  function cancelLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  /**
   * Whether this row has come near the viewport, reported by `MessageMediaRenderer`.
   *
   * SCROLLING A THREAD USED TO ISSUE ONE FULL-SIZE DOWNLOAD PER MEDIA ROW IT RENDERED, at once and
   * uncapped: the render window steps up by 140 groups at a time, so one scroll gesture could put
   * dozens of originals on the link ahead of the page of history the reader was waiting for. The
   * browser already applies this rule to the `<img>` beside them (`loading="lazy"`); the request
   * that produces the image did not have it.
   */
  let isNearViewport = $state(false);

  /**
   * A BIG VIDEO WAITS FOR THE READER (`shouldAutoLoadMedia`): `videoDeferred` says the row is near and
   * holds back, `videoRequested` is the tap (or the discovery that the device already holds it).
   * Scrolling a long history used to download every clip it passed, whole, at the price of the
   * photos beside them.
   */
  let videoRequested = $state(false);
  let videoDeferred = $state(false);

  /**
   * How far this row is from the screen, read by the gate each time a slot frees - never cached, so
   * a row scrolled to is served before the one scrolled away from. The row is found by its one
   * `msg-<id>` element.
   */
  let distanceRoot: { el: Element; root: HTMLElement | null } | null = null;
  function rowDistance(): number {
    const el = document.getElementById(`msg-${untrack(() => messageId)}`);
    // No element is not "visible": a row that cannot be found is not one the reader is looking at.
    if (!el) return Number.POSITIVE_INFINITY;
    // The scroll root is looked up once per element: it is a walk of computed styles.
    if (distanceRoot?.el !== el) distanceRoot = { el, root: scrollRoot(el as HTMLElement) };
    return elementDistance(el, distanceRoot.root);
  }

  /**
   * An attachment of mine that has not finished uploading: its ref has no `mediaId` yet and the
   * outbox still owns it. The outbox's own view while it runs; `queued` (`waiting` only when the link is
   * known down) when it has none (a reload brought the queued row back, or its turn has not come). A message that FAILED for good
   * (`error`) or was sent has no upload to show, so the bubble falls back to its plain state.
   */
  /**
   * The upload was REFUSED for good (the outbox ended the entry): the bubble says so and offers the
   * delete, instead of the spinner a missing `mediaId` would otherwise draw for ever.
   */
  const uploadFailed = $derived(isOwn && !!mediaRef && !mediaRef.mediaId && status === 'error');
  /**
   * What the failed bubble says: the GROUP's reason when the outbox gave one (the conversation was
   * deleted, or this device is no longer in it), the server's refusal otherwise.
   */
  const uploadFailedLabel = $derived.by((): string => {
    const reason =
      uploadFailed || retiredForGroup
        ? (unsentReasonOf(messageId) ?? storedUnsentReason ?? undefined)
        : undefined;
    if (reason === 'group-deleted') return m.upload_unsent_group_deleted();
    if (reason === 'not-a-member') return m.upload_unsent_not_a_member();
    return m.upload_failed_label();
  });
  /**
   * A text of mine the server failed on 5xx too many times in a row: the outbox keeps it, shows it
   * failed and marks it with a `failed` view - the one sign that its Retry has a handler. Its retry
   * is the attachment's (`retryUpload`), so the component still never imports the queue.
   */
  const queuedTextFailed = $derived(
    isOwn && !mediaRef && status === 'error' && uploadViewOf(messageId)?.phase === 'failed'
  );
  /**
   * What a pending TEXT of mine waits for (R05, 2026-11-09), as its sender wrote it (`textWaitOf`:
   * the outbox for a DM, `messaging.ts` for a salon): the server that answered "not now", or the
   * link. `null`: a plain "en attente".
   */
  const waitingOn = $derived.by((): TextWait | null => {
    if (!isOwn || mediaRef || status !== 'pending') return null;
    // A device KNOWN offline waits for the link first, whatever the server said before it went.
    if (connectivity.isOffline) return 'network';
    return textWaitOf(messageId) ?? null;
  });
  /** The view of an upload this tab has not started (its turn, or another tab drains the queue). */
  const notStartedView = $derived<UploadView>({
    // Only a KNOWN offline link may say "waiting for the connection"; otherwise it is queued.
    phase: connectivity.isOffline ? 'waiting' : 'queued',
    loaded: 0,
    total: 0,
    attempt: 0,
  });
  /** The upload as this tab's memory knows it: the outbox's own view, from the derived status. */
  const liveUpload = $derived.by((): UploadView | null => {
    if (!isOwn || !mediaRef || mediaRef.mediaId) return null;
    if (status !== 'pending' && status !== 'sending') return null;
    // No view yet = the outbox has not started this entry (its turn, or the file is about to be read).
    return uploadViewOf(messageId) ?? notStartedView;
  });

  /**
   * AN ORPHAN IS DECIDED FROM THE DURABLE QUEUE, never from `status`: the status is derived in
   * memory and only re-applied at session start, so a real queued upload after a reload has none
   * (`upload` null) and a lost one keeps `pending`. A candidate (my own empty-mediaId attachment that
   * no live upload view advances) asks the outbox whether it still holds an entry; only a definite
   * `false` makes it an orphan, an unreadable queue (`null`) stays the queued spinner.
   */
  let outboxHasEntry = $state<boolean | null>(null);
  /** The reason the STORED row gives for a retired attachment - the answer after a reload. */
  let storedUnsentReason = $state<UnsentReason | null>(null);
  const orphanCandidate = $derived(
    isOrphanMediaCandidate({ mediaRef, isOwn, hasUpload: !!liveUpload, uploadFailed }) &&
      // The sender's own enqueue is still writing the row: "absent" is not yet an answer.
      !isOutboxEnqueueInflight(messageId)
  );
  $effect(() => {
    // Re-asked whenever the queue changed (an enqueue settled, an entry cancelled) - never polled.
    void outboxQueueVersion();
    if (!orphanCandidate) {
      outboxHasEntry = null;
      storedUnsentReason = null;
      return;
    }
    let stale = false;
    void isOutboxEntryQueued(messageId).then(async (queued) => {
      if (stale) return;
      // ABSENT FROM THE QUEUE IS NOT YET "NEVER COMPLETED": the outbox may have retired it for the
      // group's sake and said why on the stored row - read before the verdict is drawn, so the
      // orphan label never flashes over a reason (re-review of #2874).
      const reason = queued === false ? await storedUnsentReasonOf(messageId) : null;
      if (stale) return;
      storedUnsentReason = reason;
      outboxHasEntry = queued;
      Log.d(
        'MESSAGE',
        `media ${messageId.slice(0, 8)} has no mediaId: outbox entry ${queued === null ? 'unknown' : queued ? 'present (queued)' : 'absent (orphan)'}`
      );
    });
    return () => {
      stale = true;
    };
  });
  /**
   * Retired by the outbox for the GROUP's sake, as the stored row records: drawn as the failed
   * bubble with its reason, not as an orphan whose upload "never completed".
   */
  const retiredForGroup = $derived(
    orphanCandidate && outboxHasEntry === false && storedUnsentReason !== null
  );
  const orphanMedia = $derived(
    orphanCandidate && outboxHasEntry === false && storedUnsentReason === null
  );
  /**
   * THE QUEUE, NOT THE MEMORY, SAYS WHETHER THE FILE IS STILL TO GO. A row whose derived status was
   * lost (a stored page merged over it, a tab that never ran the send) but whose entry the durable
   * queue still holds is a QUEUED upload, and says so - never the bare image placeholder, which reads
   * as a picture loading and promises nothing (owner, web 1.6.9, 2026-11-10).
   */
  const upload = $derived(
    liveUpload ?? (orphanCandidate && outboxHasEntry === true ? notStartedView : null)
  );

  /**
   * WHICH blob this row shows - a string, so it changes only when the attachment does.
   *
   * The download effect below is keyed on it rather than on `mediaRef`, because `mediaRef` is a
   * fresh object every time the row's message is: a refetch of the thread hands each row a new
   * message with the same content, the envelope is re-parsed, and an effect that read the OBJECT
   * tore its blob URL down and downloaded it again. For a PDF that remounted the thumbnail, and
   * every remount spawned a pdf.js worker - two worker loads per refetch on a salon with two PDFs
   * ([web-console-log-audit](docs/wiki/frontend/web-console-log-audit-2026-10-12.md)). A media
   * ref is never edited in place: one `mediaId` is one blob with one key.
   */
  const mediaBlobId = $derived(mediaRef?.mediaId || null);

  $effect(() => {
    // Empty mediaId = media still queued in the outbox (upload pending): leave blobUrl null
    // so MessageMediaRenderer shows its skeleton/spinner. Don't attempt a download (would 404).
    if (!mediaBlobId || !isNearViewport) return;
    // A reel message's tile downloads nothing: its viewer does, on the tap.
    if (isReelMessageRow) return;

    void mediaAttempt;
    let destroyed = false;
    let acquired = false;
    mediaFailure = null;

    // Read untracked: the ref of THIS blob, whichever re-parse of the content produced it.
    const ref = untrack(() => mediaRef);
    if (!ref) return;

    if (!videoRequested && !shouldAutoLoadMedia(ref, false)) {
      // A clip over the auto-load size: nothing is asked of the network unless the device holds it.
      videoDeferred = true;
      let stale = false;
      Log.d('MESSAGE', `media ${mediaBlobId.slice(0, 8)}: big video waits for a tap`);
      void new MediaService().isHeldLocally(ref).then((held) => {
        if (!stale && held) videoRequested = true;
      });
      return () => {
        stale = true;
      };
    }
    videoDeferred = false;
    // `messageId` is read UNTRACKED, and that is the whole fix of "a reaction restarts a voice note":
    // the thread passes it as a getter over its `msg` derived, and a reaction replaces the message
    // OBJECT (`{ ...msg, reactions }`, `handleAddReaction`), so a tracked read re-ran this effect
    // for a row whose attachment had not changed - its cleanup nulled `blobUrl`, the player was torn
    // down and rebuilt, and the note started over from 0:00. This effect is keyed on the attachment
    // alone.
    Log.d(
      'MESSAGE',
      `media ${mediaBlobId.slice(0, 8)}: download for row ${untrack(() => messageId).slice(0, 8)}`
    );
    // Leaves the gate's queue if the row is torn down before its turn comes.
    const abort = new AbortController();

    new MediaService()
      .downloadAndDecrypt(ref, abort.signal, rowDistance)
      .then((url) => {
        if (destroyed) {
          releaseDecryptedMediaBlobUrl(ref);
        } else {
          blobUrl = url;
          acquired = true;
        }
      })
      .catch((error) => {
        if (destroyed) return;
        // This catch used to log nothing at all: a missing photo in a thread left no trace.
        mediaFailure = mediaFailureCause(error);
        logMediaFailure('MessageBubble', mediaFailure, ref.mediaId, error);
      });

    return () => {
      destroyed = true;
      abort.abort();
      if (acquired) releaseDecryptedMediaBlobUrl(ref);
      acquired = false;
      blobUrl = null;
    };
  });

  // A MEDIA THAT GOT NO ANSWER IS DRAWN AGAIN WHEN THE LINK RETURNS, without a hand on it (a 45 MB
  // file whose load failed during an outage stayed on its retry icon, 2026-11-18). The return is
  // the store's event, never a timer; the shared helper owns the subscription and the log line.
  retryMediaOnReconnect(
    () => mediaFailure,
    () => (mediaAttempt += 1)
  );

  onDestroy(() => {
    cancelLongPress();
  });
</script>

<!-- EVERY ROW HAS EXACTLY ONE `msg-<id>` ELEMENT, decided HERE by the one `effectiveSystem` (a system
     envelope with `isSystem` false is a system row too): the last-visible measure, the scroll
     anchors and the growth observer look rows up by it. A system row without one hid every row after
     it from the measure (Mi 9T, 2026-11-25). -->
<!-- The "unverified" marker of a restored row, for the rows that are not an ordinary bubble (a system
     sentence, an invitation card): the same marker and string as a bubble's (`MessageMetadata`). -->
{#snippet unverifiedMark()}
  {#if restoredUnverified}
    <div class="w-full [&>div]:justify-center">
      <MessageMetadata
        {nicknameScope}
        isEdited={false}
        {restoredUnverified}
        isOwn={false}
        isLastOwn={false}
        isReadReceiptAnchor={false}
        readBy={[]}
      />
    </div>
  {/if}
{/snippet}

{#if effectiveSystem}
  {#if channelInvite}
    <!-- Channel invite card with Join button -->
    <div
      id={`msg-${messageId}`}
      class="border-accent/20 bg-accent/5 inline-flex max-w-xs flex-col gap-2.5 rounded-2xl border px-4 py-3 shadow-sm {shouldAnimate
        ? 'animate-rise-in'
        : ''}"
    >
      <div class="text-accent-text flex items-center gap-2">
        <!-- The community's own logo, falling back to its initials (GroupAvatar) rather than a
             generic building icon. -->
        <div class="h-5 w-5 shrink-0 overflow-hidden rounded-md">
          <GroupAvatar
            id={channelInvite.channelId}
            imageMediaId={channelInvite.workspaceImageMediaId ?? null}
            name={channelInvite.workspaceName || channelInvite.channelName}
            fill
          />
        </div>
        <span class="text-fade text-xs font-bold">{channelInvite.channelName}</span>
        {#if
          channelInvite.workspaceName && channelInvite.workspaceName !== channelInvite.channelName
        }
          <span class="text-text-muted text-fade text-xs font-medium">
            · {channelInvite.workspaceName}
          </span>
        {/if}
      </div>
      <p class="text-text-muted text-xs leading-relaxed">
        {#if channelInvite.invitedName}
          {m.msg_channel_invite_sent_description({ member: channelInvite.invitedName })}
        {:else if channelInvite.inviterName && !restoredUnverified}
          {m.msg_channel_invite_description_by({ inviter: channelInvite.inviterName })}
        {:else}
          {m.msg_channel_invite_description()}
        {/if}
      </p>
      <!-- A RESTORED CARD NOTHING PROVES is visibly unverified and never names an inviter: the group
           did not vouch for it. The Join action stays (the server authorizes the join). -->
      {@render unverifiedMark()}
      {#if !channelInvite.invitedName}
        <Button size="compact" onclick={() => onJoinChannel?.(channelInvite.channelId)}>
          <Building2 size={12} strokeWidth={3} />
          {m.msg_channel_invite_join_button()}
        </Button>
      {/if}
    </div>
  {:else}
    <div
      id={`msg-${messageId}`}
      class="text-text-muted max-w-md text-center text-xs {shouldAnimate ? 'animate-rise-in' : ''}"
    >
      <span><EmojiText text={textContent} /></span>
      {@render unverifiedMark()}
      {#if callNotConnected && onCallBack}
        <Button variant="soft" class="ml-1" onclick={() => onCallBack?.()}>
          <Phone size={12} strokeWidth={2.5} />
          {m.chat_system_call_back()}
        </Button>
      {/if}
      {#if historyGrantTargets.length > 0}
        <div class="mt-1 flex flex-wrap justify-center gap-1">
          <!-- ONE button for the whole addition: a dialog lists the people (owner, 2026-12-17). -->
          <Button
            variant="soft"
            size="compact"
            data-testid="history-grant-button"
            onclick={() => onSendHistory?.(historyGrantPeople)}
          >
            <History size={12} strokeWidth={2.5} />
            {historyGrantTargets.length === 1
              ? m.chat_history_grant_button_for({
                  name:
                    noticeNames[historyGrantTargets[0]] ??
                    peekUserDisplayName(historyGrantTargets[0]) ??
                    '',
                })
              : m.chat_history_grant_button_many()}
          </Button>
        </div>
      {/if}
      {#if notice?.event === 'historyGranted'}
        <details class="mt-1">
          <summary class="cursor-pointer underline-offset-2 hover:underline">
            {m.chat_history_grant_learn_more()}
          </summary>
          <p class="mx-auto mt-1 max-w-sm">{m.chat_history_grant_explainer()}</p>
        </details>
      {/if}
    </div>
  {/if}
{:else}
  <div
    bind:this={bubbleAnchor}
    id={`msg-${messageId}`}
    {@attach fromAction(clickOutside, () => ({
      enabled: showEmojiPicker || showInfo || showMobileActions,
      callback: () => {
        emojiPickerOrigin = null;
        showInfo = false;
        showMobileActions = false;
      },
    }))}
    class="group relative flex max-w-full flex-col {isOwn ? 'items-end' : 'items-start'}"
    onpointerdowncapture={armOverlays}
    onfocusincapture={armOverlays}
  >
    <div class="relative w-fit max-w-full">
      {#if replyDragPx !== 0 && onReply}
        <!--
        THE HINT SITS ON THE OUTER EDGE - THE SIDE THE BUBBLE IS LEAVING, NOT THE ONE IT MOVES INTO.

        It was the other way round until 2026-09-22, and the bubble slid straight over it: the icon
        is `z-20` and does not move, so the message passed UNDERNEATH the thing meant to announce
        what the message was about to do. *"une bulle avec le logo repondre, mais a l'interieur et
        qui ne bouge pas, donc c'est un peu bizarre (le message passe dessous, pas intuitif)"*
        (user). Measured on Messenger 579.0.0.61.91: the row translates toward the centre and the
        reply icon is REVEALED in the space it vacates, on the outer edge, never covered.

        THE ICON LIVES INSIDE THE BUBBLE'S OWN FOOTPRINT, BEHIND IT (`z-0`, the sliding stack is above),
        on the edge the bubble is leaving: `left-1` for a received message, `right-1` for an own one.
        The bubble slides away and UNCOVERS it, which is the Messenger behaviour measured above, and
        it can never leave the screen. It used to sit OUTSIDE the footprint (`left-full` on an own
        bubble), and an own message already hugs the right edge: on the Mi 9T only a 20 px sliver of
        the icon was visible at any distance (hardware read, 2026-10-05). The arrow is mirrored to
        point the way the bubble travels.
      -->
        <div
          class="text-cn-ink pointer-events-none absolute top-1/2 z-0 flex h-9 w-9 items-center justify-center rounded-full shadow-md transition-[background-color,box-shadow] duration-100
 {replyArmed ? 'bg-accent ring-accent/40 ring-2' : 'bg-accent/70'}
 {isOwn ? 'right-1' : 'left-1'}"
          style:opacity={0.35 + 0.65 * replyHintOpacity}
          style:transform={`translateY(-50%) scale(${replyArmed ? 1.15 : 0.6 + 0.4 * replyHintOpacity})`}
          aria-hidden="true"
        >
          <CornerDownRight size={18} class={isOwn ? '' : 'rotate-180'} />
        </div>
      {/if}

      <!--
        THE STACK, AND WHY THE DRAG MOVED ONTO IT.

        A quoted message is a second bubble stacked above this one (see `MessageReplyQuote`), so the
        thing a reply-swipe drags is no longer the bubble alone - the caption and the quote travel
        with it or the message tears in half mid-gesture. The transform therefore sits here, on the
        element that holds both, and `message-swipe-reply-active` (`transition: none`, `z-index: 5`)
        comes with it. The reply hint above stays OUTSIDE this wrapper and does not move, which is
        the whole point of #966: the icon is revealed in the space the message vacates.

        The bubble keeps `transition-shadow`, which was never transitioning the transform anyway.
      -->
      <div
        class="flex w-fit max-w-full flex-col transition-transform duration-200 ease-out {isOwn
          ? 'items-end'
          : 'items-start'} {replyDragPx !== 0 ? 'message-swipe-reply-active' : ''}"
        style:transform={replyDragPx !== 0 ? `translate3d(${replyDragPx}px, 0, 0)` : undefined}
      >
        {#if isForwarded}
          <!-- Same line, icon and inset as the reply caption (`MessageReplyQuote`). -->
          <div
            data-forwarded-caption
            class="text-text-muted mb-1 flex max-w-full items-center gap-1 px-3 text-xs"
          >
            <Forward size={13} class="shrink-0" aria-hidden="true" />
            <span class="text-fade"><EmojiText text={forwardedLine} /></span>
          </div>
        {/if}
        {#if effectiveReplyTo}
          <MessageReplyQuote
            replyId={effectiveReplyTo.id}
            content={effectiveReplyTo.content}
            {isOwn}
            replierDisplayName={senderFirstName}
            replierId={senderId}
            quotedId={effectiveReplyTo.senderId}
            quotedDisplayName={quotedFirstName}
            {currentUserId}
            headerShown={senderHeaderShown}
            quotedMedia={replyToMedia}
            parentDeleted={replyToDeleted}
            {onNavigateToMessage}
          />
        {/if}

        <!-- The toolbar anchors to the bubble alone, so a quote above never shifts it upward. -->
        <div class="relative w-fit max-w-full">
          <!-- Main message bubble. -->
          <div
            role="button"
            tabindex="0"
            data-swipe-reply
            data-message-bubble
            data-swipe-nav-ignore
            {@attach fromAction(replySwipeTouchMove)}
            onclick={handleBubbleClick}
            onpointerdown={beginLongPress}
            onpointermove={handleSwipeReply}
            onpointerup={endSwipeReply}
            onpointerleave={endSwipeReply}
            onpointercancel={endSwipeReply}
            ontouchstart={beginLongPress}
            ontouchend={endSwipeReply}
            ontouchcancel={endSwipeReply}
            oncontextmenu={(e) => {
              e.preventDefault();
              // A phone raises `contextmenu` for a touch hold too: over a video it is the player's
              // pause, never the sheet.
              if (pressOwnedByScrub(e)) return;
              if (pressOwnedByVideo(e)) {
                Log.d(
                  'MESSAGE',
                  `long press over a video in ${messageId} - the player's, no sheet`
                );
                return;
              }
              // The sheet supersedes a tap still waiting out the double-tap window.
              bubbleTaps.cancel();
              if (isDeleted) return; // see the long-press timer: the sheet has no items on a tombstone
              showMobileActions = true;
            }}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleInfo(e as unknown as MouseEvent);
              }
            }}
            class="{isMediaOnly || isLinkOnly || isGifOnly || isPollOnly || isEmojiOnly
              ? 'rounded-bubble p-0'
              : 'px-3 py-2'} {bleedsMedia && !mediaStack
              ? 'overflow-hidden'
              : ''} w-fit max-w-full cursor-pointer touch-pan-y transition-shadow duration-200 {isMobile
              ? 'select-none [-webkit-touch-callout:none] [-webkit-user-select:none]'
              : ''} {isMediaOnly || isLinkOnly || isGifOnly || isPollOnly || isEmojiOnly
              ? ''
              : getBubbleShapeClass(
                  effectiveReplyTo &&
                    (replyToDeleted || !isPictureQuote(effectiveReplyTo.content, !!replyToMedia))
                    ? stackedQuotePosition(groupPosition)
                    : groupPosition,
                  isOwn
                )} {isMediaOnly || isLinkOnly || isGifOnly || isPollOnly || isEmojiOnly
              ? ''
              : isOwn
                ? `text-bubble-out-text ${pileReserveRem ? 'bubble-pile before:rounded-t-bubble before:bg-bubble-out' : 'bg-bubble-out'}`
                : `text-text-main ${pileReserveRem ? 'bubble-pile before:rounded-t-bubble before:bg-bubble-in' : 'bg-bubble-in'}`} {isHighlighted
              ? 'ring-accent/80 animate-pulse ring-2 ring-offset-2 ring-offset-transparent'
              : ''} {shouldAnimate ? 'motion-bubble-in' : ''}"
            style={pileReserveRem ? `--pile-reserve: ${pileReserveRem}rem` : undefined}
          >
            {#if pollEnvelope && pollSpec && pollMeta}
              <ChannelPoll
                spec={pollSpec}
                meta={pollMeta}
                {currentUserId}
                onVote={(optionIds) => onVotePoll?.(messageId, optionIds)}
                canClose={(isOwn || canModerate) && !!onClosePoll}
                onClose={() => onClosePoll?.(messageId)}
              />
            {:else}
              <!-- MOUNTED ONLY FOR AN ATTACHMENT: the renderer draws nothing without one, and a text
                   row paid its whole setup anyway - one per bubble of every salon open
                   (community-open-budget, 2026-11-08). -->
              {#if mediaRef}
                <MessageMediaRenderer
                  {mediaRef}
                  {mediaStack}
                  distance={rowDistance}
                  onReactSend={onReact ? (emoji) => onReact!(messageId, emoji) : undefined}
                  reactedByMe={stackMine}
                  {blobUrl}
                  failure={mediaFailure}
                  onRetry={() => (mediaAttempt += 1)}
                  {textContent}
                  {isOwn}
                  onBubble={!isMediaOnly}
                  orphan={orphanMedia}
                  {textSegments}
                  bleed={bleedsMedia}
                  {senderId}
                  {nicknameScope}
                  sentAt={timestamp}
                  {messageId}
                  {reelPurgedAt}
                  {conversationId}
                  {everyoneHonoured}
                  onReelPurged={
                    onReelPurged
                      ? (at, openedFrom) => onReelPurged(messageId, at, openedFrom)
                      : undefined
                  }
                  onNear={() => (isNearViewport = true)}
                  onLeave={() => {
                    // Gone far from the screen with the bytes still on the way: abandon them (dropped
                    // from the queue, or stopped on the wire); coming back asks again, and a finished
                    // media stays put.
                    if (!blobUrl) isNearViewport = false;
                  }}
                  {videoDeferred}
                  onLoadVideo={() => (videoRequested = true)}
                  onActions={isMobile && !isDeleted ? openActionsFromVideo : undefined}
                  {upload}
                  uploadFailed={uploadFailed || retiredForGroup}
                  {uploadFailedLabel}
                  onCancelUpload={
                    uploadCancelOf(messageId) ??
                    (onDeleteOne ? () => onDeleteOne(messageId) : undefined)
                  }
                  onRetryUpload={() => retryUpload(messageId)}
                />
              {:else}
                <MessageTextBody
                  {textSegments}
                  {searchTerm}
                  {isDeleted}
                  {firstLink}
                  {sealedPreview}
                  jumbo={isEmojiOnly}
                  onOwnBubble={isOwn}
                  {everyoneHonoured}
                />
              {/if}
            {/if}

            <MessageMetadata
              {nicknameScope}
              {isEdited}
              {restoredUnverified}
              {isOwn}
              {isLastOwn}
              isReadReceiptAnchor={false}
              {status}
              {waitingOn}
              {readBy}
              onRetry={onRetry ?? (queuedTextFailed ? () => retryUpload(messageId) : undefined)}
              {onDiscard}
              onRestore={mediaRef ? undefined : onRestore}
            />
          </div>

          <!-- THE HOVER STRIP IS `hidden` BELOW `md`, so a phone never sees it - and it was mounted in
           every bubble anyway: five buttons, a menu and their icons per message, about a third of
           what opening a conversation cost on the Mi 9T (2026-10-02, profiled). A phone has the
           long-press sheet (`MessageMobileActions`) instead. -->
          {#if !phoneViewport()}
            <MessageBubbleToolbar
              {isOwn}
              {isDeleted}
              {showEmojiPicker}
              onReply={onReply ? () => onReply!(messageId) : undefined}
              onForward={forwardAction ? () => forwardAction!(messageId) : undefined}
              onDownload={downloadAction}
              onReact={onReact ? (emoji) => onReact!(messageId, emoji) : undefined}
              userReactions={userOwnReactions}
              onToggleEmojiPicker={
                !isDeleted && onReact
                  ? () => {
                      emojiPickerOrigin = emojiPickerOrigin ? null : 'toolbar';
                    }
                  : undefined
              }
              {canModerate}
              onEdit={canEdit ? startEdit : undefined}
              onDelete={
                !isDeleted && (isOwn || canModerate) && onDelete
                  ? () => {
                      showDeleteModal = true;
                    }
                  : undefined
              }
              {pinned}
              onPin={!isDeleted && onTogglePin ? () => onTogglePin!(messageId) : undefined}
            />
          {/if}
        </div>
      </div>
    </div>

    <MessageReactions
      {groupedReactions}
      {isOwn}
      {currentUserId}
      onReact={(emoji) => onReact?.(messageId, emoji)}
    />

    <MessageMetadata
      {nicknameScope}
      {isEdited}
      {isOwn}
      {isLastOwn}
      {isReadReceiptAnchor}
      {status}
      {waitingOn}
      {readBy}
      onRetry={onRetry ?? (queuedTextFailed ? () => retryUpload(messageId) : undefined)}
      {onDiscard}
      outsideBubble
    />

    <!-- A tombstone has nothing left to retry: its refusals are cleared where the delete lands. -->
    {#if !isDeleted}
      <ControlRefusedNotice {messageId} {isOwn} excerpt={textContent} />
    {/if}

    {#if overlaysMounted}
      <MessageEmojiPicker
        origin={emojiPickerOrigin}
        {isOwn}
        anchor={bubbleAnchor}
        existingReactionEmojis={Object.keys(groupedReactions)}
        onEmojiSelect={(emoji) => {
          // CHOOSING CLOSES THE PANEL, AND IT HAS TO BE SAID HERE NOW.
          // It used to happen by accident: the panel is portalled, so the click that chose an emoji
          // was read as "outside" by the guard on this element and dismissed it. That guard is fixed,
          // which takes the accident away - a picker that stayed open after a reaction would be the
          // fix's own regression.
          onReact?.(messageId, emoji);
          emojiPickerOrigin = null;
          showMobileActions = false;
        }}
      />

      <MessageInfoTooltip
        visible={showInfo}
        {timestamp}
        {editedAt}
        {readBy}
        {isOwn}
        {isEdited}
        {nicknameScope}
      />

      <MessageMobileActions
        visible={showMobileActions && isMobile}
        anchor={bubbleAnchor}
        {isOwn}
        {isDeleted}
        userReactions={userOwnReactions}
        onReactEmoji={(emoji) => {
          onReact?.(messageId, emoji);
          showMobileActions = false;
          if (
            settings.vibrationsEnabled &&
            typeof navigator !== 'undefined' &&
            'vibrate' in navigator
          ) {
            navigator.vibrate(12);
          }
        }}
        onOpenFullPicker={() => {
          showMobileActions = false;
          emojiPickerOrigin = 'sheet';
        }}
        onReply={
          onReply && !isDeleted
            ? () => {
                onReply!(messageId);
                showMobileActions = false;
              }
            : undefined
        }
        onForward={forwardAction && !isDeleted ? () => forwardAction!(messageId) : undefined}
        {pinned}
        onPin={
          !isDeleted && onTogglePin
            ? () => {
                onTogglePin!(messageId);
                showMobileActions = false;
              }
            : undefined
        }
        onCopy={
          textContent && !isDeleted
            ? () => {
                void copyText(textContent, { what: 'text' });
                showMobileActions = false;
                if (
                  settings.vibrationsEnabled &&
                  typeof navigator !== 'undefined' &&
                  'vibrate' in navigator
                ) {
                  navigator.vibrate(8);
                }
              }
            : undefined
        }
        onShare={shareAction}
        onDownload={
          downloadAction
            ? () => {
                downloadAction();
                showMobileActions = false;
              }
            : undefined
        }
        onEdit={canEdit ? startEdit : undefined}
        {canModerate}
        onDelete={
          !isDeleted && (isOwn || canModerate) && onDelete
            ? () => {
                showDeleteModal = true;
                showMobileActions = false;
              }
            : undefined
        }
        onClose={() => {
          showMobileActions = false;
        }}
      />
    {/if}
  </div>

  {#if overlaysMounted}
    <Modal
      open={showDeleteModal}
      title={m.msg_supprimer_message()}
      onClose={() => (showDeleteModal = false)}
    >
      <p class="text-text-muted text-sm leading-relaxed">
        {m.msg_supprimer_definitif()}
      </p>
      {#if everywhereAct}
        <p class="text-text-muted mt-2 text-sm leading-relaxed" data-reel-everywhere-hint>
          {everywhereAct === 'cancel-all'
            ? m.reel_sendto_cancel_all_hint({ count: everywhereCount })
            : m.reel_sendto_delete_everywhere_hint({ count: everywhereCount })}
        </p>
      {/if}
      {#snippet footer()}
        {#if everywhereAct}
          <Button
            variant="danger-outline"
            disabled={everywherePressed}
            onclick={confirmDeleteEverywhere}
            data-reel-everywhere
          >
            {everywhereAct === 'cancel-all'
              ? m.reel_sendto_cancel_all()
              : m.reel_sendto_delete_everywhere()}
          </Button>
        {/if}
        <Button variant="ghost" onclick={() => (showDeleteModal = false)}>
          {m.common_cancel_button()}
        </Button>
        <Button variant="danger" onclick={confirmDelete}>
          {m.common_delete_button()}
        </Button>
      {/snippet}
    </Modal>
  {/if}
{/if}
