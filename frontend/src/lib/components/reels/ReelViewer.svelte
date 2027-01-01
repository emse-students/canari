<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE FULL-SCREEN VERTICAL REEL VIEWER (C7): the touched reel first, then the reels the server
   * lists, one per screen. Drag up for the next, down for the previous, right (or Back, or the X) to
   * close. The current reel plays with the app's one sound answer and loops; the next one preloads.
   *
   * Every decision - what a release means, where it leads, what is mounted, when the next page is
   * asked for - is `reels/reelViewerNav.ts`, on the media viewer's own gesture math. This file
   * measures the finger and moves ONE track: the reels sit one screen apart inside it, so a swipe is
   * a single transform whose own `transitionend` says when it has landed - never a timer.
   *
   * IT IS A HISTORY ENTRY (`bindHistoryOverlay`), so Android's Back closes it, and it covers the
   * screen (`coversScreen`), so the iOS native tab bar steps aside.
   *
   * THE RAIL AND THE COMMENTS SHEET (user, 2026-10-19, Instagram's Reels): each page of a post gets
   * the heart, the comments and the send (`ReelActionRail`); the comments open over the playing
   * reel (`ReelCommentsSheet`). A conversation's reel is not a post and gets neither - the rail is
   * drawn only for a signed-in reader (`likerId`). A dialog opened from in here (a report, the GIF
   * picker) opens later than the viewer, so it is drawn above it (`utils/overlayStack.ts`).
   *
   * A CAROUSEL PAGE (owner, 2026-11-06): vertical still pages POSTS, horizontal pages the MEDIA of
   * the post on screen (`reelViewerNav.ts` decides, `ReelSlide` draws the strip). The visible media
   * is kept PER POST for the viewer's life, so a swipe back up lands where the reader left that
   * post. The axis is locked on the first movement, for the finger and the mouse alike; the arrow
   * keys left and right and the slide's arrow buttons step the media too. A swipe right on its
   * first media springs back (Back and the X close). The settle that gates the next POST's preload
   * is the PAGE's: once its first visible media settled, a media swipe keeps it, so the next post's
   * download is never aborted and restarted by a swipe inside the strip.
   */
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { holdPlayback } from '$lib/actions/playWhileVisible';
  import { themeStore } from '$lib/stores/themeStore.svelte';
  import { ChevronDown, ChevronUp, X } from '@lucide/svelte';
  import ReelSlide from './ReelSlide.svelte';
  import ReelCommentsSheet from './ReelCommentsSheet.svelte';
  import { pickedReactionToggle, railHeartToggle, type ReelRailActions } from '$lib/reels/reelRail';
  import {
    WheelPageLock,
    wheelOverScrollable,
    wheelOverVolume,
    wheelStep,
  } from '$lib/reels/reelWheel';
  import { portal } from '$lib/actions/portal';
  import { coversScreen } from '$lib/actions/coversScreen.svelte';
  import type { PostEntity } from '$lib/posts/api';
  import { ReelList, mountedReelSlots } from '$lib/reels/reelList.svelte';
  import { REEL_PAGE as PAGE, allReelsLoader, type ReelPageLoader } from '$lib/reels/allReels';
  import { REEL_ORDERS, type ReelOrder } from '$lib/reels/reelOrder';
  import type { ReelOrderChoice } from '$lib/reels/reelStream.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    mergeReelPage,
    reelDragOffset,
    reelReleaseVerdict,
    shouldLoadMoreReels,
    stepMediaIndex,
    stepReelIndex,
    type MediaPosition,
    type ReelSwipeVerdict,
  } from '$lib/reels/reelViewerNav';
  import {
    fullScreenMediaListOf,
    viewerPageOf,
    isLandscapeVideo,
    visibleMediaOf,
  } from '$lib/reels/fullScreenPost';
  import RotateButton from '$lib/components/ui/player/RotateButton.svelte';
  import {
    orientationCanBeForced,
    requestOrientation,
    rotateTarget,
    viewportOrientation,
    type OrientationRequest,
  } from '$lib/mobile/screenOrientation.svelte';
  import { sideSafePadding } from '$lib/utils/sideSafeArea';
  import { measuredMediaSize } from '$lib/utils/mediaSizeCache';
  import { createFirstSighting } from '$lib/utils/firstSighting';
  import type { MediaSize } from '$lib/utils/mediaFrame';
  import { ReelAhead, aheadPagesOf } from '$lib/reels/reelAhead';
  import {
    GESTURE,
    classifyMove,
    releaseVelocity,
    type GestureKind,
    type Sample,
  } from '$lib/utils/viewerGestures';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import ReportReasonDialog from '$lib/components/moderation/ReportReasonDialog.svelte';
  import { reportPost } from '$lib/posts/reportComment';
  import type { ReportReason } from '$lib/moderation/reasons';
  import { holdStatusBarHidden } from '$lib/mobile/nativeStatusBar';
  import { claimTouchMove } from '$lib/utils/touchClaim';
  import {
    DOUBLE_TAP_REACTION,
    onPostReactions,
    reactionRefusedLocally,
    toggledReactions,
    type ServedReactions,
  } from '$lib/posts/postReaction';
  import { tapPostReaction } from '$lib/posts/postSetWritesOwed';
  import { publishFailureMessage } from '$lib/posts/publishFailure';
  import { m } from '$lib/paraglide/messages';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';

  interface Props {
    /** The reel shown first: the one touched, or the newest when opened from the feed's icon. */
    startPost: PostEntity;
    onClose: () => void;
    /** The next page of reels: the C7 list (`reels/allReels.ts`) unless the opener has its own. */
    loadPage?: ReelPageLoader;
    /**
     * The signed-in reader, whose double tap on a reel likes it. Absent, a double tap does nothing:
     * a conversation's reel is not a post, and has no reactions to give.
     */
    likerId?: string;
    /**
     * Where the viewer grows from (the opening button's centre) when the View Transitions API is
     * absent: a transform-only entrance (`expandFrom`). Null: no entrance drawn here.
     */
    expandOrigin?: { x: number; y: number } | null;
    /**
     * A reel's file answered `410` (`ReelSlide`'s `onMediaGone`), named by its post id. A
     * conversation's opener records it on the message so the tile behind draws the tombstone
     * (RC-6, [reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md) 15.4); the feed passes
     * nothing.
     */
    onMediaGone?: (postId: string) => void;
    /**
     * On a carousel page, the media the viewer opens on: the one the reader TAPPED in the post's
     * grid (owner, 2026-11-10: a tap on a feed video opens full screen on THAT video). 0 elsewhere.
     */
    startMediaIndex?: number;
    /**
     * THE STREAM'S ORDER, "Pour toi" or "Récents" ("Nos principes", owner 2026-11-10: a chronological
     * view must always exist), drawn at the top - for the CanaReels stream, from its entry or from a
     * feed video (`reels/reelStream.svelte.ts`); an opener that shows one post's media passes none. A
     * change hands this viewer a new `loadPage` (and the entry a new `startPost`), and the viewer
     * starts over at the top of the new list.
     */
    orderChoice?: ReelOrderChoice;
  }

  let {
    startPost,
    onClose,
    loadPage = allReelsLoader(),
    likerId,
    expandOrigin = null,
    onMediaGone,
    startMediaIndex = 0,
    orderChoice,
  }: Props = $props();

  /** Registered while open: z-index by open order, the last opened on top (`utils/overlayStack.ts`). */
  const layer = useOverlayLayer(() => true, 'ReelViewer');

  /** The label of each order, in the order `REEL_ORDERS` lists them. */
  const REEL_ORDER_LABELS: Record<ReelOrder, () => string> = {
    ranked: m.reels_order_for_you,
    recent: m.reels_order_recent,
  };

  /**
   * Touches on these belong to them: the player's bar seeks, a button is pressed, and an EXPANDED
   * caption scrolls its own text (`ReelSlide`) - a swipe there must not turn the reel. So does the
   * file chips' box, which scrolls itself past 30% of the screen (`ReelFileChips`).
   */
  const NOT_A_GESTURE =
    'button, [data-video-controls], [data-reel-caption-open], [data-reel-file-chips], [data-reel-rail], [data-comments-drawer]';

  // WHATEVER PLAYS BEHIND THE VIEWER STOPS WHEN IT OPENS, not when its first player mounts (owner,
  // 2026-11-06): held from the first line, released on destroy, which brings the feed's video back.
  const releasePlayback = holdPlayback('the reel viewer is open');
  onDestroy(releasePlayback);

  /**
   * THE LIST ON SCREEN, A `$derived` OF THE LOADER (`reels/reelList.svelte.ts`): a new loader - the
   * stream's order changed - IS a new list, in the same instant the prop changes, starting over at the
   * top with the post the opener hands (`startPost`, read once per list). Nothing of the old list is
   * reset by an effect after a render, and nothing outlives it: its reels, its place, its pages, its
   * settle, its carousels and its track move all go with the object.
   */
  /**
   * Runs the body of one of the viewer's OWN effects: a throw there is outside the template's
   * boundary and would reach the route, so it closes the viewer the same way (`closeOnCrash`).
   */
  function guarded<T>(where: string, body: () => T): T | undefined {
    try {
      return body();
    } catch (error) {
      closeOnCrash(error, where);
      return undefined;
    }
  }

  /** How many lists this viewer has shown: the first is the opening, each later one a change of order. */
  let listCount = 0;
  const list = $derived.by(() => {
    const start = untrack(() => startPost);
    const next = new ReelList(
      loadPage,
      start,
      untrack(() => startMediaIndex)
    );
    listCount += 1;
    if (listCount > 1) console.debug(`[reel-viewer] a new list (${listCount}) from ${start.id}`);
    return next;
  });

  /**
   * THE SWAP LANDS THE PREVIOUS LIST'S MOVE, EXPLICITLY. A track move in flight when the list changes
   * (a step, a close swipe) would wait for a `transitionend` the swap itself cancels - the close
   * swipe would leave the viewer open. Its landing runs now, on the list it was set on; a step's
   * writes go to that list, which nothing draws any more.
   */
  let previousList: ReelList | null = null;
  $effect.pre(() =>
    guarded('the list swap', () => {
      const current = list;
      const previous = previousList;
      previousList = current;
      if (previous === null || previous === current) return;
      const landing = previous.afterSettle;
      previous.afterSettle = null;
      previous.settling = false;
      if (!landing) return;
      console.debug('[reel-viewer] the list changed during a track move - its landing runs now');
      untrack(landing);
    })
  );

  let frame = $state<HTMLDivElement | null>(null);
  /** The information panel of the page on show is open (`ReelSlide`): the keyboard is the panel's. A page change closes it. */
  let infoOpen = $state(false);
  $effect(() => {
    void list.index;
    infoOpen = false;
  });

  /** The media position of a page: its visible media out of how many (1 off a carousel). */
  function mediaPositionOf(post: PostEntity | undefined): MediaPosition {
    if (!post || viewerPageOf(post) !== 'carousel') return { index: 0, count: 1 };
    const count = fullScreenMediaListOf(post).length;
    return { index: Math.min(list.mediaIndexById[post.id] ?? 0, count - 1), count };
  }

  // ---- Rotation: the pager is portrait, EXCEPT over a LANDSCAPE VIDEO (owner, 2026-11-12, #3407) ----
  /** The hold on the orientation while a landscape video is on show, or null. */
  let landscapeOrientation: OrientationRequest | null = null;
  // A DERIVED boolean: a swipe from one landscape video to the next flips nothing, so the SAME
  // request lives on instead of posting portrait and auto back to back (the lightbox's `videoShown`).
  /**
   * What the decoded videos reported (`loadedmetadata`), by media id: what actually serves a video
   * posted before 2026-09-29, which declares no size: a feed post is never measured (only the chat
   * and GIF embeds file sizes in the cache), so such a post opens portrait and turns once its
   * metadata loads. A `$state`, so the boolean below turns true once the video reports - and stays ONE boolean.
   */
  let decodedSizes = $state<Record<string, MediaSize>>({});
  /** Items whose read failed, so the accusing line is written once per item, not per recompute. */
  const firstUnreadable = createFirstSighting();
  const landscapeVideoShown = $derived.by(() => {
    // Outside the `svelte:boundary` (like the look-ahead): a post that throws when read costs the
    // rotation, never the page - the slide that reads it trips the boundary itself.
    const post = list.reels[list.index];
    try {
      const media = visibleMediaOf(post, mediaPositionOf(post).index);
      const measured = media
        ? (measuredMediaSize(media.mediaId) ?? decodedSizes[media.mediaId] ?? null)
        : null;
      return isLandscapeVideo(media, measured);
    } catch (err) {
      if (firstUnreadable(post?.id ?? '')) {
        console.error(
          '[reel-viewer] the item on show could not be read - the pager stays portrait',
          err
        );
      }
      return false;
    }
  });
  // `loadedmetadata` does not bubble: caught in the capture phase on the viewer, and keyed by the
  // pane's media id (the same pattern as the lightbox's dimensions line).
  $effect(() => {
    const el = viewerEl;
    if (!el) return;
    const onMeta = (e: Event) => {
      const video = e.target;
      if (!(video instanceof HTMLVideoElement) || video.videoWidth <= 0) return;
      const id = video.closest('[data-media-id]')?.getAttribute('data-media-id');
      if (!id || decodedSizes[id]) return;
      decodedSizes[id] = { width: video.videoWidth, height: video.videoHeight };
      console.debug(`[reel-viewer] ${id} reported ${video.videoWidth}x${video.videoHeight}`);
    };
    el.addEventListener('loadedmetadata', onMeta, true);
    return () => el.removeEventListener('loadedmetadata', onMeta, true);
  });
  const showRotate = $derived(landscapeVideoShown && orientationCanBeForced());
  /**
   * A TURNED PHONE (owner, 2026-12-14): the viewer draws edge to edge - the status bar and the order
   * tabs are gone, the controls sit in the side margins. Native only (`orientationCanBeForced`): a
   * wide desktop window keeps its tabs.
   */
  const landscapePhone = $derived(viewportOrientation.landscape && orientationCanBeForced());
  $effect(() => {
    if (!landscapePhone) return;
    return holdStatusBarHidden('reel-viewer-landscape');
  });
  $effect(() => {
    if (!landscapeVideoShown) return;
    const held = requestOrientation('auto', 'reel-landscape-video');
    landscapeOrientation = held;
    console.debug(
      '[reel-viewer] a landscape video is on show - the pager follows the phone (auto)'
    );
    return () => {
      held.release();
      if (landscapeOrientation === held) landscapeOrientation = null;
      console.debug('[reel-viewer] no landscape video on show - the pager is portrait again');
    };
  });
  /** The rotate button: the other orientation, kept until the landscape video leaves. */
  function rotateLandscapeVideo() {
    const target = rotateTarget(viewportOrientation.landscape);
    console.info(`[reel-viewer] the rotate button asks ${target}`);
    landscapeOrientation?.set(target);
  }

  /**
   * What a settle is keyed on: the PAGE. A media swipe inside a settled page keeps it, so the next
   * post's preload is not aborted and restarted; the strip's own neighbours settle per media
   * (`ReelSlide`).
   */
  function settleKeyOf(post: PostEntity | undefined): string | null {
    return post ? post.id : null;
  }

  const overlay = bindHistoryOverlay(
    () => true,
    () => {
      console.debug('[reel-viewer] closed');
      onClose();
    }
  );

  onMount(() => {
    // The viewer paints black under the status bar: light icons while it is up, handed back after.
    const releaseBar = themeStore.holdNativeBar('dark');
    overlay.syncOpen();
    console.debug(`[reel-viewer] opened on ${startPost.id}`);
    return releaseBar;
  });

  /**
   * The pages mounted around the one on screen, EACH WITH ITS OWN POST (`mountedReelSlots`): a slide
   * is keyed by and handed its slot's post, so one torn down after its list was replaced still holds
   * the post it was drawn for.
   */
  const slots = $derived(mountedReelSlots(list));

  /**
   * THE REEL ON SCREEN THAT HAS SETTLED (`ReelSlide`'s `onReady`: whole and playing). The next
   * reel preloads only behind it, never beside it: on a weak link two downloads at once would
   * starve the one being watched. Every step CLEARS it (where `index` moves), so a return to a reel that
   * settled on an earlier visit withholds the preload until it settles again; and only the slide
   * on screen may set it (`onReady` checks its post), never one torn down mid-swipe.
   */
  const currentSettled = $derived(
    list.settledId !== null && list.settledId === settleKeyOf(list.reels[list.index])
  );

  function markSettled(post: PostEntity) {
    if (post.id !== settleKeyOf(list.reels[list.index])) {
      console.debug(`[reel-viewer] ${post.id} settled off screen - ignored`);
      return;
    }
    list.settledId = settleKeyOf(post);
  }

  /**
   * THE NEXT PAGES, FETCHED AHEAD IN PARALLEL (owner, 2026-11-11): their heads or pictures, at once
   * and whether or not the page on screen has settled - in the gate's background lane, so the page
   * on screen is always served first (`reels/reelAhead.ts`). It only READS the list on screen: a
   * new list (another order) simply names other pages, and the old ones are dropped.
   */
  const ahead = new ReelAhead();
  $effect(() => {
    // This effect lives OUTSIDE the viewer's `svelte:boundary`: a post that throws when read must
    // cost the look-ahead, never the page - the slide that reads it trips the boundary itself.
    let pages: ReturnType<typeof aheadPagesOf>;
    try {
      pages = aheadPagesOf(list);
    } catch (err) {
      console.error('[reel-ahead] the pages ahead could not be read - nothing fetched ahead', err);
      ahead.update(null, []);
      return;
    }
    ahead.update(pages.current, pages.next);
  });
  $effect(() => () => ahead.stop());

  // The next page, asked for as the reader nears the end of what is loaded.
  $effect(() =>
    guarded('the next-page effect', () => {
      const current = list;
      if (
        !shouldLoadMoreReels(current.index, current.reels.length, current.hasMore) ||
        current.loadingMore ||
        current.reels.length === 0
      ) {
        return;
      }
      void loadMore(current);
    })
  );

  /**
   * Reads the next page of `target`, into `target`: a page asked of a list that has since been
   * replaced lands in the object nobody draws any more, and is said, never mixed into the new one.
   */
  async function loadMore(target: ReelList) {
    target.loadingMore = true;
    try {
      const page = await target.loader(target.fetched, PAGE);
      if (target !== list) {
        console.debug('[reel-viewer] a page of the previous list landed - dropped');
        return;
      }
      target.fetched += page.length;
      if (page.length < PAGE) target.hasMore = false;
      target.reels = mergeReelPage(target.reels, page);
      console.debug(`[reel-viewer] page of ${page.length}, ${target.reels.length} loaded`);
    } catch (err) {
      if (target !== list) {
        console.debug('[reel-viewer] a page of the previous list failed - its list is gone', err);
        return;
      }
      // The reels already loaded stay watchable; the list simply ends here.
      console.error('[reel-viewer] the next reels could not be loaded', err);
      target.hasMore = false;
      showToast(m.reels_viewer_load_error(), 'error');
    } finally {
      target.loadingMore = false;
    }
  }

  /** Replaces the reactions of the loaded reel `postId`, wherever it now sits in the list. */
  function setReactions(postId: string, served: ServedReactions) {
    list.reels = list.reels.map((r) => (r.id === postId ? { ...r, ...served } : r));
  }

  // The server's answer to a reaction given here (or replayed after a reconnect) is announced by the
  // owed-write path; the viewer takes it for every reel it holds.
  const reelIds = $derived(list.reels.map((r) => r.id).join(','));
  $effect(() => {
    const offs = reelIds
      .split(',')
      .filter(Boolean)
      .map((id) => onPostReactions(id, (served) => setReactions(id, served)));
    return () => offs.forEach((off) => off());
  });

  /**
   * The posts whose reaction is on its way to the server. ONE AT A TIME PER POST: a second tap
   * while the first is in flight is ignored (logged), so two answers can never land out of order,
   * and a failure rolls back to the state the tap started from, which no later tap has moved.
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a guard read by handlers, never rendered
  const reactionInFlight = new Set<string>();

  /**
   * Sends the reader's reaction `type` on `post` (taking it back when `wasReacted`) on the card's
   * path (`posts/postReaction.ts`): written on the tap, the server's answer adopted and announced to
   * the cards behind, a failure rolled back and said as the card's sentence in a toast.
   */
  function sendReaction(post: PostEntity, me: string, type: string, wasReacted: boolean) {
    const before = post.reactions ?? {};
    reactionInFlight.add(post.id);
    const tally = post.otherReactionCounts;
    setReactions(post.id, {
      reactions: toggledReactions(before, me, type).next,
      otherReactionCounts: tally,
    });
    tapPostReaction(me, post.id, wasReacted ? null : type)
      .then(
        (result) => {
          // 'sent': the server's tally arrives through `onPostReactions` (below); 'dropped': it was
          // refused and told, so the reel goes back to what it showed before the tap.
          if (result === 'pending') showToast(m.post_reaction_owed(), 'info');
          else if (result === 'dropped') {
            setReactions(post.id, { reactions: before, otherReactionCounts: tally });
          }
        },
        (err: unknown) => {
          console.warn(`[reel-viewer] the reaction on ${post.id} was not recorded`, err);
          setReactions(post.id, { reactions: before, otherReactionCounts: tally });
          showToast(publishFailureMessage(err, m.post_reaction_error()), 'error');
        }
      )
      .finally(() => reactionInFlight.delete(post.id));
  }

  /**
   * A DOUBLE TAP ON A REEL LIKES IT, AND NEVER UNLIKES IT (user, 2026-10-19), on `sendReaction`.
   * A reel the reader already reacted to, with any reaction, gets the heart and no request. True
   * when the reel now carries the reader's reaction, which is when the heart is drawn.
   */
  function likeReel(post: PostEntity): boolean {
    const me = likerId;
    if (!me) return false;
    if ((post.reactions ?? {})[me]) {
      console.debug(`[reel-viewer] double tap on ${post.id}: already reacted, heart only`);
      return true;
    }
    if (reactionInFlight.has(post.id)) {
      console.debug(`[reel-viewer] double tap on ${post.id}: a reaction is in flight, ignored`);
      return false;
    }
    if (reactionRefusedLocally()) {
      console.debug(`[reel-viewer] double tap on ${post.id}: refused, the reader is muted`);
      showToast(m.post_action_not_allowed(), 'error');
      return false;
    }
    console.debug(`[reel-viewer] double tap on ${post.id}: like`);
    sendReaction(post, me, DOUBLE_TAP_REACTION, false);
    return true;
  }

  /**
   * THE RAIL'S HEART (`reels/reelRail.ts`): it takes the reader's reaction back if they hold one,
   * and gives "J'aime" if not - the card's toggle, on `sendReaction`.
   */
  function toggleHeart(post: PostEntity) {
    const me = likerId;
    if (!me) return;
    if (reactionInFlight.has(post.id)) {
      console.debug(`[reel-viewer] heart on ${post.id}: a reaction is in flight, ignored`);
      return;
    }
    if (reactionRefusedLocally()) {
      console.debug(`[reel-viewer] heart on ${post.id}: refused, the reader is muted`);
      showToast(m.post_action_not_allowed(), 'error');
      return;
    }
    const { type, wasReacted } = railHeartToggle(post.reactions ?? {}, me);
    console.debug(`[reel-viewer] heart on ${post.id}: ${wasReacted ? 'take back' : 'like'}`);
    sendReaction(post, me, type, wasReacted);
  }

  /**
   * A PICK IN THE HEART'S DRAWER (long press): the card's picker - a kind the reader does not hold
   * replaces theirs, the one they hold is taken back. Same guards as the heart.
   */
  function pickReaction(post: PostEntity, type: string) {
    const me = likerId;
    if (!me) return;
    if (reactionInFlight.has(post.id)) {
      console.debug(`[reel-viewer] drawer pick on ${post.id}: a reaction is in flight, ignored`);
      return;
    }
    if (reactionRefusedLocally()) {
      console.debug(`[reel-viewer] drawer pick on ${post.id}: refused, the reader is muted`);
      showToast(m.post_action_not_allowed(), 'error');
      return;
    }
    const pick = pickedReactionToggle(post.reactions ?? {}, me, type);
    console.debug(`[reel-viewer] drawer pick ${type} on ${post.id}`);
    sendReaction(post, me, pick.type, pick.wasReacted);
  }

  // The comments sheet (`list.commentsFor`) and the share sheet (`list.shareFor`) belong to the LIST:
  // a change of order closes them with it, so the reel never stays shrunk above a sheet of a list
  // that is gone.
  /** The reel is a rounded card above the sheet (Instagram's): `scale` of the full screen. */
  const commentsCard = $derived(list.commentsFor !== null && !list.commentsLeaving);
  const commentsPost = $derived(
    list.commentsFor ? (list.reels.find((r) => r.id === list.commentsFor) ?? null) : null
  );

  /**
   * The post whose share sheet is open (the rail's send), by id. The sheet (`PostShareSheet`) is
   * loaded on the first send, never with the viewer: it reads the conversation list, which a
   * viewer opened only to watch has no reason to load. Drawn inside the viewer, so its dialogs
   * open later and are drawn above it (`utils/overlayStack.ts`).
   */
  let ShareSheet = $state<
    typeof import('$lib/components/posts/PostShareSheet.svelte').default | null
  >(null);

  function openShareSheet(postId: string) {
    // The sheet opens on the list it was asked from: a change of order meanwhile leaves it closed.
    const target = list;
    import('$lib/components/posts/PostShareSheet.svelte')
      .then((mod) => {
        ShareSheet = mod.default;
        target.shareFor = postId;
      })
      .catch((e: unknown) => console.error('[reel-viewer] the share sheet did not load', e));
  }

  /** Replaces the loaded post `next.id` - a comment written in the sheet. */
  function setPost(next: PostEntity) {
    list.reels = list.reels.map((r) => (r.id === next.id ? next : r));
  }

  /** The post whose report dialog is open (the "..." menu's report row), or null. */
  let reporting = $state<PostEntity | null>(null);
  let reportSubmitting = $state(false);

  async function submitReport(reason: ReportReason) {
    const target = reporting;
    if (!target || reportSubmitting) return;
    reportSubmitting = true;
    console.debug(`[reel-viewer] report submitted on ${target.id}`);
    try {
      const outcome = await reportPost(target, reason);
      showToast(outcome.message, outcome.ok ? 'info' : 'error');
    } catch (e) {
      console.error('[reel-viewer] the report failed unexpectedly', e);
      showToast(m.post_unable_to_report(), 'error');
    } finally {
      reportSubmitting = false;
      reporting = null;
    }
  }

  /** The rail's actions for one page, or none outside a signed-in reader's posts. */
  function railFor(post: PostEntity): ReelRailActions | undefined {
    const me = likerId;
    if (!me) return undefined;
    return {
      readerId: me,
      onHeart: () => toggleHeart(post),
      onReact: (type) => pickReaction(post, type),
      onComments: () => {
        console.debug(`[reel-viewer] comments opened on ${post.id}`);
        list.commentsLeaving = false;
        list.commentsFor = post.id;
      },
      onSend: () => openShareSheet(post.id),
      onReport: () => {
        console.debug(`[reel-viewer] report dialog opened on ${post.id}`);
        reporting = post;
      },
    };
  }

  function reducedMotion(): boolean {
    return (
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  /**
   * Moves the track to the given offset with the snap transition, then runs `then` once it has
   * landed. A move that changes nothing, or a reader who asked for reduced motion, runs `then` at
   * once - a transition that does not happen fires no end event.
   */
  function settle(x: number, y: number, then?: () => void) {
    // A LANDING IS NEVER DROPPED: a move started over one still pending (every entry point waits for
    // `settling` to clear, so this is a defect upstream) runs it first, and says so.
    if (list.afterSettle) {
      console.error('[reel-viewer] a move started over a pending landing - the landing runs first');
      const pending = list.afterSettle;
      list.afterSettle = null;
      pending();
    }
    if (reducedMotion() || (x === list.offsetX && y === list.offsetY)) {
      list.offsetX = x;
      list.offsetY = y;
      list.settling = false;
      list.afterSettle = null;
      then?.();
      return;
    }
    list.settling = true;
    list.afterSettle = then ?? null;
    list.offsetX = x;
    list.offsetY = y;
  }

  /**
   * The track's move is over: it ENDED, or it was CANCELLED (the track hidden or detached mid-move,
   * where `transitionend` never comes - and `settling` would freeze touch, keys, wheel and
   * chevrons until the viewer closed). Either way the landing runs, which puts the page at rest
   * where the move was going.
   */
  function onTransitionEnd(e: TransitionEvent) {
    if (e.target !== e.currentTarget || e.propertyName !== 'transform') return;
    if (!list.settling) {
      // The swap landed the previous list's move already (the effect above): nothing is pending.
      console.debug(
        `[reel-viewer] a ${e.type} for a move the current list did not start - nothing to land`
      );
      return;
    }
    if (e.type === 'transitioncancel') {
      console.warn('[reel-viewer] the track move was cancelled - landing where it was going');
    }
    list.settling = false;
    const next = list.afterSettle;
    list.afterSettle = null;
    next?.();
  }

  /**
   * Steps the current carousel to its previous or next media. Nothing waits on a landing: the strip
   * moves by its own transition from where the finger left it, the index moves at once, so the
   * media that leaves unmounts its player at once (only the visible media plays).
   */
  function stepMedia(verdict: 'media-next' | 'media-prev') {
    const post = list.reels[list.index];
    const at = mediaPositionOf(post);
    const target = stepMediaIndex(at.index, verdict, at.count);
    list.mediaDragging = false;
    list.mediaDragX = 0;
    if (!post || target === at.index) return;
    console.debug(`[reel-viewer] ${verdict} on ${post.id}: ${at.index} -> ${target}`);
    // The page's settle is kept: the next post's preload goes on behind the strip.
    list.mediaIndexById = { ...list.mediaIndexById, [post.id]: target };
  }

  /** Carries out a verdict: the track leaves towards it, then the index moves and the track rests. */
  function go(verdict: ReelSwipeVerdict) {
    if (verdict === 'media-next' || verdict === 'media-prev') {
      stepMedia(verdict);
      return;
    }
    list.mediaDragging = false;
    list.mediaDragX = 0;
    const height = frame?.clientHeight ?? window.innerHeight;
    const width = frame?.clientWidth ?? window.innerWidth;
    const target = stepReelIndex(list.index, verdict, list.reels.length);
    if (verdict === 'close') {
      console.debug('[reel-viewer] closed by a swipe');
      settle(width, 0, () => overlay.dismissFromUi());
      return;
    }
    if (target === list.index) {
      settle(0, 0);
      return;
    }
    console.debug(`[reel-viewer] ${verdict}: ${list.index} -> ${target}`);
    // The landing belongs to the list the move started on: a list replaced meanwhile keeps its own.
    const moved = list;
    settle(0, verdict === 'next' ? -height : height, () => {
      // The track has landed one screen away; moving the index there is the same picture at rest.
      moved.settling = false;
      // The reel landed on has not settled IN THIS VISIT, whatever it did before.
      moved.settledId = null;
      moved.index = target;
      moved.offsetY = 0;
    });
  }

  let viewerEl = $state<HTMLDivElement | null>(null);

  /**
   * THE OVERLAY IS HIDDEN (owner, 2026-11-18, [reels](docs/wiki/frontend/modules/reels.md)): a single
   * tap on the picture hides the caption, the author row, the rail, the top tabs and the close
   * button, and the next tap brings them back (`reelOverlayTap`, on each slide). Only the player's
   * thin line stays. It is SHOWN AGAIN on every page (a reel or a new list): a hidden overlay is
   * the reader's choice about THIS reel, never a mode that outlives it.
   */
  let overlayHidden = $state(false);
  let closeButton = $state<HTMLElement | null>(null);

  function toggleOverlay() {
    // Focus inside the parts about to go inert (a rail button, the close button) would drop to the body
    // of an aria-modal dialog: it is handed to the way back instead, once that button exists.
    const focused = document.activeElement;
    const focusWasInside =
      !!focused &&
      !!viewerEl?.contains(focused) &&
      !!focused.closest('[data-reel-caption], [data-reel-rail], [data-reel-top-scrim]');
    overlayHidden = !overlayHidden;
    console.debug(`[reel-viewer] overlay ${overlayHidden ? 'hidden' : 'shown'} by a tap`);
    if (overlayHidden && focusWasInside) {
      void tick().then(() => {
        console.debug('[reel-viewer] focus was in the hidden overlay - moved to the way back');
        viewerEl?.querySelector<HTMLElement>('[data-reel-overlay-show]')?.focus();
      });
    }
  }

  /** The sr-only button: the way back for a reader who cannot tap the picture; focus lands on the close button. */
  function showOverlayFromButton() {
    overlayHidden = false;
    console.debug('[reel-viewer] overlay shown by the assistive button');
    void tick().then(() => closeButton?.focus());
  }

  $effect(() => {
    void list;
    // Keyed on the POST on show, not only the index: a reel removed under the reader (expired, gone) lets
    // the next one slide into the same index, and the overlay the reader hid is not that reel's.
    void list.reels[list.index]?.id;
    if (untrack(() => overlayHidden)) {
      console.debug('[reel-viewer] a new page - the overlay is shown again');
      overlayHidden = false;
    }
  });

  /**
   * THE MOUSE WHEEL TURNS THE PAGE (user, 2026-10-19, desktop): one gesture, one page, through
   * `go` - the arrow buttons' path (`reels/reelWheel.ts`). Not while the comments sheet is open nor
   * over a child that scrolls (the list scrolls instead), never on ctrl+wheel (zoom) or a horizontal
   * scroll. Non-passive, on the viewer only, so `preventDefault` runs exactly when the event is
   * consumed; removed with the viewer.
   */
  $effect(() =>
    guarded('the wheel effect', () => {
      const el = viewerEl;
      if (!el) return;
      const lock = new WheelPageLock();
      function onWheel(e: WheelEvent) {
        const step = wheelStep(e);
        if (
          !step ||
          list.commentsFor ||
          list.shareFor ||
          wheelOverVolume(e.target) ||
          wheelOverScrollable(e.target, el!)
        )
          return;
        e.preventDefault();
        // Free when the wheel was quiet AND the last page has landed (`settling` clears on landing).
        const free = lock.free && !list.settling;
        lock.heard();
        if (!free) return;
        console.debug(`[reel-viewer] wheel: ${step}`);
        go(step);
      }
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => {
        el.removeEventListener('wheel', onWheel);
        lock.dispose();
      };
    })
  );

  // Touch listeners by hand with `passive: false`: Svelte registers touch handlers as passive, where
  // `preventDefault()` is ignored and the page would scroll under the drag. THE MOUSE DRIVES THE SAME
  // GESTURE (owner, 2026-11-06: a carousel is dragged on a desktop too) through pointer events of
  // type `mouse` - a touch or a pen keeps the touch path, so nothing is read twice.
  $effect(() =>
    guarded('the gesture effect', () => {
      const el = frame;
      if (!el) return;
      let gesture: GestureKind | null = null;
      let start: Sample = { x: 0, y: 0, t: 0 };
      let samples: Sample[] = [];
      /** A mouse drag that moved the page: the click it ends with is not a tap. */
      let swallowClick = false;
      const sampleOf = (t: Touch, time: number): Sample => ({
        x: t.clientX,
        y: t.clientY,
        t: time,
      });

      /** A press: whether it starts a gesture of ours. */
      function begin(target: EventTarget | null, at: Sample, pointers: number) {
        if (pointers >= 2 && gesture && gesture !== 'pending' && gesture !== 'pinch') {
          // A second finger landed on a drag already taken: the pinch owns the touch (pinch to
          // peek, owner 2026-12-15), so the drag is given back - the page springs home, no verdict.
          // BEFORE the early return below: a finger landing on a button or the rail must not leave
          // the page mid-drag with no gesture to end it.
          console.debug(
            `[reel-viewer] a second finger landed on a ${gesture} - the drag is given back`
          );
          list.mediaDragging = false;
          list.mediaDragX = 0;
          settle(0, 0);
        }
        if ((target as HTMLElement | null)?.closest?.(NOT_A_GESTURE) || list.settling) {
          gesture = null;
          return;
        }
        gesture = pointers >= 2 ? 'pinch' : 'pending';
        start = at;
        samples = [start];
      }

      /**
       * A move. `claim` takes it from the engine and says whether it could (a touch the engine is
       * already scrolling cannot be claimed). False when the move is not ours.
       */
      function move(now: Sample, claim: () => boolean): boolean {
        if (!gesture || gesture === 'pinch') return false;
        samples.push(now);
        if (samples.length > 12) samples.shift();
        const dx = now.x - start.x;
        const dy = now.y - start.y;
        if (gesture === 'pending') {
          // Classified ONCE, then kept until the finger lifts: a swipe that curves stays a swipe.
          gesture = classifyMove({ dx, dy, zoomed: false, touches: 1 });
          if (gesture === 'pending') return false;
          console.debug(`[reel-viewer] drag locked to ${gesture}`);
        }
        // A move the engine is already scrolling is not ours: the drag stands down and springs back.
        if (!claim()) {
          gesture = null;
          list.mediaDragging = false;
          list.mediaDragX = 0;
          settle(0, 0);
          return false;
        }
        const o = reelDragOffset(
          gesture,
          dx,
          dy,
          list.index > 0,
          list.index < list.reels.length - 1,
          mediaPositionOf(list.reels[list.index])
        );
        list.offsetX = o.x;
        list.offsetY = o.y;
        list.mediaDragging = true;
        list.mediaDragX = o.mediaX;
        return true;
      }

      /** A release: what the drag meant. */
      function end(at: Sample) {
        const kind = gesture;
        gesture = null;
        if (!kind || kind === 'pending' || kind === 'pinch') return;
        samples.push(at);
        go(
          reelReleaseVerdict({
            kind,
            dx: at.x - start.x,
            dy: at.y - start.y,
            velocity: releaseVelocity(samples),
            width: el!.clientWidth,
            height: el!.clientHeight,
            hasPrevious: list.index > 0,
            hasNext: list.index < list.reels.length - 1,
            media: mediaPositionOf(list.reels[list.index]),
          })
        );
      }

      // A cancel ends a drag of OURS; one arriving while a page lands (no drag was taken) moves nothing.
      function cancel() {
        if (!gesture) return;
        gesture = null;
        list.mediaDragging = false;
        list.mediaDragX = 0;
        settle(0, 0);
      }

      function onStart(e: TouchEvent) {
        begin(e.target, sampleOf(e.touches[0], e.timeStamp), e.touches.length);
      }

      function onMove(e: TouchEvent) {
        if (e.touches.length !== 1) return;
        move(sampleOf(e.touches[0], e.timeStamp), () => claimTouchMove(e));
      }

      function onEnd(e: TouchEvent) {
        if (!gesture || e.touches.length > 0) return;
        end(sampleOf(e.changedTouches[0], e.timeStamp));
      }

      const pointSample = (e: PointerEvent): Sample => ({
        x: e.clientX,
        y: e.clientY,
        t: e.timeStamp,
      });

      function onPointerDown(e: PointerEvent) {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        swallowClick = false;
        begin(e.target, pointSample(e), 1);
      }

      function onPointerMove(e: PointerEvent) {
        if (e.pointerType !== 'mouse' || !gesture) return;
        if (e.buttons === 0) {
          // The button is up and no pointerup came (a context menu opened mid-drag): the drag is over.
          console.debug('[reel-viewer] a mouse drag lost its pointerup - cancelled');
          swallowClick = false;
          cancel();
          return;
        }
        if (
          move(pointSample(e), () => {
            // A mouse drag is ours once it moved past the slop: no text selection, no image drag.
            e.preventDefault();
            return true;
          })
        ) {
          swallowClick = true;
        }
      }

      function onPointerUp(e: PointerEvent) {
        if (e.pointerType !== 'mouse' || !gesture) return;
        end(pointSample(e));
        // The click this pointerup makes is dispatched in the same task; a drag that ends outside
        // the frame makes none, so the flag must not outlive this frame and eat a later real tap.
        if (swallowClick) requestAnimationFrame(() => (swallowClick = false));
      }

      /**
       * THE CLICK THAT ENDS A MOUSE DRAG IS NOT A TAP: it would pause the video under it and count
       * towards a double tap's like - and, ending on a caption's LINK (owner, 2026-11-06: a post with
       * a link is in CanaReels), it would open it. Taken in the capture phase of the WINDOW, before
       * the document's link handler (`installAppLinkClickHandler`, which leaves a prevented click
       * alone), the slide's double tap and the player see it; only a click inside the viewer.
       */
      function onClickCapture(e: MouseEvent) {
        if (!swallowClick || !(e.target instanceof Node) || !el!.contains(e.target)) return;
        swallowClick = false;
        console.debug('[reel-viewer] the click ending a mouse drag is not a tap - swallowed');
        e.preventDefault();
        e.stopPropagation();
      }

      el.addEventListener('touchstart', onStart, { passive: false });
      el.addEventListener('touchmove', onMove, { passive: false });
      el.addEventListener('touchend', onEnd, { passive: false });
      el.addEventListener('touchcancel', cancel);
      el.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('click', onClickCapture, { capture: true });
      // A picture's native drag would steal the mouse's pointer events (`pointercancel`).
      const noNativeDrag = (e: DragEvent) => e.preventDefault();
      el.addEventListener('dragstart', noNativeDrag);
      return () => {
        el.removeEventListener('dragstart', noNativeDrag);
        el.removeEventListener('touchstart', onStart);
        el.removeEventListener('touchmove', onMove);
        el.removeEventListener('touchend', onEnd);
        el.removeEventListener('touchcancel', cancel);
        el.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('click', onClickCapture, { capture: true });
      };
    })
  );

  /** How far one arrow key scrolls an unfolded caption: about two lines of its text. */
  const CAPTION_LINE_STEP = 40;

  /**
   * While the current reel's caption is UNFOLDED (`ReelSlide`, `data-reel-caption-open`), the up and
   * down keys scroll ITS text, as a drag there does, instead of turning the reel. True when it took
   * the key.
   */
  function scrollOpenCaption(e: KeyboardEvent): boolean {
    const down = e.key === 'ArrowDown' || e.key === 'PageDown';
    const up = e.key === 'ArrowUp' || e.key === 'PageUp';
    if (!down && !up) return false;
    const caption = frame?.querySelector<HTMLElement>('[data-reel-caption-open]');
    if (!caption) return false;
    e.preventDefault();
    const step = e.key.startsWith('Page') ? caption.clientHeight * 0.9 : CAPTION_LINE_STEP;
    caption.scrollBy({ top: down ? step : -step });
    return true;
  }

  /** The page on screen is a carousel: the left and right keys step its media. */
  const carouselOnScreen = $derived(mediaPositionOf(list.reels[list.index]).count > 1);

  /** The keyboard: up/down page, left/right a carousel's media, Escape closes. A key the player already used is left to it. */
  function onKeydown(e: KeyboardEvent) {
    // The comments sheet has the keyboard while it is open: its field types, and Escape closes IT.
    // With the information panel open the keyboard is ITS: Escape closes the panel (the slide's capture
    // handler), and the arrows never page the viewer under it.
    if (e.defaultPrevented || list.settling || list.commentsFor || list.shareFor || infoOpen)
      return;
    if (scrollOpenCaption(e)) return;
    // Focus in the file chips' box: up and down scroll it natively, they never page the reel.
    if (
      (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
      (e.target as HTMLElement | null)?.closest?.('[data-reel-file-chips]')
    )
      return;
    if (e.key === 'ArrowDown' || e.key === 'PageDown') {
      e.preventDefault();
      go('next');
    } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
      e.preventDefault();
      go('prev');
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && carouselOnScreen) {
      // A carousel's media, left and right: the swipe's own step. Off a carousel the keys are free.
      e.preventDefault();
      go(e.key === 'ArrowRight' ? 'media-next' : 'media-prev');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      overlay.dismissFromUi();
    }
  }

  /**
   * A THROW INSIDE THE VIEWER (its boundary: a slide, a sheet, the rail; or `guarded`: one of its
   * own effects, which a boundary in its template cannot see): a defect of this viewer, said as one
   * with where it came from, then the viewer closes ONCE - the feed behind it stays as it was. It
   * reads nothing of the list, which may be what threw.
   */
  let crashed = false;
  function closeOnCrash(error: unknown, where = 'its content') {
    console.error(
      `[reel-viewer] the viewer failed in ${where} - closed, the page behind it kept:`,
      error
    );
    if (crashed) return;
    crashed = true;
    showToast(m.reels_viewer_crashed(), 'error');
    overlay.dismissFromUi();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- AN ERROR INSIDE THE VIEWER CLOSES THE VIEWER, NOT THE PAGE BEHIND IT (production, 1.6.10: a slide's
     throw reached the route's boundary and took the whole feed down). A visible feature inside a page
     takes its own boundary (architecture.md, "boundaries are placed by blast radius"): the line
     accuses, the reader is told, and the viewer closes through its history entry - nothing is drawn
     in its place, the feed under it never left. -->
<svelte:boundary onerror={(error) => closeOnCrash(error)}>
  <div {@attach fromAction(portal)}>
    <div
      bind:this={viewerEl}
      {@attach fromAction(coversScreen, () => true)}
      style:z-index={layer.z}
      class="fixed inset-0 overflow-hidden bg-black text-white {expandOrigin
        ? 'motion-expand-in'
        : ''}"
      style:transform-origin={expandOrigin ? `${expandOrigin.x}px ${expandOrigin.y}px` : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={m.reels_viewer_label()}
      data-reel-viewer
    >
      {#if overlayHidden}
        <!-- THE WAY BACK FOR ASSISTIVE TECHNOLOGY AND THE KEYBOARD: while the overlay is hidden its controls
             are neither focusable nor announced, and a screen reader's activation is no tap of the
             picture. It is the FIRST element of the viewer (before the track, the player's slider and the arrows), so
             it is the first stop of the tab order and the reader; it is drawn only while focused from
             the keyboard. -->
        <Button
          variant="bare"
          class="focus-visible:ring-accent-icon sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:rounded-full focus-visible:bg-black/70 focus-visible:px-4 focus-visible:py-2 focus-visible:text-sm focus-visible:font-semibold focus-visible:text-white focus-visible:ring-2"
          onclick={showOverlayFromButton}
          data-reel-overlay-show
        >
          {m.reels_overlay_show()}
        </Button>
      {/if}
      <!-- THE REEL SHRINKS INTO A CARD while the comments are open (transform only, the motion scale of
         design-reference "Motion"; the global reduced-motion rule makes it instant). The corner radius is
         set at once, not animated, and is drawn at the card's scale, so it reads about 12 px. -->
      <div
        bind:this={frame}
        class="absolute inset-0 touch-none {commentsCard ? 'overflow-hidden rounded-3xl' : ''}"
        style:transform-origin="50% 0"
        style:transform={
          commentsCard
            ? 'translate3d(0, calc(var(--safe-area-inset-top, 0px) + 0.75rem), 0) scale(0.34)'
            : 'none'
        }
        style:transition="transform var(--motion-slow) var(--motion-ease-out)"
        data-reel-card={commentsCard}
      >
        <div
          class="absolute inset-0"
          style:transform="translate3d({list.offsetX}px, calc({-list.index *
          100}% + {list.offsetY}px),
          0)"
          style:transition={
            list.settling ? `transform ${GESTURE.SETTLE_MS}ms cubic-bezier(0.2, 0, 0, 1)` : 'none'
          }
          ontransitionend={onTransitionEnd}
          ontransitioncancel={onTransitionEnd}
          data-reel-track
        >
          <!-- Each slide is keyed by and HANDED its slot's post, never `reels[i]` read again: a slide
             torn down after a change of order still reads the post it was drawn for. -->
          {#each slots as slot (slot.post.id)}
            <div class="absolute inset-x-0 h-full" style:top="{slot.i * 100}%">
              <ReelSlide
                post={slot.post}
                active={slot.i === list.index}
                preload={slot.i === list.index + 1 && currentSettled}
                onReady={() => markSettled(slot.post)}
                onMediaGone={onMediaGone ? () => onMediaGone(slot.post.id) : undefined}
                onLike={likerId ? () => likeReel(slot.post) : undefined}
                rail={railFor(slot.post)}
                mediaIndex={mediaPositionOf(slot.post).index}
                turnedOverVideo={slot.i === list.index && landscapeVideoShown}
                mediaDragX={slot.i === list.index ? list.mediaDragX : 0}
                mediaDragging={slot.i === list.index && list.mediaDragging}
                onMediaStep={(step) => !list.settling && slot.i === list.index && go(step)}
                {overlayHidden}
                onToggleOverlay={toggleOverlay}
                bind:infoOpen
              />
            </div>
          {/each}
        </div>
      </div>

      <!-- THE TOP SCRIM (user, 2026-10-23: the status bar icons vanished on black) lies under the
         close button and the phone's status bar, so white icons read on a bright reel too; the
         native icons themselves are held light (`holdNativeBar`). The X has no disc: a disc
         against a letterboxed frame's rounded corner read as overlapping it. Safe-area aware. -->
      <div
        inert={overlayHidden}
        class="pointer-events-none absolute inset-x-0 top-0 grid grid-cols-[1fr_auto_1fr] items-start bg-linear-to-b from-black/50 to-transparent px-2 pt-[calc(var(--safe-area-inset-top,0px)+0.5rem)] pb-6 transition-[opacity,visibility] duration-150 motion-reduce:transition-none {overlayHidden
          ? 'invisible opacity-0'
          : ''}"
        style={sideSafePadding('0.5rem')}
        data-reel-top-scrim
      >
        <Button
          bind:el={closeButton}
          variant="bare"
          class="ui-icon-button focus-visible:ring-accent-icon pointer-events-auto col-start-1 justify-self-start rounded-full outline-none focus-visible:ring-2"
          aria-label={m.reels_viewer_close()}
          title={m.reels_viewer_close()}
          onclick={() => overlay.dismissFromUi()}
        >
          <X size={26} strokeWidth={2.5} class="drop-shadow-md" />
        </Button>
        {#if orderChoice && !landscapePhone}
          <!-- "Pour toi" / "Récents" (owner, 2026-11-10; restyled 2026-11-11 as TikTok and Instagram
             draw it): bare white tabs on the video, the selected one brighter and underlined, a
             text shadow keeping both readable on a bright reel. The empty box after it balances the X. -->
          <div
            class="pointer-events-auto col-start-2 {orderChoice.busy ? 'opacity-70' : ''}"
            data-reel-order
          >
            <SegmentedControl
              items={REEL_ORDERS.map((key) => ({ key, label: REEL_ORDER_LABELS[key]() }))}
              value={orderChoice.value}
              onSelect={(key) => orderChoice.onChange(key)}
              label={m.reels_order_label()}
              variant="overlay"
              activation="manual"
              class="w-56"
            />
          </div>
        {/if}
        {#if showRotate}
          <!-- Over a landscape video only: landscape past the rotation lock, and back. The bar is a
             THREE-COLUMN GRID (`1fr auto 1fr`): the X is the first column, the order tabs the
             middle one and this button the last, so the tabs are centred on the screen whether or
             not the button exists - a flex row balanced by a spacer moved them by the difference
             of the two widths (owner, iPhone, 2026-11-14). -->
          <div class="pointer-events-auto col-start-3 justify-self-end" data-reel-rotate>
            <RotateButton onrotate={rotateLandscapeVideo} />
          </div>
        {/if}
      </div>

      <!-- A pointer has no swipe: the two steps are buttons on a wide screen. -->
      <div
        class="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 flex-col gap-2 any-pointer-fine:flex"
      >
        <Button
          variant="bare"
          class="ui-icon-button focus-visible:ring-accent-icon pointer-events-auto rounded-full bg-white/15 outline-none hover:bg-white/25 focus-visible:ring-2 disabled:opacity-30"
          aria-label={m.reels_viewer_prev()}
          title={m.reels_viewer_prev()}
          disabled={list.index === 0}
          onclick={() => !list.settling && go('prev')}
        >
          <ChevronUp size={22} strokeWidth={2.5} />
        </Button>
        <Button
          variant="bare"
          class="ui-icon-button focus-visible:ring-accent-icon pointer-events-auto rounded-full bg-white/15 outline-none hover:bg-white/25 focus-visible:ring-2 disabled:opacity-30"
          aria-label={m.reels_viewer_next()}
          title={m.reels_viewer_next()}
          disabled={list.index >= list.reels.length - 1}
          onclick={() => !list.settling && go('next')}
        >
          <ChevronDown size={22} strokeWidth={2.5} />
        </Button>
      </div>

      {#if commentsPost && likerId}
        <ReelCommentsSheet
          post={commentsPost}
          currentUserId={likerId}
          onChange={setPost}
          onClosing={() => (list.commentsLeaving = true)}
          onClose={() => {
            list.commentsFor = null;
            list.commentsLeaving = false;
          }}
        />
      {/if}

      {#if reporting}
        <ReportReasonDialog
          open
          title={m.post_report_post_title()}
          targetPreview={reporting.markdown}
          submitting={reportSubmitting}
          onSubmit={submitReport}
          onClose={() => (reporting = null)}
        />
      {/if}

      {#if ShareSheet && list.shareFor}
        {const sharedReel = $derived(list.reels.find((r) => r.id === list.shareFor))}
        <ShareSheet
          open
          postId={list.shareFor}
          onClose={() => (list.shareFor = null)}
          canRepost={sharedReel?.canRepost === true}
          repostedByMe={sharedReel?.repostedByMe === true}
          onRepostChange={(id, reposted) => {
            // WP-F6: the server's answer, written onto the reel so the next sheet offers the right row.
            const reel = list.reels.find((r) => r.id === id);
            if (reel) setPost({ ...reel, repostedByMe: reposted, canRepost: !reposted });
          }}
          onSentInApp={() => {
            // The link waits in a conversation's composer, under this viewer: step aside for it.
            console.debug('[reel-viewer] closed: the reel was sent into a conversation');
            overlay.dismissFromUi();
          }}
        />
      {/if}
    </div>
  </div>
</svelte:boundary>
