<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { getSavedUserId } from '$lib/stores/user';
  import ConversationTile from '$lib/components/chat/ConversationTile.svelte';
  import { MessageCircle, ChevronRight, LoaderCircle } from '@lucide/svelte';
  import {
    globalChannels,
    globalConvs,
    globalSession,
  } from '$lib/stores/globalChatSingleton.svelte';
  import { isNeverAdmitted } from '$lib/utils/chat/admissionState';
  import {
    mergeHeldConversations,
    openHeldConversation,
    readStoredConversations,
    type HeldConversation,
  } from '$lib/utils/chat/heldConversations';
  import { compareConversationRecency, conversationRecency } from '$lib/utils/chat/conversations';
  import { previewContentOf } from '$lib/utils/chat/listPreview';
  import { recentSalonRows, type RecentSalonRow } from '$lib/utils/chat/recentSalonRows';
  import { isSalonMuted } from '$lib/utils/chat/salonUnread';
  import { readStoredSalonPreviewLines } from '$lib/utils/chat/storedSalonPreview';
  import { fetchedSalonLine, tailStreamIsUp } from '$lib/utils/chat/salonTailLedger.svelte';
  import { fetchSalonTailPreview } from '$lib/utils/chat/salonTailPreview';
  import { getStorage } from '$lib/db';
  import { m } from '$lib/paraglide/messages';

  /** The panel's ceiling: the twenty most recent conversations. */
  const PANEL_ROWS = 20;

  /** A row of the panel: a held conversation, or a SALON beside its community (`salon` is set). */
  type PanelItem = Omit<HeldConversation, 'conversationType'> & {
    conversationType: HeldConversation['conversationType'] | 'channel';
    /** Set on a SALON row: the community it belongs to, drawn as its avatar and named in its title. */
    salon?: RecentSalonRow;
  };

  let idbItems = $state<HeldConversation[]>([]);
  let idbLoading = $state(true);
  /** Candidate lines of each salon's stored copy: salon key, then row id (see the effect). */
  const storedSalonPreviews = new SvelteMap<string, Map<string, string>>();
  /** Salons whose stored copy was already asked for, so a re-render never reads one twice. */
  const salonPreviewsAsked = new SvelteSet<string>();

  /**
   * A salon's row: the salon beside its community, the community's avatar, and the preview from a
   * row already decrypted in memory, else the stored row (F4) whose id is PROVEN to be the salon's
   * current last message (`serverLastMessageId`), else none. The proof is evaluated HERE, live, so a
   * newer or deleted last message hides the line at once: a deleted message is never a preview.
   */
  function buildItemFromSalon(row: RecentSalonRow): PanelItem {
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
      unnamedGroup: false,
      conversationType: 'channel',
      isReady: true,
      unreadCount: conv.unreadCount ?? 0,
      imageMediaId: null,
      lastMessageContent:
        (conv.messages?.length > 0 ? previewContentOf(conv.messages) : undefined) ??
        (conv.serverLastMessageId
          ? storedSalonPreviews.get(row.key)?.get(conv.serverLastMessageId)
          : undefined) ??
        // Last resort: the salon's fetched TAIL, decrypted here and proven current by the ledger
        // (salonTailLedger.svelte.ts). Evaluated live like the stored proof, so a live delete, edit
        // or new message hides it at once.
        fetchedSalonLine(row.key)?.content,
      lastActivityAt: conversationRecency(conv),
      order: conv,
      salon: row,
    };
  }

  /**
   * The stored rows merged with the live map (`heldConversations.ts`, the one rule the universal
   * search's Discussions section reads too): the stored baseline only seeds the list before the live
   * map is authoritative, so a cold /posts load does not flash empty and a deletion is not resurrected.
   */
  const displayItems = $derived.by((): PanelItem[] => {
    const uid = globalSession.userId ?? getSavedUserId() ?? '';
    if (!uid) return [];
    const held: PanelItem[] = mergeHeldConversations({
      stored: idbItems,
      live: globalSession.isLoggedIn ? globalConvs.conversations.entries() : null,
      uid,
      liveAuthoritative: globalSession.isLoggedIn && globalConvs.conversationsRestored,
    });
    // THE SALONS JOIN THE SAME LIST, in the same order (see `recentSalonRows`): no second fetch, the
    // rows are the ones the communities already keep in the map.
    const salons = globalSession.isLoggedIn
      ? recentSalonRows(
          globalConvs.conversations.entries(),
          globalChannels.channelWorkspaces,
          isSalonMuted
        ).map(buildItemFromSalon)
      : [];
    return [...held, ...salons]
      .sort((a, b) => compareConversationRecency(a.order, b.order))
      .slice(0, PANEL_ROWS);
  });

  /**
   * THE SALON ROWS' PREVIEW COMES FROM THE STORE, never from opening the salon: each listed salon
   * with no row in memory has its stored copy read once, as soon as the device key is held (it seals
   * the copy). No history request is made; the proof that a stored row is current is checked live in `buildItemFromSalon`.
   */
  $effect(() => {
    const uid = globalSession.userId ?? getSavedUserId() ?? '';
    const deviceKey = globalSession.deviceKeyB64;
    if (!uid || !deviceKey) return;
    const wanted = displayItems.flatMap((item) =>
      item.salon && !(item.salon.conv.messages?.length > 0) ? [item.salon] : []
    );
    // The bookkeeping is not a dependency: only the listed salons are.
    const fresh = untrack(() => wanted.filter((salon) => !salonPreviewsAsked.has(salon.key)));
    if (fresh.length === 0) return;
    untrack(() => {
      for (const salon of fresh) salonPreviewsAsked.add(salon.key);
    });
    void (async () => {
      let storage;
      try {
        storage = await getStorage(uid);
      } catch (e) {
        console.warn('[POSTS] could not open the store for the salon previews:', e);
        return;
      }
      for (const salon of fresh) {
        try {
          const lines = await readStoredSalonPreviewLines({
            storage,
            deviceKeyB64: deviceKey,
            userId: uid,
            salonId: salon.key,
          });
          // A late answer after an account switch belongs to nobody now.
          if ((globalSession.userId ?? getSavedUserId() ?? '') !== uid) continue;
          storedSalonPreviews.set(salon.key, lines);
        } catch (e) {
          console.warn(`[POSTS] stored preview of ${salon.key.slice(0, 16)} not read:`, e);
        }
      }
    })();
  });

  /**
   * A SALON WITH NO PROVABLE PREVIEW GETS ONE, FOR THE ROWS ACTUALLY SHOWN (owner, 2026-12-13): once
   * its stored copy was read and proves nothing, and nothing of it is in memory, its tail is fetched
   * (ONE request per shown salon, `salonTailPreview.ts`) and decrypted on this device. The salon is
   * not opened: no read mark, no unread change. The ledger dedupes (one request per stamp, none while
   * a line stands or a request is in flight) and refuses an answer a live event overtook.
   */
  $effect(() => {
    const uid = globalSession.userId ?? getSavedUserId() ?? '';
    if (!uid || !globalSession.isLoggedIn || !tailStreamIsUp()) return;
    const wanted = displayItems.flatMap((item) => {
      const salon = item.salon;
      if (!salon || salon.conv.messages?.length > 0) return [];
      const stored = storedSalonPreviews.get(salon.key);
      // The stored copy is read first; its proven line (the unread-counts proof) needs no request.
      if (!stored) return [];
      const id = salon.conv.serverLastMessageId;
      if (id && stored.has(id)) return [];
      return fetchedSalonLine(salon.key) ? [] : [salon];
    });
    if (wanted.length === 0) return;
    // Teardown (a re-run, the panel leaving): nothing more is asked for rows no longer shown. A re-run
    // takes over the rest, and the ledger refuses a salon whose request is still in flight.
    let torn = false;
    void (async () => {
      const [{ channelService }, crypto] = await Promise.all([
        import('$lib/services/ChannelService'),
        import('$lib/utils/chat/channelCrypto'),
      ]);
      for (const salon of wanted) {
        if (torn || (globalSession.userId ?? getSavedUserId() ?? '') !== uid) return;
        // Still shown, still without a message of its own, right before the request leaves.
        const stillShown = untrack(() =>
          displayItems.some(
            (item) => item.salon?.key === salon.key && !(item.salon.conv.messages?.length > 0)
          )
        );
        if (!stillShown) {
          console.debug(
            `[POSTS] salon tail of ${salon.key.slice(0, 16)} not asked: no longer shown`
          );
          continue;
        }
        await fetchSalonTailPreview<InstanceType<typeof crypto.UnreadableRowTally>>({
          salonKey: salon.key,
          userIdLower: uid.toLowerCase(),
          listMessages: (id, limit) => channelService.listMessages(id, limit),
          decodePage: crypto.decodeChannelMessagePage,
          makeTally: (id) => new crypto.UnreadableRowTally(id),
          log: (line) => console.debug(line),
        });
      }
    })().catch((e) => console.warn('[POSTS] salon tail previews not fetched:', e));
    return () => {
      torn = true;
    };
  });

  const isLoading = $derived(idbLoading && displayItems.length === 0);

  onMount(async () => {
    const uid = getSavedUserId();
    if (!uid) {
      idbLoading = false;
      return;
    }
    try {
      idbItems = (await readStoredConversations(uid)).slice(0, PANEL_ROWS);
    } catch (e) {
      // A reader that fails silently is a panel that renders empty and says nothing, which reads as
      // "no conversations" - the one answer it must not invent.
      console.warn('[POSTS] could not read the stored conversations for the mini panel:', e);
    } finally {
      idbLoading = false;
    }
  });

  function navigateToConversation(metaId: string) {
    openHeldConversation(metaId);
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
            unnamedGroup={item.unnamedGroup}
            lastActivityAt={item.lastActivityAt}
            communityAvatar={item.salon
              ? {
                  id: item.salon.communityAvatarSeed,
                  imageMediaId: item.salon.communityImageMediaId,
                  name: item.salon.communityName,
                }
              : undefined}
            previewFallback={item.salon ? '' : undefined}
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
