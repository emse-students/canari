<script lang="ts">
  import type { ConversationReactions } from '$lib/utils/chat/reactionsByConversation';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import Avatar from '../shared/Avatar.svelte';
  import ProfileLink from '../shared/ProfileLink.svelte';
  import { profileHref } from '$lib/utils/users/profileHref';
  import MessageBubble from '../messages/MessageBubble.svelte';
  import SeenByHeads from '../messages/SeenByHeads.svelte';
  import type { ChatMessage, MessageReaction, ReadWatermarks } from '$lib/types';
  import { readersOf } from '$lib/utils/chat/readState';
  import { messageDate, messageTime } from '$lib/utils/chat/messageOrder';
  import {
    isMessageGroupRow,
    type MessageGroup,
    type MessageGroupMessageRow,
  } from '$lib/utils/messageGrouping';
  import {
    getUserDisplayNameSync,
    getUserFirstNameSync,
    resolveUserDisplayName,
  } from '$lib/utils/users/displayName';
  import { LoaderCircle } from '@lucide/svelte';
  import { everyoneMentionOf } from '$lib/notifications/conversationLevel';
  import { isChannelConversationId } from '$lib/utils/chat/rawId';
  import { isAbsentUser } from '$lib/utils/users/absentUsers';
  import { m } from '$lib/paraglide/messages';
  import { mayPinMessage, type PinStanding } from '$lib/utils/chat/pinPermission';
  import { salonEchoSettleable } from '$lib/utils/chat/salonEcho';
  import { quotedIdOf, quotedVisualMedia } from '$lib/utils/chat/quotedMedia';
  import {
    isQuoteParentDeleted,
    resolveDeletedQuoteParents,
  } from '$lib/utils/chat/deletedQuoteParents.svelte';
  import { collapseDeviceAddedRuns } from '$lib/utils/chat/deviceAddedRuns';
  import { textWaitOf } from '$lib/utils/chat/uploadProgress.svelte';
  import { activeReactions } from '$lib/utils/chat/messageReactions';
  import {
    collapseMediaBatches,
    deleteStackMembers,
    stackReactions,
    type MediaBatchStack,
  } from '$lib/utils/chat/mediaBatchGrouping';

  interface Props {
    /** Slice of message groups currently rendered in the DOM. */
    visibleMessageGroups: MessageGroup[];
    /** Whether older messages are currently being fetched (shows a spinner at the top). */
    isLoadingOlder?: boolean;
    /** Active search term used to highlight matching text in messages. */
    searchQuery?: string;
    /** The reactions of the shown conversation's messages, by message id (`ReactionsByConversation.of`). */
    messageReactions?: Pick<ConversationReactions, 'get'>;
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
    /** Callback fired when the poll author closes their poll early (channels only). */
    onClosePoll?: (messageId: string) => void;
    /** Callback to delete a message by ID (the real one returns its promise: a stack awaits it). */
    onDelete?: (messageId: string) => void | Promise<void>;
    /** "Annuler partout" / "Supprimer partout" on the sender's own chat reel (reels-in-chat 15.7). */
    onDeleteReelEverywhere?: (messageId: string) => void;
    /** Re-sends a salon message whose send failed (WP-OFF-2); the row offers it on `error`. */
    onRetrySend?: (messageId: string) => void;
    /** Gives a failed salon message up: removes its row. */
    onDiscardSend?: (messageId: string) => void;
    /** Puts an unconfirmed salon message back in the composer (WP-OFF-2). */
    onTakeBackSend?: (messageId: string) => void;
    /** Whether the viewer may delete other members' messages here (`channel.moderate`). */
    canModerate?: boolean;
    /** This conversation's nickname scope: a sender's nickname set here replaces their name. */
    nicknameScope?: string | null;
    /** Called when the author chooses to edit a message; the edit happens in the composer. */
    onBeginEdit?: (messageId: string, text: string, captionOnly?: boolean) => void;
    /** Callback to toggle a message's pinned state. Omit to hide the pin action. */
    onTogglePin?: (messageId: string) => void;
    /**
     * A conversation reel's viewer met its `410` at `atMs`: record it on the message's local row,
     * so its tile reads the tombstone across reloads (RC-6). Omit: the tile still draws it for
     * this mount.
     */
    onReelPurged?: (messageId: string, atMs: number, conversationId: string) => void;
    /** The conversation these rows belong to, handed to each bubble so a reel viewer keeps it at open. */
    conversationId?: string;
    /**
     * Where the viewer stands for pinning (`mayPinMessage`): the action is handed to the bubbles
     * only when the rule lets the viewer pin here. Absent = no ranks (DM, group).
     */
    pinStanding?: PinStanding;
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
    /** IDs of pinned messages in this conversation. */
    pinnedIds?: string[];
    /** Timestamp (ms) when the current conversation was opened; messages newer than this animate in. */
    switchTime: number;
    /** ID of the currently authenticated user, used to determine message ownership. */
    currentUserId?: string;
    /** When true, suppresses sender names (conversation is 1-to-1). */
    isDirect?: boolean;
    /** When true, enables mobile-specific interactions in message bubbles. */
    isMobile?: boolean;
    /**
     * The conversation's read state - one instant per participant. Who has read a given message is
     * DERIVED from it here rather than stored on the message, so there is one copy of the fact.
     */
    readWatermarks?: ReadWatermarks;
    /** The same read state on the server's clock (`readState.ts`); a row is read by either map. */
    serverReadWatermarks?: ReadWatermarks;
    /**
     * Groups and salons: message id -> the members whose head sits under it (`seenByAnchors`, over
     * the WHOLE conversation). When given, it replaces the DM receipt under the sender's own last
     * read message, so the two shapes never draw together.
     */
    seenBy?: Map<string, string[]>;
    /** A DM: the id of the own message carrying the "Lu" marker (`dmReadAnchorId`), or null. */
    dmReadAnchor?: string | null;
  }

  let {
    visibleMessageGroups,
    isLoadingOlder = false,
    searchQuery = '',
    messageReactions,
    onReply,
    onForward,
    onNavigateToMessage,
    onReact,
    onVotePoll,
    onClosePoll,
    onDelete,
    onDeleteReelEverywhere,
    onRetrySend,
    onDiscardSend,
    onTakeBackSend,
    canModerate = false,
    nicknameScope = null,
    onBeginEdit,
    onTogglePin,
    onReelPurged,
    conversationId,
    pinStanding = { inChannel: false, canModerate: false },
    onJoinChannel,
    onCallBack,
    offerHistoryTo,
    onSendHistory,
    pinnedIds = [],
    switchTime,
    currentUserId = '',
    isDirect = false,
    isMobile = false,
    readWatermarks,
    serverReadWatermarks,
    seenBy,
    dmReadAnchor = null,
  }: Props = $props();

  /** Everyone who has read `msg`, its author excluded. */
  const readersOfMessage = (msg: ChatMessage): string[] =>
    readersOf(msg, readWatermarks, serverReadWatermarks);

  /** The messages the thread holds: the only place a quote may look for its original. */
  const heldMessages = $derived(
    new Map(visibleMessageGroups.filter(isMessageGroupRow).map((g) => [g.message.id, g.message]))
  );

  // A quoted parent the thread does not hold may still be deleted at rest (a reload, a deletion
  // that landed while closed): ask the store once per parent, and the quote follows the answer.
  $effect(() => {
    if (!conversationId) return;
    const unheld = new SvelteSet<string>();
    for (const g of visibleMessageGroups) {
      if (!isMessageGroupRow(g)) continue;
      const qid = quotedIdOf(g.message);
      if (qid && !heldMessages.has(qid)) unheld.add(qid);
    }
    if (unheld.size > 0) void resolveDeletedQuoteParents(conversationId, [...unheld]);
  });

  /**
   * The thread as it is drawn: the messages of one multi-media send collapse into ONE row (the lead,
   * carrying the stack), the other members are not rows. `heldMessages` above still sees them all.
   */
  const collapsed = $derived(collapseMediaBatches(visibleMessageGroups));
  const rows = $derived(collapseDeviceAddedRuns(collapsed.rows));

  /** Member message id -> its stack's lead id: a hidden member's receipt and status land on the lead. */
  const leadOfMember = $derived(
    new Map(
      [...collapsed.stacks.values()].flatMap((stack) =>
        stack.members.map(({ message }) => [message.id, stack.leadId] as const)
      )
    )
  );
  const rowIdOf = (id: string | null): string | null => (id ? (leadOfMember.get(id) ?? id) : null);

  /** The heads sitting under any member of the stack `leadId` (or under the lone message). */
  const seenByRow = (msg: ChatMessage): string[] => {
    const stack = collapsed.stacks.get(msg.id);
    const ids = stack ? stack.members.map(({ message }) => message.id) : [msg.id];
    return [...new Set(ids.flatMap((id) => seenBy?.get(id) ?? []))];
  };

  /** The emojis the reader already put on a send (any member): highlights the viewer's reaction bar. */
  const reactedByMe = (reactions: MessageReaction[]): string[] =>
    activeReactions(reactions)
      .filter((r) => r.userId === currentUserId)
      .map((r) => r.emoji);

  /**
   * The delete a row offers. A send behaves like ONE message (owner, 2026-12-09), so deleting the
   * stack deletes EVERY member, once each through the ordinary delete path, in thread order: no
   * member is left to re-stack under a new lead. Offered only when no member still awaits its server
   * id (a delete cannot name it yet), exactly as for a single message.
   */
  function deleteHandlerFor(
    msg: ChatMessage,
    stack: MediaBatchStack | undefined
  ): ((messageId: string) => void) | undefined {
    if (!onDelete) return undefined;
    if (!stack) return msg.awaitingServerId ? undefined : onDelete;
    if (stack.members.some(({ message }) => message.awaitingServerId)) return undefined;
    return () => void deleteStackMembers(stack, onDelete);
  }

  const pinnedSet = $derived(new Set(pinnedIds));

  let resolvedSenderNames = $state<Record<string, string>>({});

  // Last message sent by the current user (Send / Sent status).
  const lastOwnMessageId = $derived(
    [...visibleMessageGroups]
      .reverse()
      .find(
        (g): g is MessageGroupMessageRow =>
          isMessageGroupRow(g) && g.message.isOwn && !g.message.isSystem
      )?.message.id ?? null
  );

  // The "Lu" marker of a DM: under the newest message the peer read, computed by the parent over
  // the whole conversation (`dmReadAnchorId`) - never the last own message that has a reader.
  const lastReadOwnMessageId = $derived(seenBy ? null : dmReadAnchor);

  $effect(() => {
    const senderIds = new SvelteSet<string>();
    for (const group of visibleMessageGroups) {
      if (!isMessageGroupRow(group) || group.message.isOwn || group.message.isSystem) {
        continue;
      }
      senderIds.add(group.message.senderId);
    }

    for (const senderId of senderIds) {
      if (!resolvedSenderNames[senderId]) {
        const cached = getUserDisplayNameSync(senderId, senderId);
        if (cached !== senderId) {
          resolvedSenderNames = { ...resolvedSenderNames, [senderId]: cached };
        }
      }
      resolveUserDisplayName(senderId).then((resolved) => {
        if (!resolved || resolvedSenderNames[senderId] === resolved) return;
        resolvedSenderNames = { ...resolvedSenderNames, [senderId]: resolved };
      });
    }
  });
</script>

{#if isLoadingOlder}
  <div class="flex justify-center py-3">
    <LoaderCircle size={18} class="text-text-muted animate-spin" />
  </div>
{/if}

<!-- NO TRAILING SPACE HERE: the clearance above the composer belongs to the thread's LAST row, which
     is the typing indicator's permanent wrapper in ChatArea, not this block (chatTypingBubble.test). -->
<div class="flex flex-col gap-1">
  {#each
    rows as group, index (group?.type === 'message'
      ? collapsed.stacks.get(group.message?.id)
        ? `batch-${collapsed.stacks.get(group.message.id)?.members[0]?.media.batchId}`
        : (group.message?.renderKey ?? group.message?.id)
      : `${group?.type ?? ''}-${index}`)
  }
    <!-- Svelte 5 teardown race: group can be null when the {#key} parent destroys this component
         while the {#each} key expression is still being evaluated. All accesses use ?. -->
    <!-- Date and hour separators: ONE plain muted style, as Messenger draws them (design audit Q6). -->
    {#if group?.type === 'date_separator'}
      <div class="my-4 flex justify-center">
        <div data-chat-date-separator={group.date} class="text-text-muted text-2xs font-medium">
          {group.date}
        </div>
      </div>

      <!-- Time separator (hour). -->
    {:else if group?.type === 'time_separator'}
      <div class="my-3 flex justify-center">
        <div class="text-text-muted text-2xs font-medium">
          {group.time}
        </div>
      </div>

      <!-- Message -->
    {:else if group?.type === 'message' && group.message}
      {const msg = $derived(group.message)}
      {const stack = $derived(collapsed.stacks.get(msg.id))}
      {const reactions = $derived(
        stack
          ? stackReactions(stack, (id) => messageReactions?.get(id))
          : messageReactions?.get(msg.id) || []
      )}
      {const prevGroup = $derived(index > 0 ? rows[index - 1] : null)}
      {const prevMsg = $derived(prevGroup?.type === 'message' ? prevGroup.message : null)}
      {const nextGroup = $derived(index < rows.length - 1 ? rows[index + 1] : null)}
      {const nextMsg = $derived(nextGroup?.type === 'message' ? nextGroup.message : null)}
      {const continuesFromPrev = $derived(
        !!prevMsg &&
          !msg.isSystem &&
          !prevMsg.isSystem &&
          prevMsg.senderId === msg.senderId &&
          prevMsg.isOwn === msg.isOwn
      )}
      {const continuesToNext = $derived(
        !!nextMsg &&
          !msg.isSystem &&
          !nextMsg.isSystem &&
          nextMsg.senderId === msg.senderId &&
          nextMsg.isOwn === msg.isOwn
      )}
      {const groupPosition = $derived(
        continuesFromPrev
          ? continuesToNext
            ? 'middle'
            : 'end'
          : continuesToNext
            ? 'start'
            : 'single'
      )}
      {const showSender = $derived(
        !msg.isOwn && !isDirect && groupPosition !== 'middle' && groupPosition !== 'end'
      )}

      {#if msg.isSystem}
        <div class="my-3 flex justify-center">
          <MessageBubble
            messageId={msg.id}
            {nicknameScope}
            senderId={msg.senderId}
            content={msg.content}
            timestamp={messageDate(msg)}
            isOwn={msg.isOwn}
            isSystem={msg.isSystem}
            restoredUnverified={msg.restoredUnverified}
            replyTo={msg.replyTo}
            {reactions}
            onReply={onReply ? () => onReply?.(msg) : undefined}
            onForward={onForward ? () => onForward?.(msg) : undefined}
            {onJoinChannel}
            {onCallBack}
            {offerHistoryTo}
            {onSendHistory}
            {onReact}
            {currentUserId}
            shouldAnimate={messageTime(msg) > switchTime}
            {isMobile}
          />
        </div>
      {:else}
        <!--
          `data-own` EXPOSES THE AUTHORSHIP THE ROW ALREADY RENDERS, so it can be read rather than
          inferred. Own-ness reaches the DOM only as a layout class (`justify-end`), and a check that
          asserts on that is asserting on styling: a Tailwind change would break it while the product
          still rendered authorship perfectly. MULTI-1 asks whether a message sent from one device
          shows up as OWN on the account's other device, which is a question about this exact bit.
          Same role and same convention as `data-mention-id` on a mention chip.
        -->
        <div
          data-own={msg.isOwn}
          class="flex gap-2.5 {msg.isOwn ? 'justify-end' : 'justify-start'} w-full"
        >
          <!-- Sender avatar (received messages only). -->
          {#if !msg.isOwn}
            <div class="flex w-8 shrink-0 flex-col justify-end pb-1">
              {#if groupPosition === 'end' || groupPosition === 'single'}
                <ProfileLink userId={msg.senderId} class="flex">
                  <Avatar userId={msg.senderId} size="sm" />
                </ProfileLink>
              {/if}
            </div>
          {/if}

          <!-- Bubble + sender name container. -->
          <div
            class="flex min-w-0 flex-col {msg.isOwn
              ? 'items-end'
              : 'items-start'} max-w-[85%] md:max-w-[70%] lg:max-w-[65%]"
          >
            <!-- Sender name. -->
            {#if showSender && !msg.isSystem}
              <div class="text-text-muted text-2xs mb-1 px-1 font-bold">
                {#snippet senderName()}
                  <EmojiText
                    text={getUserFirstNameSync(
                      msg.senderId,
                      resolvedSenderNames[msg.senderId] || m.user_unknown_label(),
                      nicknameScope ?? undefined
                    )}
                  />
                {/snippet}
                {#if isAbsentUser(msg.senderId)}
                  {@render senderName()}
                {:else}
                  <a
                    href={profileHref(msg.senderId)}
                    class="hover:text-text-main focus-visible:ring-accent-icon rounded-sm transition-colors outline-none focus-visible:ring-2"
                    data-sender-profile-link={msg.senderId}
                    onclick={(e) => e.stopPropagation()}
                  >
                    {@render senderName()}
                  </a>
                {/if}
              </div>
            {/if}

            <MessageBubble
              messageId={msg.id}
              {nicknameScope}
              senderId={msg.senderId}
              content={msg.content}
              timestamp={messageDate(msg)}
              isOwn={msg.isOwn}
              isSystem={msg.isSystem}
              replyTo={msg.replyTo}
              replyToMedia={quotedVisualMedia(heldMessages, quotedIdOf(msg) ?? '')}
              replyToDeleted={isQuoteParentDeleted(
                conversationId,
                quotedIdOf(msg),
                heldMessages.get(quotedIdOf(msg) ?? '')
              )}
              {reactions}
              readBy={readersOfMessage(msg)}
              isLastOwn={msg.id === rowIdOf(lastOwnMessageId)}
              isReadReceiptAnchor={msg.id === rowIdOf(lastReadOwnMessageId)}
              mediaStack={collapsed.stacks.get(msg.id)}
              stackMine={stack ? reactedByMe(reactions) : undefined}
              isEdited={msg.isEdited}
              restoredUnverified={msg.restoredUnverified}
              reelPurgedAt={msg.mediaPurgedAt}
              {onReelPurged}
              {conversationId}
              everyoneHonoured={
                everyoneMentionOf(
                  conversationId !== undefined && isChannelConversationId(conversationId),
                  msg.everyoneVouched === true
                ) === 'honoured'
              }
              editedAt={msg.editedAt}
              isDeleted={msg.isDeleted}
              status={msg.status}
              {groupPosition}
              senderHeaderShown={showSender}
              {onJoinChannel}
              {onCallBack}
              {offerHistoryTo}
              {onSendHistory}
              onReply={onReply && !msg.awaitingServerId ? () => onReply?.(msg) : undefined}
              onForward={onForward && !msg.awaitingServerId ? () => onForward?.(msg) : undefined}
              {onNavigateToMessage}
              onReact={msg.awaitingServerId ? undefined : onReact}
              onVotePoll={msg.awaitingServerId ? undefined : onVotePoll}
              onClosePoll={msg.awaitingServerId ? undefined : onClosePoll}
              onDelete={deleteHandlerFor(msg, stack)}
              onDeleteOne={msg.awaitingServerId ? undefined : onDelete}
              onDeleteReelEverywhere={msg.awaitingServerId ? undefined : onDeleteReelEverywhere}
              {canModerate}
              onBeginEdit={msg.awaitingServerId ? undefined : onBeginEdit}
              onTogglePin={
                mayPinMessage(pinStanding) && !msg.awaitingServerId ? onTogglePin : undefined
              }
              onRetry={
                salonEchoSettleable(msg, textWaitOf) && onRetrySend
                  ? () => onRetrySend?.(msg.id)
                  : undefined
              }
              onDiscard={
                salonEchoSettleable(msg, textWaitOf) && onDiscardSend
                  ? () => onDiscardSend?.(msg.id)
                  : undefined
              }
              onRestore={
                msg.awaitingServerId && msg.status === 'unconfirmed' && onTakeBackSend
                  ? () => onTakeBackSend?.(msg.id)
                  : undefined
              }
              pinned={pinnedSet.has(msg.id)}
              {currentUserId}
              shouldAnimate={messageTime(msg) > switchTime}
              searchTerm={searchQuery}
              {isMobile}
            />
          </div>
        </div>
        {#if seenByRow(msg).length > 0}
          <!-- Who stopped reading HERE, whoever wrote it: the Messenger placement, right-aligned
               under the row whichever side the bubble is on. -->
          <div data-seen-by={msg.id} class="flex w-full justify-end px-0.5">
            <SeenByHeads readers={seenByRow(msg)} {nicknameScope} />
          </div>
        {/if}
      {/if}
    {/if}
  {/each}
</div>
