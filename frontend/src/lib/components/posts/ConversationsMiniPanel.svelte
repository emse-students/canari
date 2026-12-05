<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { getStorage, type ConversationMeta } from '$lib/db';
  import type { Conversation } from '$lib/types';
  import { getSavedUserId } from '$lib/stores/user';
  import { isDeletedAccountHere } from '$lib/utils/deletedAccountMarker';
  import {
    compareConversationRecency,
    conversationRecency,
    type RecencyFields,
    resolveStoredConversationPresentation,
    resolveConversationListPresentation,
  } from '$lib/utils/chat/conversations';
  import ConversationTile from '$lib/components/chat/ConversationTile.svelte';
  import { MessageCircle, ChevronRight, LoaderCircle } from '@lucide/svelte';
  import {
    globalChannels,
    globalConvs,
    globalSession,
  } from '$lib/stores/globalChatSingleton.svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
  import { isHiddenFromList, loadHiddenUnopenable } from '$lib/utils/chat/noHolder.svelte';
  import { isNeverAdmitted } from '$lib/utils/chat/admissionState';
  import { previewContentOf } from '$lib/utils/chat/listPreview';
  import { m } from '$lib/paraglide/messages';
  import { requestConversationOpening } from '$lib/utils/chat/selectionAcrossReload';
  import { noteReaderGesture } from '$lib/utils/chat/readerGesture';
  import { chatDeepLinkRoute } from '$lib/utils/chat/notificationRouting';
  import { recentSalonRows, type RecentSalonRow } from '$lib/utils/chat/recentSalonRows';
  import { isSalonMuted } from '$lib/utils/chat/salonUnread';

  interface ConvItem {
    meta: ConversationMeta;
    contactId: string;
    displayName: string;
    /** See `ConversationListPresentation.displayNameResolved` - false means it is a placeholder. */
    displayNameResolved: boolean;
    conversationType: 'direct' | 'group' | 'self' | 'channel';
    isReady: boolean;
    unreadCount: number;
    imageMediaId: string | null;
    lastMessageContent?: string;
    /** Newest message time (ms), for the tile's relative time. */
    lastActivityAt?: number;
    /** What the ONE list order reads (`compareConversationRecency`): the live row, or the stored one's facts. */
    order: RecencyFields & { id: string };
    /** Set on a SALON row: the community it belongs to, drawn as its avatar and named in its title. */
    salon?: RecentSalonRow;
  }

  let idbItems = $state<ConvItem[]>([]);
  let idbLoading = $state(true);

  function buildItemFromMeta(meta: ConversationMeta, uid: string): ConvItem {
    const pres = resolveStoredConversationPresentation(meta, uid);
    return {
      meta,
      contactId: pres.contactId,
      displayName: pres.displayName,
      displayNameResolved: pres.displayNameResolved,
      conversationType: pres.conversationType,
      isReady: meta.lifecycle === 'active',
      unreadCount: 0,
      imageMediaId: null,
      // A stored row holds no messages: the server's fact decides its tier, as for a live stub.
      order: {
        id: meta.id,
        messages: [],
        lastMessageAt: meta.updatedAt,
        startedAt: meta.startedAt,
        serverLastMessageAt: meta.serverLastMessageAt,
        // A legacy meta (no field) keeps its stored position, as `restoredConversationRow` does.
        hasRealMessage: meta.hasRealMessage ?? true,
      },
    };
  }

  function buildItemFromLive(
    key: string,
    conv: Conversation,
    uid: string,
    baseline?: ConvItem
  ): ConvItem {
    const pres = resolveConversationListPresentation(
      {
        id: conv.id,
        name: conv.name,
        contactName: conv.contactName,
        conversationType: conv.conversationType,
        directPeerId: conv.directPeerId,
        metaName: baseline?.meta.name,
        // ONLY A 1:1's PREVIOUS LABEL IS A FALLBACK. A group's baseline label may be a COMPUTED one
        // (the generic word, drawn before its tree was read): fed back in as a name it would win
        // over the members' first names for the whole session. `metaName` already carries the
        // stored name of a named group.
        fallbackDisplayName:
          baseline?.conversationType === 'direct' ? baseline.displayName : undefined,
      },
      uid
    );
    return {
      meta: {
        id: key,
        name: conv.name,
        lifecycle: conv.lifecycle,
        updatedAt: conversationRecency(conv) || (baseline?.meta.updatedAt ?? 0),
        awaitingAdmission: conv.awaitingAdmission === true,
      },
      contactId: pres.contactId,
      displayName: pres.displayName,
      displayNameResolved: pres.displayNameResolved,
      conversationType: pres.conversationType,
      isReady: conv.lifecycle === 'active',
      unreadCount: conv.unreadCount ?? baseline?.unreadCount ?? 0,
      imageMediaId: conv.imageMediaId ?? baseline?.imageMediaId ?? null,
      // Only device lines loaded: the baseline's preview, never an empty row.
      lastMessageContent:
        (conv.messages?.length > 0 ? previewContentOf(conv.messages) : undefined) ??
        baseline?.lastMessageContent,
      lastActivityAt:
        conv.messages?.length > 0 ? conversationRecency(conv) : baseline?.lastActivityAt,
      order: conv,
    };
  }

  /**
   * A salon's row: the salon beside its community, the community's avatar, and the preview ONLY when
   * a row of the salon is already decrypted in memory (a salon's messages are not kept on the device,
   * so the list never reads or opens one for this card).
   */
  function buildItemFromSalon(row: RecentSalonRow): ConvItem {
    const { conv } = row;
    return {
      meta: {
        id: row.key,
        name: row.salonName,
        lifecycle: conv.lifecycle,
        updatedAt: conversationRecency(conv),
        awaitingAdmission: false,
      },
      contactId: row.key,
      displayName: m.post_conversations_salon_title({
        salon: row.salonName,
        community: row.communityName,
      }),
      displayNameResolved: true,
      conversationType: 'channel',
      isReady: true,
      unreadCount: conv.unreadCount ?? 0,
      imageMediaId: null,
      lastMessageContent: conv.messages?.length > 0 ? previewContentOf(conv.messages) : undefined,
      lastActivityAt: conversationRecency(conv),
      order: conv,
      salon: row,
    };
  }

  /**
   * Merge the IndexedDB baseline with the live globalConvs map.
   *
   * The baseline only seeds the list before the live map is authoritative (avoids a flash on
   * a cold /posts load). Once conversations have been restored, the live map is the sole
   * source of membership, so deletions disappear immediately instead of being resurrected
   * from the stale onMount snapshot.
   */
  const displayItems = $derived.by(() => {
    const uid = globalSession.userId ?? getSavedUserId() ?? '';
    if (!uid) return [];

    const liveAuthoritative = globalSession.isLoggedIn && globalConvs.conversationsRestored;
    const byId = new SvelteMap<string, ConvItem>();

    if (!liveAuthoritative) {
      for (const item of idbItems) {
        byId.set(item.meta.id, item);
      }
    }

    if (globalSession.isLoggedIn) {
      for (const [key, conv] of globalConvs.conversations.entries()) {
        if (isChannelConversationId(key) || isChannelConversationId(conv.id)) continue;
        const baseline = byId.get(key);
        byId.set(key, buildItemFromLive(key, conv, uid, baseline));
      }
      // THE SALONS JOIN THE SAME LIST, in the same order (see `recentSalonRows`): no second fetch,
      // the rows are the ones the communities already keep in the map.
      for (const row of recentSalonRows(
        globalConvs.conversations.entries(),
        globalChannels.channelWorkspaces,
        isSalonMuted
      )) {
        byId.set(row.key, buildItemFromSalon(row));
      }
    }

    return [...byId.values()]
      .sort((a, b) => compareConversationRecency(a.order, b.order))
      .slice(0, 20);
  });

  const isLoading = $derived(idbLoading && displayItems.length === 0);

  onMount(async () => {
    const uid = getSavedUserId();
    if (!uid) {
      idbLoading = false;
      return;
    }
    // A KILL BEFORE `clearAuth()` LEAVES THE SAVED USER AT A DELETED ACCOUNT, and this panel runs
    // with no login: opening its store would re-create `CanariDB_<id>` behind the owed wipe.
    if (isDeletedAccountHere(uid)) {
      console.warn(
        `[POSTS] ${uid.slice(0, 8)} was deleted from this device - its stored conversations are not opened`
      );
      idbLoading = false;
      return;
    }
    try {
      // ASK THE RUNTIME WHICH STORE THIS DEVICE HAS. This used to build an `IndexedDbStorage`
      // directly, which is the web backend: on a phone, where the real message store is SQLite, it
      // read an unrelated database and CREATED it by opening it. A Pixel 6a was measured on
      // 2026-08-28 holding 5.9 MB of `CanariDB_<userId>` that nothing on that platform deletes, so
      // the wrong store was also a store a revoked device kept.
      const storage = await getStorage(uid);
      const convos = await storage.getConversations();
      // No `.sort()` here: `getConversations` answers most-recently-updated first, on both
      // backends, and `db/conversationOrder.test.ts` pins it. This panel used to re-sort because the
      // web backend did not keep that promise - which is fixed at the store, so the compensation
      // went with it rather than being left as a second copy of the ordering rule.
      loadHiddenUnopenable(uid);
      idbItems = convos
        .filter((meta) => !isChannelConversationId(meta.id))
        .filter((meta) => !isHiddenFromList(meta.id, meta.lifecycle))
        .slice(0, 20)
        .map((meta) => buildItemFromMeta(meta, uid));
      // IT DOES NOT CLOSE, DELIBERATELY, AND ADDING A `close()` HERE WOULD BREAK THE LIVE SESSION.
      // `SqliteStorage.close()` closes the plugin's POOL for that path, and the pool is shared with
      // the chat session running behind this page - a reader would be tearing down the writer's
      // handle. The web backend has the opposite shape and its own connection, so the honest answer
      // is that the lifetime belongs to whoever opened the session, not to this panel.
    } catch (e) {
      // A reader that fails silently is a panel that renders empty and says nothing, which reads as
      // "no conversations" - the one answer it must not invent.
      console.warn('[POSTS] could not read the stored conversations for the mini panel:', e);
    } finally {
      idbLoading = false;
    }
  });

  function navigateToConversation(metaId: string) {
    // The reader's gesture first: an older landing, a carried restore or a running creation gives
    // way to it (`readerGesture.ts`), then the ask is written.
    noteReaderGesture({
      label: `${metaId.slice(0, 8)}...`,
      from: 'pending-open',
      releaseLanding: true,
    });
    requestConversationOpening(metaId, sessionStorage);
    // A salon lives under /communities, a conversation under /chat.
    void goto(resolve(chatDeepLinkRoute(metaId)));
  }
</script>

<!--
  THE CEILING IS THE SCROLLPORT'S, NOT THE WINDOW'S.

  It was `max-h-[calc(100vh-8rem)]`: a hand-written sum of the same distances `--app-content-top`
  now expresses, and 100vh is a WINDOW measurement while this panel lives inside
  `.page-scroll-wrap`, which begins below the brand bar. Measured on the live estate 2026-09-22 at
  1920x945: the scrollport is 872px and the column leaves 808 of it once its own
  `--page-column-top` gutter is taken off the top AND the bottom - against a ceiling of 817. So a
  panel with enough conversations to reach its maximum stood 9px proud of the column it sticks in,
  and lifted off the bottom on the way down.

  Stated from the tokens instead, so it cannot drift from the shell again: the scrollport is the
  viewport minus where the content starts, and the panel may have that minus its gutter twice -
  once for the sticky offset above it, once for the gutter below. The sticky offset IS
  `--page-column-top`, which is why the same token appears twice rather than a number appearing
  once (see the token's own comment: a sticky offset is the same distance as the padding above it,
  or the element moves by the difference).
-->
<aside
  class="bg-cn-surface sticky top-(--page-column-top) hidden max-h-[calc(var(--app-viewport-height,100dvh)-var(--app-content-top)-2*var(--page-column-top))] w-[22rem] shrink-0 flex-col self-start overflow-hidden rounded-2xl shadow-sm transition-all duration-300 xl:flex"
>
  <!-- Header. -->
  <div
    class="bg-cn-surface flex shrink-0 items-center justify-between border-b border-black/5 px-5 py-4 dark:border-white/10"
  >
    <div class="flex items-center gap-2.5">
      <div class="bg-accent/10 text-accent-text rounded-lg p-1.5">
        <MessageCircle size={16} strokeWidth={2.5} />
      </div>
      <span class="text-text-main text-sm font-bold">{m.post_conversations_panel_title()}</span>
    </div>
    <a
      href={resolve('/chat')}
      class="text-2xs text-accent-text focus-visible:ring-accent-icon flex items-center gap-0.5 rounded font-bold transition-colors outline-none focus-visible:ring-2"
    >
      {m.post_conversations_see_all_label()}
      <ChevronRight size={14} strokeWidth={2.5} />
    </a>
  </div>

  <!-- Conversation list. -->
  <div class="flex-1 overflow-y-auto py-2">
    {#if isLoading}
      <div class="text-text-muted flex flex-col items-center justify-center gap-3 py-10">
        <LoaderCircle size={24} class="text-accent-text animate-spin" />
        <span class="text-xs font-semibold">{m.common_loading_label()}</span>
      </div>
    {:else if displayItems.length === 0}
      <div class="animate-in fade-in slide-in-from-bottom-2 px-4 py-10 text-center duration-300">
        <div
          class="text-text-muted mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-black/5 opacity-60 shadow-inner dark:bg-white/5"
        >
          <MessageCircle size={24} strokeWidth={2} />
        </div>
        <p class="text-text-main mb-1 text-sm font-bold">{m.post_conversations_empty_title()}</p>
        <p class="text-text-muted mb-4 px-2 text-xs leading-relaxed font-medium">
          {m.post_conversations_empty_description()}
        </p>
        <a
          href={resolve('/chat')}
          class="bg-accent/10 text-accent-text hover:bg-accent/20 focus-visible:ring-accent-icon inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-xs font-bold transition-all outline-none focus-visible:ring-2 active:scale-95"
        >
          {m.chat_new_discussion_label()}
        </a>
      </div>
    {:else}
      <div class="animate-in fade-in flex flex-col px-2 duration-300">
        {#each displayItems as item (item.meta.id)}
          <ConversationTile
            conversationId={item.meta.id}
            contactName={item.contactId}
            displayName={item.displayName}
            displayNameResolved={item.displayNameResolved}
            conversationType={item.conversationType}
            lastMessage={item.lastMessageContent}
            isReady={item.isReady}
            awaitingAdmission={isNeverAdmitted(item.meta)}
            isSelected={false}
            unreadCount={item.unreadCount}
            imageMediaId={item.imageMediaId}
            lastActivityAt={item.lastActivityAt}
            communityAvatar={item.salon
              ? {
                  id: item.salon.communityAvatarSeed,
                  imageMediaId: item.salon.communityImageMediaId,
                  name: item.salon.communityName,
                }
              : undefined}
            previewFallback={item.salon ? m.post_conversations_salon_preview_unloaded() : undefined}
            onClick={() => navigateToConversation(item.meta.id)}
          />
        {/each}
      </div>
    {/if}
  </div>

  <!-- Footer -->
  <div class="bg-cn-surface shrink-0 border-t border-black/5 px-4 py-4 dark:border-white/10">
    <a
      href={resolve('/chat')}
      class="text-on-accent bg-accent shadow-accent/20 hover:bg-accent-hover hover:shadow-accent/30 focus-visible:ring-accent/50 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-xs font-bold shadow-md transition-all outline-none hover:shadow-lg focus-visible:ring-4 active:scale-[0.98]"
    >
      <MessageCircle size={18} strokeWidth={2.5} class="mt-0.5 ml-0.5" />
      {m.post_conversations_open_messaging_label()}
    </a>
  </div>
</aside>
