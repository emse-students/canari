<script lang="ts">
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { Hash } from '@lucide/svelte';
  import type { ConversationType } from '$lib/types';
  import Avatar from '../shared/Avatar.svelte';
  import GroupAvatar from '../shared/GroupAvatar.svelte';
  import { getPreviewText, parseEnvelope } from '$lib/envelope';
  import { presenceMap, watchUsers, unwatchUsers } from '$lib/stores/presenceStore';
  import { extractMentionUserIds } from '$lib/utils/mentions';
  import {
    getUserDisplayNameSync,
    peekUserDisplayName,
    resolveUserDisplayName,
  } from '$lib/utils/users/displayName';
  import { Log } from '$lib/utils/Log';
  import { noticeUserIds } from '$lib/utils/chat/noticeText';
  import { visibleNickname } from '$lib/utils/users/conversationNicknames.svelte';
  import { isCanonicalDirectKey } from '$lib/utils/chat/conversations';
  import { m } from '$lib/paraglide/messages';
  import { timeAgo } from '$lib/utils/time';
  import { minuteNow } from '$lib/utils/minuteClock.svelte';
  import { canAnswerJoinRequests, pendingJoinRequests } from '$lib/utils/chat/joinRequests.svelte';

  interface Props {
    /**
     * The MLS groupId this tile stands for, published as the value of the `data-conversation-tile`
     * hook below. It is the only stable identity a tile has: `contactName` is a peer id for a DM and
     * a display NAME for a group, and a name is neither unique nor the thing a server list is keyed
     * by. The cross-client campaign needs the two to be joinable - see the hook's comment.
     */
    conversationId: string;
    /** Raw contact/user ID used for presence lookup and direct-message routing. */
    contactName: string;
    /** Human-readable display name shown in the tile. */
    displayName: string;
    /**
     * Whether {@link displayName} is a real name rather than the "unknown user" placeholder.
     * When `false`, the tile ignores it and shows its own asynchronously resolved name instead -
     * a placeholder is non-empty, so without this flag it would win over the real answer forever.
     */
    displayNameResolved?: boolean;
    /**
     * Type of conversation, determines avatar and presence display logic. `self` ("Mes notes") draws
     * the bookmark and, with no message yet, says where it is visible instead of the E2E line.
     */
    conversationType?: ConversationType;
    /** Serialised envelope of the last message, used to render the preview text. */
    lastMessage?: string;
    /** Whether the MLS session for this conversation is fully established. */
    isReady: boolean;
    /**
     * Whether the conversation is removed (deleted by a peer / exclusion / pending local
     * deletion). A `removed` group is NOT syncing: the "Sync" badge is not shown (misleading -
     * the group is dead, not in transit). Defaults to `false`.
     */
    isRemoved?: boolean;
    /**
     * Whether this account's seat is an invitation-link ask no member has answered and this device
     * was never in the group (`isNeverAdmitted`). Such a conversation has no channel at all, so the
     * tile says it waits for a member rather than "E2E channel established". Defaults to `false`.
     */
    awaitingAdmission?: boolean;
    /** Whether this tile is the currently active conversation. */
    isSelected: boolean;
    /** Number of unread messages to display as a badge. */
    unreadCount?: number;
    /** Optional media ID for the group avatar image. Ignored for channels (name only, no avatar). */
    imageMediaId?: string | null;
    /** True for a group with no name of its own: its avatar draws member faces, not the group icon. */
    unnamedGroup?: boolean;
    /**
     * When the newest message was sent (ms epoch, `conversationRecency`), shown right-aligned on the
     * name line through `timeAgo`. Absent or 0 for a conversation with no message: no time is drawn.
     */
    lastActivityAt?: number;
    /**
     * A salon row of the home card draws its COMMUNITY's avatar instead of the bare `#` (the sidebar,
     * which already sits under the community, passes nothing and keeps the `#`). Channels only.
     */
    communityAvatar?: { id: string; imageMediaId: string | null; name: string };
    /**
     * What the row says when no message is loaded, in place of the "E2E channel established" line
     * (true of a conversation, and a claim a salon row has no business making). Absent keeps it.
     */
    previewFallback?: string;
    /** Callback fired when the user clicks the tile. */
    onClick: () => void;
  }

  let {
    conversationId,
    contactName,
    displayName,
    displayNameResolved = true,
    conversationType = 'group',
    lastMessage,
    isReady,
    isRemoved = false,
    awaitingAdmission = false,
    isSelected,
    unreadCount = 0,
    imageMediaId = null,
    unnamedGroup = false,
    lastActivityAt = 0,
    communityAvatar,
    previewFallback,
    onClick,
  }: Props = $props();

  /**
   * HOW MANY PEOPLE ASK TO JOIN THIS CONVERSATION, for the member who can answer. Derived from the
   * asks store - the same one the card in the thread is drawn from - so the dot and the card agree
   * and both leave with the ask. Client-only; the preview stays the last message. Counted only while
   * something can answer (`canAnswerJoinRequests`), like the card.
   */
  const pendingAsks = $derived(
    canAnswerJoinRequests()
      ? pendingJoinRequests().filter((r) => r.groupId === conversationId).length
      : 0
  );

  /** The relative time of the last message, empty when the conversation has none. */
  const timeLabel = $derived.by(() => {
    if (lastActivityAt <= 0) return '';
    minuteNow(); // re-read every minute so "3 min" advances on its own
    return timeAgo(new Date(lastActivityAt).toISOString());
  });

  // Only direct conversations have a real peer user ID - group/channel names are
  // display names, not user IDs, so we must not use them for presence or avatars.
  const isDirect = $derived(conversationType === 'direct');

  let previewText = $state<string | null>(null);
  let isOnline = $derived(isDirect ? $presenceMap[contactName] || false : false);
  let resolvedDisplayName = $state('');

  /**
   * A DM is titled by its peer, and the peer may carry a nickname IN THIS conversation ("Modifier
   * les pseudos"): the tile is that conversation's own row, so it names the peer as the thread does.
   */
  const peerNickname = $derived(isDirect ? visibleNickname(conversationId, contactName) : null);

  const effectiveDisplayName = $derived(
    peerNickname ??
      (displayNameResolved &&
      displayName &&
      displayName !== contactName &&
      !(isDirect && isCanonicalDirectKey(displayName))
        ? displayName
        : resolvedDisplayName)
  );

  $effect(() => {
    // Only poll presence for real user IDs (direct conversations). AN EFFECT, NOT `onMount`: a tile
    // the list reuses for another row, or whose peer resolves after mount, moves its watch with the
    // props instead of watching the first peer for ever (review of #2618, 2026-10-27).
    // The teardown names the peer it watched, captured here: a prop read in a teardown can re-run a
    // parent derived with stale values and rewire it (frontend/architecture, on teardowns).
    if (isDirect && contactName) {
      const watched = contactName;
      watchUsers([watched]);
      return () => unwatchUsers([watched]);
    }
  });

  $effect(() => {
    if (isDirect) {
      resolvedDisplayName = getUserDisplayNameSync(contactName, displayName);
      resolveUserDisplayName(contactName).then((resolved) => {
        if (resolved) resolvedDisplayName = resolved;
      });
    } else {
      resolvedDisplayName = displayName || contactName;
    }
  });

  $effect(() => {
    const raw = lastMessage;
    if (!raw) {
      previewText = null;
      return;
    }
    const env = parseEnvelope(raw);
    previewText = getPreviewText(env);

    const source = env.kind === 'text' ? env.text : env.kind === 'media' ? (env.caption ?? '') : '';
    // A notice row names its people by id: they are resolved like a mention, then it is redrawn.
    const noticeIds = env.kind === 'system' && env.notice ? noticeUserIds(env.notice) : [];
    const nameIds = [...extractMentionUserIds(source), ...noticeIds];
    if (nameIds.length === 0) return;

    void Promise.all(nameIds.map((id) => resolveUserDisplayName(id))).then(() => {
      if (lastMessage !== raw) return;
      previewText = getPreviewText(parseEnvelope(raw));
      // Resolution is over and a notice still has a name unknown: it failed, and the row keeps
      // the writer-language stored sentence - the one case worth a line.
      if (noticeIds.some((id) => peekUserDisplayName(id) === null)) {
        Log.w(
          'NOTICE_PREVIEW',
          `list preview of a notice kept its stored sentence: a name did not resolve (${conversationId})`
        );
      }
    });
  });
</script>

<!--
  `data-conversation-tile`, `data-ready` and `data-removed` exist for the cross-client campaign, and
  they are not decoration either: the ONLY on-screen statement that a conversation is not joined on
  this device is the amber badge, whose text is a Paraglide message. A rig counting those rows by it
  would be measuring the translation - it silently counts zero the day the string changes or the
  locale differs, and "no row is syncing" is exactly the answer that makes a HEAL check pass while
  the app is broken. The same reasoning already put `.sidebar-panel` on the list around it.

  THE HOOK CARRIES THE groupId, AND WITHOUT IT ONE QUESTION CANNOT BE ASKED AT ALL: which of the
  amber rows is a group somebody currently online could actually serve. A responder can only answer
  for a group it is a member of, and on the campaign account the owner holds eleven while the peer
  that shares the most shares two - so "every row healed" is unreachable with a peer responder
  however correct the app is, and a rig with no per-row identity can only record that as a product
  FAIL (measured 2026-08-28). Selectors are unaffected: `[data-conversation-tile]` matches on the
  attribute's presence, not on it being empty.

  Three separate attributes rather than one status word because `isReady` and `isRemoved` are
  independent facts with opposite meanings: a removed group is dead, not in transit, and folding
  them into one value is how a permanent placeholder gets read as a heal in progress.

  `data-selected` IS THE SAME ARGUMENT ABOUT A DIFFERENT SENTENCE: until 2026-08-29 the only
  statement this tile made that it had received a click was the SELECTED STYLE, a Tailwind class
  string. HEAL-NEW-15 asks whether an amber sidebar still answers a click at all - a list that does
  not react is the finding - and a reader matching that class string would report "the app froze"
  the day the selected style is restyled, which is the badge mistake in another costume. Selection
  is a fact the component already holds; published, it survives a repaint.
-->
<button
  onclick={onClick}
  data-conversation-tile={conversationId}
  data-ready={isReady}
  data-removed={isRemoved}
  data-awaiting-admission={awaitingAdmission}
  data-selected={isSelected}
  class="group focus-visible:ring-accent-icon flex h-18 w-full items-center gap-3 rounded-2xl px-3 text-left transition-all duration-200 outline-none focus-visible:ring-2 active:scale-[0.98] {isSelected
    ? 'bg-cn-surface border border-black/5 shadow-sm dark:border-white/10 '
    : unreadCount > 0
      ? 'hover:bg-cn-surface border border-transparent bg-white/30 dark:hover:bg-white/10'
      : 'hover:bg-cn-surface border border-transparent dark:hover:bg-black/20'} animate-rise-in"
>
  <!-- Avatar / group icon zone -->
  <div class="relative shrink-0">
    {#if isDirect}
      <Avatar userId={contactName} size="xl" fallbackLabel={effectiveDisplayName} />
      {#if isOnline}
        <span
          class="absolute right-0 bottom-0 block h-3.5 w-3.5 rounded-full bg-green-500 shadow-sm ring-2 ring-white dark:ring-zinc-900"
        ></span>
      {/if}
    {:else if conversationType === 'channel' && communityAvatar}
      <GroupAvatar
        id={communityAvatar.id}
        imageMediaId={communityAvatar.imageMediaId}
        name={communityAvatar.name}
        size="xl"
      />
    {:else if conversationType === 'channel'}
      <div class="text-text-muted flex h-14 w-14 items-center justify-center">
        <Hash size={22} strokeWidth={2.5} />
      </div>
    {:else if conversationType === 'self'}
      <div data-self-conversation-icon>
        <Avatar userId={contactName} size="xl" fallbackLabel={displayName} />
      </div>
    {:else}
      <GroupAvatar
        id={conversationId}
        {imageMediaId}
        name={displayName}
        size="xl"
        unnamed={unnamedGroup}
      />
    {/if}
  </div>

  <!-- Info zone (name, preview, badges) -->
  <div class="flex min-w-0 flex-1 flex-col justify-center">
    <div class="mb-0.5 flex items-center justify-between gap-3">
      <!-- Conversation name -->
      <span
        class="text-text-main truncate text-sm {unreadCount > 0 ? 'font-bold' : 'font-semibold'}"
      >
        <EmojiText text={effectiveDisplayName} />
      </span>

      <!-- Time of the last message, then the badges (join asks, unread) -->
      <div class="flex shrink-0 items-center gap-2">
        {#if timeLabel}
          <span
            class="text-xs {unreadCount > 0 ? 'text-text-main font-semibold' : 'text-text-muted'}"
            data-conversation-time
          >
            {timeLabel}
          </span>
        {/if}
        <!--
          NO BADGE FOR "NOT JOINED YET", AND THAT IS A PRODUCT DECISION (user, 2026-09-04): *"tu
          peux le laisser dans les logs. L'utilisateur doit voir le moins possible qu'il se passe des
          choses, d'où l'absence de badge ou de bandeau à part être en cours de réception."*

          This slot held an amber "Sync" chip on `lifecycle !== 'active'` - a state the reader can do
          nothing about, and one that resolves ITSELF: a device holding a roster seat with nothing
          behind it joins the group by external commit on its own next pass, with no member involved.
          So the chip announced machinery, in the one place a person is only scanning names. The one
          progress the product does show is the catch-up banner in `ChatArea`, which is about
          messages arriving - something the reader is actually waiting for.

          `data-ready` and `data-removed` on the button below are UNAFFECTED: they are invisible to a
          reader and are what the cross-client rig has always measured, having been told from the
          start never to read this badge.
        -->
        {#if pendingAsks > 0}
          <span
            class="text-2xs bg-accent text-on-accent inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 font-bold shadow-sm"
            data-join-asks={pendingAsks}
            role="img"
            aria-label={m.join_request_pending_badge_label({ count: pendingAsks })}
          >
            {pendingAsks > 9 ? '9+' : pendingAsks}
          </span>
        {/if}
        {#if unreadCount > 0}
          <span
            class="text-2xs inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-red-500 px-1.5 font-bold text-white shadow-sm shadow-red-500/20"
            aria-label={m.chat_unread_messages_label({ count: unreadCount })}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        {/if}
      </div>
    </div>

    <!-- Last message preview -->
    <div
      class="mt-0.5 truncate text-sm {unreadCount > 0
        ? 'text-text-main font-bold'
        : 'text-text-muted'}"
    >
      <EmojiText
        text={awaitingAdmission
          ? m.chat_awaiting_admission_preview()
          : previewText ||
            (conversationType === 'self'
              ? m.conversation_self_subtitle()
              : (previewFallback ?? m.chat_e2e_established_preview()))}
      />
    </div>
  </div>
</button>
