<script lang="ts">
  /**
   * THE CANAREELS RAIL, AS INSTAGRAM'S REELS DRAW IT (user, 2026-10-19): a column of three actions
   * on the right of the page, each an icon over its number - the heart, the comments, the send.
   * Observed on the Mi 9T the same day (docs/wiki/frontend/modules/reels.md, "Instagram
   * reference"): the column's centre ~30 dp from the right edge, one action every ~65 dp, the
   * number under its icon, the whole column anchored to the bottom just above the caption's line.
   *
   * It only DRAWS and REPORTS: what a tap does is the viewer's (`ReelViewer`) - the heart is the
   * card's reaction path (`posts/postReaction.ts`), the comments open the post's own thread in a
   * sheet, the send is the post menu's share (`posts/sharePost.ts`). `data-no-double-tap` keeps
   * the column out of the double tap that likes the reel (PR #2113): a tap here acts at once.
   */
  import { tick, type Snippet } from 'svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import { Heart, MessageCircle, Send } from '@lucide/svelte';
  import { videoSound } from '$lib/stores/videoSound.svelte';
  import VideoSoundButton from '$lib/components/ui/player/VideoSoundButton.svelte';
  import { longPress } from '$lib/actions/longPress';
  import { getLocale } from '$lib/paraglide/runtime';
  import { m } from '$lib/paraglide/messages';
  import { compactCount } from '$lib/reels/reelRail';
  import { DOUBLE_TAP_REACTION } from '$lib/posts/postReaction';
  import { REACTIONS, reactionTypeToEmoji, reactionTypeToLabel } from '$lib/posts/reactions';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';

  interface Props {
    /**
     * The reader's own reaction on the post, or null. "J'aime" fills the heart; ANY OTHER KIND IS
     * DRAWN AS ITSELF in the heart's place (lead's decision, 2026-10-19), so a tap that takes it
     * back never removes a reaction the rail did not show.
     */
    readerReaction?: string | null;
    /** Every reaction on the post. */
    reactionCount?: number;
    /** The comments the post carries, replies included - the card's own count. */
    commentCount?: number;
    /**
     * The three social actions. ABSENT - a conversation's reel, which is not a post - only the
     * tools below are drawn.
     */
    onHeart?: () => void;
    /**
     * The reader picked `type` in the heart's drawer (a long press, the context menu key, or
     * ArrowUp on the heart). The viewer applies the card's toggle: the same kind again takes it back.
     */
    onReact?: (type: string) => void;
    /**
     * Opens the comments. ABSENT on a post whose comments are withheld from its reader (a named
     * reader with "voit les commentaires" off, owner 2026-11-04): no button and no count are drawn,
     * so nothing hints at a discussion they cannot open.
     */
    onComments?: () => void;
    onSend?: () => void;
    /**
     * The reel's own tools, under the send (user, 2026-10-23): the save (`ReelSaveButton`, the
     * caller's, a picture's included since 2026-11-26), then the information button, then THE SOUND, drawn here when `sound` is set.
     */
    tools?: Snippet;
    /** Draws the sound button, the app's one answer (`videoSound`), under `tools`. */
    sound?: boolean;
    /**
     * Whether the reaction drawer is open. BINDABLE because the tap-outside layer is the SLIDE's
     * (`ReelSlide`): drawn here it would be `fixed` inside the viewer's transformed track, so it
     * covered slide 0's place and not the reel on screen.
     */
    drawerOpen?: boolean;
  }

  let {
    readerReaction = null,
    reactionCount = 0,
    commentCount = 0,
    onHeart,
    onReact,
    onComments,
    onSend,
    tools,
    sound = false,
    drawerOpen = $bindable(false),
  }: Props = $props();

  /** Registered while open: z-index by open order, the last opened on top (`utils/overlayStack.ts`). */
  const layer = useOverlayLayer(() => drawerOpen, 'ReelActionRail');

  const social = $derived(!!onHeart && !!onSend);

  /**
   * THE REACTION DRAWER (user, 2026-10-23: a long press on the reaction opens a drawer that unfolds
   * vertically): the card's own reaction set (`REACTIONS`), one per row, opening upward from the
   * heart. A short tap is still the heart's toggle (`onHeart`); `longPress` swallows the click that
   * ends a hold, so opening the drawer never also toggles.
   */
  let drawerEl = $state<HTMLElement | null>(null);
  let heartEl = $state<HTMLElement | null>(null);

  async function openDrawer() {
    console.debug('[reel-rail] reaction drawer opened');
    drawerOpen = true;
    await tick();
    drawerEl?.querySelector<HTMLElement>('[aria-checked="true"], button')?.focus();
  }

  /** Back closes the drawer before the viewer: the history stack's newest entry is closed first. */
  const overlay = bindHistoryOverlay(
    () => drawerOpen,
    () => closeDrawer(false)
  );

  function closeDrawer(refocus: boolean) {
    if (!drawerOpen) return;
    console.debug('[reel-rail] reaction drawer closed');
    drawerOpen = false;
    if (refocus) heartEl?.focus();
  }

  function pick(type: string) {
    console.debug(`[reel-rail] drawer picked ${type}`);
    closeDrawer(true);
    onReact?.(type);
  }

  /**
   * Escape closes the drawer WHEREVER the focus is, in the capture phase so the viewer's own
   * Escape (which closes the whole viewer) never sees the key.
   */
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !drawerOpen) return;
    e.preventDefault();
    e.stopPropagation();
    overlay.dismissFromUi();
    heartEl?.focus();
  }

  $effect(() => {
    if (!drawerOpen) return;
    window.addEventListener('keydown', onWindowKeydown, true);
    return () => window.removeEventListener('keydown', onWindowKeydown, true);
  });

  /** Arrow keys walk the drawer. */
  function onDrawerKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const items = [...(drawerEl?.querySelectorAll<HTMLElement>('button') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  }

  /** ArrowUp on the heart is the keyboard's way in (the context menu key also opens it). */
  function onHeartKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowUp' || drawerOpen) return;
    e.preventDefault();
    void openDrawer();
  }

  const reacted = $derived(readerReaction !== null);
  /**
   * What the heart is called: "J'aime" with none or with the heart, the reader's own reaction by
   * name otherwise - and, for a kind this client does not know (a newer server's), a neutral "your
   * reaction", never "J'aime" (`reactionTypeToLabel` falls back to it).
   */
  const heartLabel = $derived.by(() => {
    if (!readerReaction || readerReaction === DOUBLE_TAP_REACTION) {
      return m.reels_rail_like({ count: reactionCount });
    }
    if (!REACTIONS.some((r) => r.type === readerReaction)) {
      return m.reels_rail_mine_unknown({ count: reactionCount });
    }
    return m.reels_rail_mine({
      count: reactionCount,
      reaction: reactionTypeToLabel(readerReaction),
    });
  });

  /** The reader's emoji when their reaction is not the heart. */
  const otherEmoji = $derived(
    readerReaction && readerReaction !== DOUBLE_TAP_REACTION
      ? reactionTypeToEmoji(readerReaction)
      : null
  );

  const locale = getLocale();
</script>

<!-- A COLUMN DRAWN OVER THE PICTURE: icons and numbers carry a drop shadow (`drop-shadow-md`) so
     white still reads on a white sky, as Instagram's do. 44 px targets (`ui-icon-button`). -->
<div
  class="pointer-events-auto flex flex-col items-center gap-2 text-white"
  role="group"
  aria-label={m.reels_rail_label()}
  data-reel-rail
  data-no-double-tap
>
  {#if social}
    <div class="relative flex flex-col items-center">
      {#if drawerOpen}
        <div
          style:z-index={layer.z}
          class="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center"
        >
          <div
            bind:this={drawerEl}
            class="reel-reaction-drawer border-cn-border pointer-events-auto flex flex-col items-center gap-0.5 rounded-full border bg-(--cn-surface) p-1 shadow-lg"
            role="menu"
            aria-label={m.reels_rail_drawer_label()}
            tabindex="-1"
            onkeydown={onDrawerKeydown}
            data-reel-rail-drawer
          >
            {#each REACTIONS as reaction (reaction.type)}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={readerReaction === reaction.type}
                class="focus-visible:ring-accent-icon flex h-11 w-11 items-center justify-center rounded-full text-2xl leading-none outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2 active:scale-95 {readerReaction ===
                reaction.type
                  ? 'bg-accent/20 ring-accent-icon ring-2'
                  : ''}"
                title={reactionTypeToLabel(reaction.type)}
                aria-label={reactionTypeToLabel(reaction.type)}
                onclick={() => pick(reaction.type)}
                data-reel-rail-drawer-item={reaction.type}
              >
                <span aria-hidden="true"><EmojiText text={reaction.emoji} /></span>
              </button>
            {/each}
          </div>
        </div>
      {/if}
      <button
        bind:this={heartEl}
        type="button"
        class="ui-icon-button motion-press focus-visible:ring-accent-icon rounded-full outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2"
        aria-pressed={reacted}
        aria-label={heartLabel}
        aria-haspopup="menu"
        aria-expanded={drawerOpen}
        onclick={onHeart}
        onkeydown={onHeartKeydown}
        use:longPress={{ onHold: () => void openDrawer(), onContextMenu: () => void openDrawer() }}
        data-reel-rail-heart
      >
        {#if otherEmoji}
          <span class="text-2xl leading-none drop-shadow-md" aria-hidden="true" data-reel-rail-emoji
            ><EmojiText text={otherEmoji} /></span
          >
        {:else}
          <Heart
            size={30}
            strokeWidth={2}
            class="drop-shadow-md {reacted ? 'fill-red-500 text-red-500' : ''}"
            aria-hidden="true"
          />
        {/if}
      </button>
      <span class="text-xs font-semibold drop-shadow-md" aria-hidden="true"
        >{compactCount(reactionCount, locale)}</span
      >
    </div>

    {#if onComments}
      <div class="flex flex-col items-center">
        <button
          type="button"
          class="ui-icon-button motion-press focus-visible:ring-accent-icon rounded-full outline-none focus-visible:ring-2"
          aria-haspopup="dialog"
          aria-label={m.reels_rail_comments({ count: commentCount })}
          onclick={onComments}
          data-reel-rail-comments
        >
          <MessageCircle size={30} strokeWidth={2} class="drop-shadow-md" aria-hidden="true" />
        </button>
        <span class="text-xs font-semibold drop-shadow-md" aria-hidden="true"
          >{compactCount(commentCount, locale)}</span
        >
      </div>
    {/if}

    <button
      type="button"
      class="ui-icon-button motion-press focus-visible:ring-accent-icon rounded-full outline-none focus-visible:ring-2"
      aria-label={m.post_share_label()}
      title={m.post_share_label()}
      onclick={onSend}
      data-reel-rail-send
    >
      <Send size={28} strokeWidth={2} class="drop-shadow-md" aria-hidden="true" />
    </button>
  {/if}

  {@render tools?.()}

  {#if sound}
    <!-- The kit's speaker, drawn as a rail glyph: one sound button in the app, not a copy of it. -->
    <VideoSoundButton
      muted={videoSound.muted}
      onToggle={() => videoSound.toggle()}
      onLevel={(v) => videoSound.setVolume(v)}
      rail
      data-reel-rail-sound
    />
  {/if}
</div>
