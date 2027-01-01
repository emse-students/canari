<script lang="ts" module>
  /** The reels already reported as carrying no video - shared by every slide, never read reactively. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a log's memory, never rendered
  const reportedWithoutVideo = new Set<string>();
  /** The rows reported as outside the CanaReels rule (`fullScreenPageOf`), same lifetime. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a log's memory, never rendered
  const reportedOutOfRule = new Set<string>();
</script>

<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * One reel in the full-screen viewer (C7): its video filling the screen, and who published it with
   * the caption over the bottom of the picture.
   *
   * THE OVERLAY IS THE POST CARD'S, NOT A SECOND COPY (user, 2026-10-16): the publisher's picture,
   * name and link are `PostAuthorAvatar` / `postAuthorName` / `postAuthorHref`, the text is
   * `PostMarkdown` - so an association post shows the association, a hidden author links nowhere,
   * and the description renders as its card does. Two lines, then "Voir plus" unfolds it in place.
   *
   * ONLY THE CURRENT REEL MOUNTS A PLAYER. The video is `PostMedia`'s, in gallery mode - the same
   * download, stream (a segmented video plays as it arrives) and failure state as everywhere else,
   * with `VideoPlayer`, its bar and the app's one sound answer. A neighbour draws its FIRST FRAME as
   * a picture instead (`reelPosters`, else the publisher's ThumbHash), because every mounted player
   * counts as an open viewer and claims playback (`followVideoSound`); once the reel on screen has
   * SETTLED (whole and playing) the NEXT reel preloads its video (`ReelPreload`), so its player
   * takes the warm path and shows the first frame the moment the swipe lands.
   *
   * THE SAVE BUTTON (`ReelSaveButton`) is in the player's bar next to the volume button, for every
   * reel (user, 2026-10-09: "public or not"). Nothing here claims the video is protected.
   *
   * A POST OF ONE PICTURE IS A PAGE TOO (user, 2026-10-19, as Instagram's Reels mix them): the
   * same frame, overlay and rail, its picture in place of the video and no player bar
   * (`reels/fullScreenPost.ts` says which page a row is). THE RAIL (`ReelActionRail`) is drawn
   * when the viewer hands its actions over - a post's reel, never a conversation's.
   *
   * A POST OF SEVERAL PICTURES AND VIDEOS IS A CAROUSEL PAGE (owner, 2026-11-06, as on Instagram):
   * its media sit side by side in a STRIP inside the one frame, the viewer says which is visible
   * (`mediaIndex`) and where a held horizontal drag has taken the strip (`mediaDragX`), and dots
   * on the media's bottom edge, above the author line, say the position. Each media is a `ReelMediaPane`, which owns its download,
   * player and settle; `carouselMediaRole` says which pane is active, drawn and fetched ahead. The
   * caption, the rail, the reactions and the comments belong to the POST, never to a media: they
   * do not move with the strip. The rail's save and sound follow the VISIBLE media - a video has
   * them, a picture has neither (no picture save exists; a photo page has none either).
   *
   * A LIVE REPLAY IS A PAGE TOO (owner, 2026-11-09): no strip, no media - `ReplayPane` plays the
   * live's own segments in the shared player, and the rail's save is the replay's (segment by
   * segment). It has NO repost anywhere (the rail never had one: its "Envoyer a..." sends a link).
   */
  import VideoPoster from '$lib/components/shared/VideoPoster.svelte';
  import type { PostEntity } from '$lib/posts/api';
  import PostAuthorAvatar from '$lib/components/posts/PostAuthorAvatar.svelte';
  import PostMarkdown from '$lib/components/posts/PostMarkdown.svelte';
  import {
    postAuthorHref,
    postAuthorLinkLabel,
    postAuthorName,
    revealedPostAuthor,
  } from '$lib/posts/postAuthorName';
  import { republishedByText } from '$lib/posts/republication';
  import RevealedAuthorLine from '$lib/components/posts/RevealedAuthorLine.svelte';
  import StudentsOnlyChip from '$lib/components/posts/StudentsOnlyChip.svelte';
  import InstitutionReachChip from '$lib/components/posts/InstitutionReachChip.svelte';
  import { ChevronLeft, ChevronRight, Repeat2 } from '@lucide/svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { REEL_FRAME_RATIO } from '$lib/reels/reelFrame';
  import { watchClampOverflow } from '$lib/utils/posts/clampOverflow';
  import { exactDate, timeAgo } from '$lib/utils/time';
  import { m } from '$lib/paraglide/messages';
  import ReelFrame from './ReelFrame.svelte';
  import {
    orientationCanBeForced,
    viewportOrientation,
  } from '$lib/mobile/screenOrientation.svelte';
  import ReelSaveButton from './ReelSaveButton.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MediaInfoPanel from '$lib/components/shared/MediaInfoPanel.svelte';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import type { MediaViewerInfo } from '$lib/utils/mediaViewerInfo';
  import { Flag, Info } from '@lucide/svelte';
  import ReelMoreMenu from './ReelMoreMenu.svelte';
  import VideoSoundButton from '$lib/components/ui/player/VideoSoundButton.svelte';
  import { videoSound } from '$lib/stores/videoSound.svelte';
  import { landscapeZones } from './landscapeLayout';
  import ReelMediaPane from './ReelMediaPane.svelte';
  import ReelFileChips from './ReelFileChips.svelte';
  import ReplayPane from './ReplayPane.svelte';
  import { saveReplayFlow } from '$lib/live/replaySaveFlow';
  import DoubleTapHeart from '$lib/components/posts/DoubleTapHeart.svelte';
  import { doubleTapLike } from '$lib/actions/doubleTapLike';
  import { reelOverlayTap } from '$lib/actions/reelOverlayTap';
  import { declaredLengthMs } from '$lib/reels/declaredLength';
  import type { Point } from '$lib/utils/viewerGestures';
  import ReelActionRail from './ReelActionRail.svelte';
  import {
    fullScreenMediaKindOf,
    fullScreenMediaListOf,
    fullScreenMediaOf,
    fullScreenFilesOf,
    viewerPageOf,
  } from '$lib/reels/fullScreenPost';
  import { carouselMediaRole } from '$lib/reels/reelViewerNav';
  import { GESTURE } from '$lib/utils/viewerGestures';
  import { reactionTotal, type ReelRailActions } from '$lib/reels/reelRail';
  import { commentCountOf } from '$lib/posts/commentChange';
  import { clearanceAboveSeekLineRem } from '$lib/components/ui/player/seekLineGeometry';

  /** A row of the "..." menu (the post menu's own row shape). */
  const MENU_ROW =
    'flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-text-main transition-colors outline-none hover:bg-accent/10 hover:text-accent-text focus-visible:ring-accent-icon focus-visible:ring-2 [&>svg]:shrink-0';
  /** The "Voir plus" toggle's visible line height, in rem (`text-xs`, one line). */
  const CAPTION_TOGGLE_LINE_REM = 1;

  interface Props {
    post: PostEntity;
    /** The reel on screen: it plays. */
    active: boolean;
    /** The reel after the current one: its video is fetched ahead. */
    preload: boolean;
    /**
     * A double tap on the reel asks the viewer to like it. True when the reel now carries the
     * reader's reaction (given now or before), which is when the heart is drawn. Absent - a reel
     * opened from a conversation, which is not a post - a double tap does nothing.
     */
    onLike?: () => boolean;
    /** The rail's actions (`ReelActionRail`); absent, no rail is drawn. */
    rail?: ReelRailActions;
    /**
     * The reel on screen is SETTLED: its whole file is in and, for a video, it is playing. Only
     * then does the viewer start the next reel's preload, so a weak link spends itself on the reel
     * being watched first.
     */
    onReady?: () => void;
    /**
     * The media service answered `410`: the reel's file is gone for good. A conversation's reel
     * records it on its message so the tile behind draws the tombstone (RC-6); a feed reel has
     * no such record and passes nothing.
     */
    onMediaGone?: () => void;
    /** On a carousel page: the visible media (the viewer's, kept per post). 0 elsewhere. */
    mediaIndex?: number;
    /** The viewer's verdict: this slide is on show and its visible media is a landscape video. */
    turnedOverVideo?: boolean;
    /** Where a held horizontal drag has taken the carousel's strip, in px; 0 at rest. */
    mediaDragX?: number;
    /** A drag holds the strip: it follows the finger with no transition. */
    mediaDragging?: boolean;
    /** The carousel's arrow buttons (a pointer has no swipe): the previous or next media. */
    onMediaStep?: (step: 'media-prev' | 'media-next') => void;
    /**
     * THE OVERLAY IS HIDDEN (owner, 2026-11-18): the caption, the author row and the rail are
     * invisible, so neither focusable nor announced (`invisible` + `inert`); only the player's line
     * stays. The viewer owns the flag (it also hides the top tabs and the close button) and resets it
     * on every page.
     */
    overlayHidden?: boolean;
    /** A single tap on the picture: the viewer hides or shows its overlay. Absent, a tap does nothing. */
    onToggleOverlay?: () => void;
    /**
     * The information panel is open on THIS slide, if it is on show. BINDABLE because the viewer
     * must know: with the panel open the keyboard and the pager belong to it (Escape closes the
     * panel, not the viewer), and a page change closes it.
     */
    infoOpen?: boolean;
  }

  let {
    post,
    active,
    preload,
    onLike,
    rail,
    onReady,
    onMediaGone,
    mediaIndex = 0,
    turnedOverVideo: turnedOverVideoOnShow = false,
    mediaDragX = 0,
    mediaDragging = false,
    onMediaStep,
    overlayHidden = false,
    onToggleOverlay,
    infoOpen = $bindable(false),
  }: Props = $props();

  /**
   * The page this row is drawn as. A row the CanaReels rule does not cover (the server chose it,
   * or a conversation built it) is drawn as a reel - the page it was before photos joined - and
   * said once in the log below.
   */
  const page = $derived(viewerPageOf(post) ?? 'reel');
  /** The reader's own reaction on the post, which the rail's heart draws. */
  const readerReaction = $derived((rail && post.reactions?.[rail.readerId]) || null);

  let hearts = $state<DoubleTapHeart | undefined>();
  let slideEl = $state<HTMLDivElement | undefined>();

  function likeOnDoubleTap(at: Point) {
    if (onLike?.()) hearts?.burst(at);
  }

  /** The reel's one video, the photo page's one picture, or a carousel's first media. */
  const media = $derived(fullScreenMediaOf(post));
  const video = $derived(page === 'reel' ? media : undefined);
  /**
   * The media the page draws, each with how it is drawn: a carousel's every picture and video, else
   * the page's one media (a reel's video, a photo page's picture).
   */
  const panes = $derived.by(() => {
    if (page === 'carousel') {
      return fullScreenMediaListOf(post).map((ref) => ({
        ref,
        kind: fullScreenMediaKindOf(ref) ?? ('photo' as const),
      }));
    }
    if (!media) return [];
    return [{ ref: media, kind: page === 'reel' ? ('video' as const) : ('photo' as const) }];
  });
  /** The visible media, clamped: a row whose media shrank (an edit) never points past its end. */
  const visibleIndex = $derived(Math.min(Math.max(mediaIndex, 0), Math.max(panes.length - 1, 0)));
  /**
   * What hides the overlay's parts (the caption block, the rail): invisible - out of the tab order and
   * the accessibility tree, taps falling through to the picture - and inert, with a short fade the
   * global reduced-motion rule makes instant. The way back is the next tap, or the viewer's
   * sr-only "show the controls" button.
   */
  const overlayHideClass = $derived(
    `transition-[opacity,visibility] duration-150 motion-reduce:transition-none ${overlayHidden ? 'invisible opacity-0' : ''}`
  );
  /** The size measured on the element on show, which wins over the declared one (the lightbox's rule). */
  let measuredSize = $state<{ width: number; height: number } | null>(null);
  /** Reads the pixel size off the picture or video the slide shows; `null` before it has loaded. */
  function measureShown(): { width: number; height: number } | null {
    const scope = slideEl?.querySelector('[data-reel-media-active]') ?? slideEl;
    const el = scope?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
    if (el instanceof HTMLImageElement && el.naturalWidth > 0) {
      return { width: el.naturalWidth, height: el.naturalHeight };
    }
    if (el instanceof HTMLVideoElement && el.videoWidth > 0) {
      return { width: el.videoWidth, height: el.videoHeight };
    }
    return null;
  }
  function openInfo() {
    measuredSize = measureShown();
    console.debug('[reel-slide] information panel opened', post.id, measuredSize);
    infoOpen = true;
  }
  /** The panel is THIS slide's only while the slide is on show (the flag is shared by the viewer's slides). */
  const infoShown = $derived(infoOpen && active);
  /** Back closes the panel before the viewer, as it does the reaction drawer. */
  const infoOverlay = bindHistoryOverlay(
    () => infoShown,
    () => (infoOpen = false)
  );
  /**
   * THE PANEL IS AN OVERLAY LIKE THE REACTION DRAWER: registered with the overlay stack, so its place
   * is its open order and the surfaces opened after it (the comments, the share sheet) sit above it.
   */
  const infoLayer = useOverlayLayer(() => infoShown, 'ReelInfoPanel');
  /**
   * ESCAPE PEELS THE PANEL FIRST, WHEREVER THE FOCUS IS: in the capture phase, so the viewer's own
   * Escape (which closes the whole viewer) never sees the key. A reel has no zoom to peel; the order
   * is the panel, then the viewer, as the lightbox's was the panel, the zoom, then the viewer.
   */
  function onInfoKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    infoOverlay.dismissFromUi();
  }
  $effect(() => {
    if (!infoShown) return;
    window.addEventListener('keydown', onInfoKeydown, true);
    return () => window.removeEventListener('keydown', onInfoKeydown, true);
  });
  /** The visible media is a video: the rail carries its sound (its save and information are every media's). */
  const visibleIsVideo = $derived(panes[visibleIndex]?.kind === 'video');
  /**
   * The visible media of this page has SETTLED (its pane's `onReady`); it gates the strip's
   * neighbours' fetch the way the viewer's own settle gates the next page's. Cleared when the page
   * leaves the screen or another media becomes visible.
   */
  let settledMedia = $state<number | null>(null);
  $effect(() => {
    if (!active || settledMedia !== visibleIndex) settledMedia = null;
  });

  function onPaneReady(i: number) {
    if (i !== visibleIndex) return;
    settledMedia = i;
    onReady?.();
  }
  /** What the rail's save takes: the post, and on a carousel the visible media of it. */
  const saveable = $derived(page === 'carousel' ? { ...post, mediaIndex: visibleIndex } : post);
  /** The media's own shape when it was recorded, else the canonical frame. */
  const ratio = $derived(
    media?.width && media?.height ? media.width / media.height : REEL_FRAME_RATIO
  );
  const authorName = $derived(postAuthorName(post));
  /** What the information panel says of the media on show: the post's publisher and day, the media's file. */
  const mediaInfo = $derived<MediaViewerInfo>({
    senderName: authorName,
    sentAt: post.publishedAt,
    fileName: panes[visibleIndex]?.ref.fileName,
    sizeBytes: panes[visibleIndex]?.ref.size,
    width: panes[visibleIndex]?.ref.width,
    height: panes[visibleIndex]?.ref.height,
  });
  const authorHref = $derived(postAuthorHref(post));
  /** The files and audio of the post: chips under the caption (owner, 2026-12-30). */
  const files = $derived(fullScreenFilesOf(post));
  /** As on the post card: "Anonyme" is the name, the author the reader was served is a small line. */
  const revealed = $derived(revealedPostAuthor(post));
  /** As on the post card: "Republie par X" beside the time (user, 2026-10-24). */
  const republished = $derived(
    republishedByText(post.republishedBy, post.repostedBy, post.repostedByMe === true)
  );

  /** The rail's reaction drawer is open: the tap-outside layer below is drawn. */
  let railDrawerOpen = $state(false);
  /** The caption unfolded in place ("Voir plus"); folded again when the reel leaves the screen. */
  let expanded = $state(false);
  let textEl = $state<HTMLDivElement | undefined>();
  /** Whether the folded text hides lines - measured, so a short caption shows no "Voir plus". */
  let overflows = $state(false);
  /**
   * A LANDSCAPE VIDEO is on show and the phone is turned (owner, 2026-11-12, #3407): the frame fills the
   * screen and the caption and the rail make room for the picture and the notch's side. Scoped to
   * this AND the native app (`orientationCanBeForced`): a desktop window is always wider than tall and
   * never turns, and the bare `landscape:` variant would match it too.
   */
  const turnedOverVideo = $derived(
    turnedOverVideoOnShow && viewportOrientation.landscape && orientationCanBeForced()
  );
  /** Whether the reel's frame reaches the screen bottom (`ReelFrame`): only then is the inset owed. */
  let frameReachesBottom = $state(true);
  /**
   * A LANDSCAPE VIDEO IN A PORTRAIT SCREEN (owner, 2026-11-14, iPhone): its frame is a thin strip in
   * the middle, and a caption and a rail laid over that strip were squeezed and half hidden. They
   * are drawn against the SCREEN instead, where a portrait reel carries them (Instagram's reels do
   * the same: the picture centred full width, the author, the text and the actions on the dark
   * page). A landscape window (a desktop, a turned phone) keeps them in the frame, which is wide.
   */
  const detachedOverlays = $derived(ratio > 1 && !viewportOrientation.landscape);
  /** The frame's box as `ReelFrame` measured it: the side margins a contained video leaves. */
  let frameBox = $state({ left: 0, top: 0, width: 0, height: 0, fillsStage: true });
  /** Which side margins of a turned video are wide enough for the text and the actions. */
  const zones = $derived(landscapeZones(frameBox.left));
  /**
   * LANDSCAPE (owner, 2026-12-14): the controls leave the picture. The rail is drawn on the slide,
   * vertically centred, at the right edge (the margin the contained video leaves; over the picture's
   * edge only when the picture fills the width); the text goes to the left margin when it is wide enough.
   */
  const landscapeSplit = $derived(turnedOverVideo);
  const textInMargin = $derived(landscapeSplit && zones.textInMargin);
  /** Whether what is drawn at the bottom touches the screen bottom, hence owes the inset. */
  const overlaysReachBottom = $derived(!landscapeSplit && (detachedOverlays || frameReachesBottom));

  /**
   * The room under the caption and the rail: the bottom safe-area inset when the frame reaches the
   * screen bottom, plus the clearance the seek line's touch zone owes a control above it - DERIVED
   * from the line's own height and the toggle's enlarged target (`seekLineGeometry`). A hand-picked
   * 1rem let a tap on "Voir plus" grab the seek line (owner, 2026-11-10 and 2026-11-11).
   */
  const bottomPad = $derived(
    `padding-bottom: calc(${overlaysReachBottom ? 'var(--safe-area-inset-bottom, 0px) + ' : ''}${clearanceAboveSeekLineRem(CAPTION_TOGGLE_LINE_REM)}rem)`
  );
  /** The rail carries a reel's tools (save, sound) even when it carries no social action. */
  /** The sound toggle shows on a reel, a replay, and a carousel page whose media on show is a video. */
  const showSound = $derived(page === 'reel' || page === 'replay' || visibleIsVideo);
  const showRail = $derived(!!rail || page === 'replay' || panes.length > 0);

  function setExpanded(next: boolean) {
    console.debug(`[reel-viewer] caption ${next ? 'expanded' : 'folded'} on ${post.id}`);
    expanded = next;
  }

  $effect(() => {
    if (!active && expanded) expanded = false;
  });

  $effect(() => {
    if (!textEl || expanded) return;
    return watchClampOverflow(textEl, (value) => (overflows = value));
  });

  /**
   * A REEL ON SCREEN WITH NO VIDEO IS A ROW THE SERVER WOULD NEVER HAVE CREATED - a reel IS its one
   * video (`assertCreateKindShape`). The slide can only draw the poster, a play glyph nothing can
   * play, so the line accuses the data upstream: dev's copy of production emptied two reels' media
   * and the iPhone 12 reading of v1.2.9-alpha.4 read them as "reels 2 and 3 never play".
   * ONCE PER REEL for the page's life: a return to it, or a refetch that rebuilds the slide, says
   * nothing new about the same row.
   */
  $effect(() => {
    if (active && page === 'reel' && !video && !reportedWithoutVideo.has(post.id)) {
      reportedWithoutVideo.add(post.id);
      console.error(
        `[reel-viewer] reel ${post.id} carries no video - a reel is its one video, nothing can play`
      );
    }
  });

  /**
   * A ROW THE CANAREELS RULE KEEPS OUT, ON SCREEN, means the server's list and the client's reading
   * of one row (`full-screen-post-sql.ts` against `fullScreenPost.ts`) disagree - the line accuses that
   * seam. Once per row, as above.
   */
  $effect(() => {
    if (active && viewerPageOf(post) === null && !reportedOutOfRule.has(post.id)) {
      reportedOutOfRule.add(post.id);
      console.error(
        `[reel-viewer] post ${post.id} is neither a reel nor one picture or video - the server listed a row the client keeps out`
      );
    }
  });
</script>

<!-- THE SAVE IS IN THE RAIL, UNDER THE SEND, FOR EVERY REEL (user, 2026-10-09: public or not, the
     member's own or anybody's; moved from the player's bar 2026-10-23, the sound under it). It
     saves what the viewer holds - the ref with its key that the player itself decrypts - so nothing
     here asks the server who owns the reel. -->
{#snippet moreMenu()}
  <ReelMoreMenu>
    {#snippet items(close)}
      {#if page === 'replay'}
        <ReelSaveButton reel={saveable} row onDone={close} save={() => saveReplayFlow(post)} />
      {:else}
        <ReelSaveButton reel={saveable} row onDone={close} />
        <!-- THE INFORMATION ROW (owner, 2026-11-26: one viewer for every post keeps what the media
             viewer offered): sender, date, name, size and pixel dimensions of the media on show
             (`MediaInfoPanel`, the lightbox's own). -->
        <Button
          variant="bare"
          role="menuitem"
          class={MENU_ROW}
          onclick={() => {
            close();
            openInfo();
          }}
          data-reel-info
        >
          <Info size={16} strokeWidth={2} aria-hidden="true" />
          {m.media_viewer_info()}
        </Button>
      {/if}
      {#if post.canReport === true && rail?.onReport}
        <Button
          variant="bare"
          role="menuitem"
          class={MENU_ROW}
          onclick={() => {
            close();
            rail?.onReport?.();
          }}
          data-reel-report
        >
          <Flag size={16} strokeWidth={2} aria-hidden="true" />
          {m.post_report_post_title()}
        </Button>
      {/if}
    {/snippet}
  </ReelMoreMenu>
{/snippet}

<!-- THE CAPTION AND THE RAIL, drawn inside the frame (`ReelFrame`) or, over a landscape video in a
     portrait screen, on the slide itself (`detachedOverlays`). One snippet, so the two places
     are never two copies. -->
{#snippet overlays()}
  {#if !textInMargin}
    {@render caption()}
  {/if}
  {#if !landscapeSplit}
    {@render railBlock()}
  {/if}
{/snippet}

{#snippet caption()}
  <!-- WHO PUBLISHED IT, AND WHAT THEY WROTE, BOTTOM-LEFT OVER A SCRIM (user, 2026-10-16, as on
       Instagram). Anchored to the bottom, so a longer text or 2x type grows UPWARD, above the
       player's bar. NEVER TALLER THAN THE FRAME: a letterboxed reel's frame can be shorter than
       half the screen, so the block is a column capped at the frame (`max-h-full`) and the text
       is the part that SHRINKS (`min-h-0`) and scrolls - the author row and the toggle stay.
       Above the tap-outside layer (`z-20` over its `z-10`). Pointer-transparent except the
       author link and the text controls, so a tap anywhere else still reaches the video.
       The bottom safe-area inset is paid ONLY when the frame reaches the screen bottom: a
       letterboxed frame sits well above the home indicator, and the inset there would leave the
       caption about one line. -->
  <div
    inert={overlayHidden}
    class="pointer-events-none absolute bottom-0 z-20 flex max-h-full flex-col text-white {textInMargin
      ? 'left-0 pr-3 pl-[calc(var(--safe-area-inset-left,0px)+0.75rem)]'
      : 'inset-x-0 bg-linear-to-t from-black/80 via-black/50 to-transparent'} {overlayHideClass} {textInMargin
      ? ''
      : turnedOverVideo
        ? 'pl-[calc(var(--safe-area-inset-left,0px)+1rem)] ' +
          (showRail
            ? 'pr-[calc(var(--safe-area-inset-right,0px)+4rem)]'
            : 'pr-[calc(var(--safe-area-inset-right,0px)+1rem)]')
        : showRail
          ? 'pr-16 pl-4'
          : 'pr-4 pl-4'} {expanded ? 'pt-4' : turnedOverVideo ? 'pt-6' : 'pt-16'}"
    data-reel-turned={turnedOverVideo ? '' : undefined}
    style={textInMargin ? `${bottomPad};width:${frameBox.left}px` : bottomPad}
    data-reel-caption
    data-reel-caption-zone={textInMargin ? 'margin' : 'frame'}
    data-reel-caption-inset={overlaysReachBottom ? 'safe-area' : 'none'}
  >
    {#if page === 'carousel' && panes.length > 1}
      <!-- WHERE THE READER IS IN THE CAROUSEL (owner, 2026-11-11, as Instagram's under the photo):
           one dot per media, the visible one lit, named "2 of 5". THE FIRST ROW OF THE CAPTION
           BLOCK, so it sits on the media's bottom edge directly above the author line, rises with
           the block when "Voir plus" unfolds it (the text is the part that shrinks, never this
           row) and clears the player's line by the block's own bottom padding. The negative
           margins undo the block's side padding so the row is centred on the MEDIA, not on the
           room the rail leaves; the dots are far narrower than that room. Pointer-transparent. -->
      <div
        class="pointer-events-none mb-2 -ml-4 flex shrink-0 items-center justify-center gap-2 self-stretch {showRail
          ? '-mr-16'
          : '-mr-4'}"
        role="img"
        aria-label={m.reels_carousel_position({ index: visibleIndex + 1, total: panes.length })}
        data-reel-carousel-dots
      >
        <!-- DISPLAY ONLY (owner, 2026-11-26): the position is shown, a swipe or an arrow moves it. -->
        <span class="flex gap-1" aria-hidden="true">
          {#each panes as _pane, i (i)}
            <span
              class="size-1.5 rounded-full drop-shadow-sm {i === visibleIndex
                ? 'bg-white'
                : 'bg-white/40'}"
              data-reel-carousel-dot={i === visibleIndex ? 'current' : ''}
            ></span>
          {/each}
        </span>
        <span
          class="text-2xs font-semibold text-white tabular-nums drop-shadow-sm"
          aria-hidden="true"
          data-reel-carousel-counter
        >
          {m.reels_carousel_counter({ index: visibleIndex + 1, total: panes.length })}
        </span>
      </div>
    {/if}
    <div class="flex min-w-0 shrink-0 items-center gap-2">
      {#if authorHref}
        <!-- ONE NAME AND ONE BOX FOR ASSISTIVE TECH: the link is named by its `aria-label` and its
             content is hidden from the tree, so VoiceOver no longer reads a second "Avatar de"
             element inside it, and the link's frame is its own 44 px row rather than a rect
             unioned from its children (iPhone 12, v1.2.9-alpha.4: the frame read 242 x 869 pt
             around a 20 pt picture and a 23 pt name). -->
        <a
          href={authorHref}
          class="focus-visible:ring-accent-icon pointer-events-auto flex min-h-11 min-w-0 items-center gap-2 rounded-full pr-2 outline-none focus-visible:ring-2"
          aria-label={postAuthorLinkLabel(post)}
          data-reel-author
        >
          <span class="shrink-0" aria-hidden="true"><PostAuthorAvatar {post} size="sm" /></span>
          <span class="text-fade text-sm font-bold" aria-hidden="true">{authorName}</span>
        </a>
      {:else}
        <span class="flex min-w-0 items-center gap-2" data-reel-author>
          <span class="shrink-0"><PostAuthorAvatar {post} size="sm" /></span>
          <span class="text-fade text-sm font-bold">{authorName}</span>
        </span>
      {/if}
      <!-- The same date (`publishedAt`, never the row's `createdAt`), from the same helper, as the post
           header's: the viewer has no header. And
           the same "Republie par X" beside it, which gives way BEFORE the name: the wrapper is
           `contents`, so the time, the dot and the icon are items of this row that never shrink,
           and the republishers are an item of basis 0 - they take only the room the name and the
           time leave, and truncate to nothing first. The name shrinks only when it alone and the
           time overflow the row. -->
      <span class="contents text-xs font-medium" data-reel-time-line>
        <span class="shrink-0 opacity-70" title={exactDate(post.publishedAt)}>
          {timeAgo(post.publishedAt)}
        </span>
        {#if post.studentsOnly}
          <StudentsOnlyChip onMedia />
        {/if}
        {#if post.reach}
          <InstitutionReachChip reach={post.reach} onMedia />
        {/if}
        {#if republished}
          <span class="shrink-0 opacity-70" aria-hidden="true">&middot;</span>
          <Repeat2 size={12} strokeWidth={2.5} class="shrink-0 opacity-70" aria-hidden="true" />
          <span class="text-fade min-w-0 flex-1 basis-0 opacity-70" data-reel-republished-by>
            <EmojiText text={republished} />
          </span>
        {/if}
      </span>
    </div>
    {#if revealed}
      <RevealedAuthorLine
        userId={revealed.userId}
        fallback={revealed.name}
        under={revealed.under}
        class="pointer-events-auto ml-8 shrink-0 text-white/80"
        tall
      />
    {/if}
    {#if post.markdown}
      <!-- EXPANDED, THE TEXT SCROLLS ITSELF, up to half the screen: `data-reel-caption-open` keeps
           the viewer's swipe off it, and `touch-pan-y` lets the engine scroll it.
           ITS LINKS AND MENTIONS ARE TAPPABLE, folded or not (owner, 2026-11-06: a post with a
           link is in CanaReels): the text is pointer-transparent, its `a` and `button` are not.
           They are the post card's own (`PostMarkdown` -> `PostMentionLink` -> `AppLink`, and
           the app's link handler with its Safe Browsing gate). A tap on one is never a double
           tap (`tapBelongsToInnerControl`) nor a swipe (no movement); a drag that starts on one
           still pages, as everywhere on the reel. A long URL wraps anywhere, never past the
           frame.
           THE TEXT IS ALWAYS ON THE VIEWER'S DARK SCRIM, whatever the app's theme: `data-theme="dark"`
           puts it in the `dark:` variant's scope (`app.css`), so its links, mentions and hashtags
           - and their hover - take the colours they were given for a dark surface, the post
           card's own. One attribute for every renderer, never a recolour per element. -->
      <div
        data-theme="dark"
        class="mt-1 min-h-0 {expanded
          ? 'pointer-events-auto max-h-[50dvh] touch-pan-y overflow-y-auto overscroll-contain'
          : 'shrink-0'}"
        data-reel-caption-open={expanded ? '' : undefined}
      >
        <PostMarkdown
          markdown={post.markdown}
          bind:element={textEl}
          class="text-sm leading-snug opacity-90 [&_a]:pointer-events-auto [&_a]:wrap-anywhere [&_button]:pointer-events-auto {expanded
            ? ''
            : turnedOverVideo
              ? 'line-clamp-1'
              : 'line-clamp-2'}"
        />
      </div>
      {#if overflows || expanded}
        <Button
          variant="bare"
          class="tap-target pointer-events-auto mt-1 shrink-0 self-start text-xs font-bold outline-none hover:underline focus-visible:underline"
          aria-expanded={expanded}
          onclick={() => setExpanded(!expanded)}
          data-reel-caption-toggle
        >
          {expanded ? m.post_voir_moins() : m.post_voir_plus()}
        </Button>
      {/if}
    {/if}
    <ReelFileChips
      {files}
      deferred={!active}
      postInfo={{ senderName: authorName, sentAt: post.publishedAt }}
    />
  </div>
{/snippet}

{#snippet railBlock()}
  {#if showRail}
    <!-- THE RAIL, BOTTOM-RIGHT, ON THE CAPTION'S BASELINE (Instagram's, measured on the Mi 9T:
         the column's centre ~30 dp from the edge, anchored to the bottom). Over the caption
         (`z-30`), which leaves it the room (`pr-16`). Out of the double tap (`data-no-double-tap`)
         and of the viewer's swipe (`data-reel-rail`, `NOT_A_GESTURE`). -->
    <div
      inert={overlayHidden}
      class="pointer-events-none absolute z-30 {overlayHideClass} {landscapeSplit
        ? 'inset-y-0 right-0 flex items-center pr-[calc(var(--safe-area-inset-right,0px)+0.5rem)]'
        : 'right-1 bottom-0'}"
      style={landscapeSplit ? undefined : bottomPad}
      data-reel-rail-zone={landscapeSplit ? 'side' : 'bottom'}
    >
      <ReelActionRail
        {readerReaction}
        reactionCount={reactionTotal(post.reactions, post.otherReactionCounts)}
        commentCount={commentCountOf(post)}
        onHeart={rail?.onHeart}
        onReact={rail?.onReact}
        onComments={post.canSeeComments === false ? undefined : rail?.onComments}
        onSend={rail?.onSend}
        more={moreMenu}
        bind:drawerOpen={railDrawerOpen}
      />
    </div>
  {/if}
{/snippet}

<!-- A DOUBLE TAP ON THE REEL LIKES IT (`doubleTapLike`), the letterbox bands included, and a SINGLE TAP
     HIDES OR SHOWS THE OVERLAY (`reelOverlayTap`, owner, 2026-11-18; it no longer pauses - a hold
     does). The single tap waits the double-tap window where likes exist, so a like never flashes the
     overlay. Neither is a control's: the player's bar, the caption's toggle and backdrop, the author
     link and the rail act at once as before. Only the reel on screen listens. -->
<div
  class="relative h-full w-full overflow-hidden bg-black"
  data-reel-slide={post.id}
  {@attach fromAction(doubleTapLike, () => ({
    onDoubleTap: likeOnDoubleTap,
    enabled: active && !!onLike,
  }))}
  {@attach fromAction(reelOverlayTap, () => ({
    onToggle: () => onToggleOverlay?.(),
    // A paused reel is restarted by the same tap (`videoTapAction`, `reel`): it does not also hide.
    tapConsumed: () => !!slideEl?.querySelector('video')?.paused,
    enabled: active && !!onToggleOverlay,
  }))}
  bind:this={slideEl}
  data-reel-overlay={overlayHidden ? 'hidden' : 'shown'}
  data-reel-info-state={infoShown ? 'open' : 'closed'}
>
  <DoubleTapHeart bind:this={hearts} />
  <!-- THE SAME FRAME AS THE CAMERA, THE REVIEW AND THE EDITOR: what is published is what was framed,
       in the reel's own shape (a legacy reel was captured to a screen box, a gallery import has its
       own). The caption is INSIDE the frame, above the player's bar, so the two never overlap. -->
  <ReelFrame
    {ratio}
    bind:reachesBottom={frameReachesBottom}
    bind:box={frameBox}
    sourceKey={visibleIndex}
  >
    <!-- THE STRIP: one pane per media, side by side, moved as ONE transform - the visible media at
         rest, the finger's offset on top while a drag holds it. A page of one media is a strip of
         one that never moves. The transition is the viewer's snap; reduced motion makes it instant
         (the global rule in app.css), and nothing waits on its end. -->
    <div class="h-full w-full overflow-hidden" data-reel-page={page}>
      {#if page === 'replay'}
        <ReplayPane
          {post}
          {active}
          playerSafeBottom={frameReachesBottom && !landscapeSplit}
          {onReady}
        />
      {:else if panes.length > 0}
        <div
          class="flex h-full w-full"
          style:transform={
            panes.length > 1
              ? `translate3d(calc(${-visibleIndex * 100}% + ${mediaDragX}px), 0, 0)`
              : undefined
          }
          style:transition={
            panes.length > 1 && !mediaDragging
              ? `transform ${GESTURE.SETTLE_MS}ms cubic-bezier(0.2, 0, 0, 1)`
              : 'none'
          }
          data-reel-strip
        >
          {#each panes as pane, i (i)}
            {const role = $derived(
              panes.length > 1
                ? carouselMediaRole(i, {
                    active,
                    preload,
                    settled: settledMedia === visibleIndex,
                    mediaIndex: visibleIndex,
                  })
                : { active, preload, show: true }
            )}
            <!-- Only the media on show feeds the blurred backdrop (`ReelBackdrop`). -->
            <div
              class="h-full w-full shrink-0"
              data-reel-pane={i}
              data-media-id={pane.ref.mediaId}
              data-backdrop-ignore={i === visibleIndex ? undefined : ''}
            >
              <ReelMediaPane
                postId={post.id}
                media={pane.ref}
                kind={pane.kind}
                active={role.active}
                preload={role.preload}
                show={role.show}
                playerSafeBottom={frameReachesBottom && !landscapeSplit}
                durationMs={declaredLengthMs(post, pane.ref, page)}
                onReady={() => onPaneReady(i)}
                {onMediaGone}
              />
            </div>
          {/each}
        </div>
      {:else}
        <div class="flex h-full w-full items-center justify-center"><VideoPoster /></div>
      {/if}
    </div>

    {#if !detachedOverlays}
      {@render overlays()}
    {/if}
  </ReelFrame>

  {#if landscapeSplit}
    {#if textInMargin}
      {@render caption()}
    {/if}
    {@render railBlock()}
  {/if}
  {#if showSound}
    <!-- THE SOUND, A SMALL DISCREET TOGGLE (owner, 2026-12-14), no longer a row of the column:
         the app's one speaker (`VideoSoundButton`, quiet) in the top-right corner, inside the safe area. -->
    <div
      inert={overlayHidden}
      class="pointer-events-auto absolute z-30 {overlayHideClass}"
      style="top: calc(var(--safe-area-inset-top, 0px) + 3.5rem); right: calc(var(--safe-area-inset-right, 0px) + 0.5rem)"
      data-no-double-tap
      data-reel-sound
    >
      <VideoSoundButton
        muted={videoSound.muted}
        onToggle={() => videoSound.toggle()}
        onLevel={(v) => videoSound.setVolume(v)}
        quiet
        data-reel-sound-button
      />
    </div>
  {/if}
  {#if detachedOverlays}
    {@render overlays()}
  {/if}

  {#if infoShown}
    <MediaInfoPanel
      info={mediaInfo}
      measured={measuredSize}
      column="overlay"
      isolate
      zIndex={infoLayer.z}
      onClose={() => infoOverlay.dismissFromUi()}
    />
  {/if}

  {#if page === 'carousel' && panes.length > 1}
    {#if active && onMediaStep}
      <!-- A pointer has no swipe: the previous and next media are buttons on a wide screen, as the
           posts' are in the viewer's column. Buttons, so neither the swipe nor the double tap takes
           them (`NOT_A_GESTURE`, `tapBelongsToInnerControl`). -->
      {#if visibleIndex > 0}
        <Button
          variant="bare"
          class="ui-icon-button focus-visible:ring-accent-icon absolute top-1/2 left-3 z-30 hidden -translate-y-1/2 rounded-full bg-white/15 text-white outline-none hover:bg-white/25 focus-visible:ring-2 md:flex"
          aria-label={m.reels_carousel_prev()}
          title={m.reels_carousel_prev()}
          onclick={() => onMediaStep('media-prev')}
          data-reel-carousel-prev
        >
          <ChevronLeft size={22} strokeWidth={2.5} />
        </Button>
      {/if}
      {#if visibleIndex < panes.length - 1}
        <Button
          variant="bare"
          class="ui-icon-button focus-visible:ring-accent-icon absolute top-1/2 right-16 z-30 hidden -translate-y-1/2 rounded-full bg-white/15 text-white outline-none hover:bg-white/25 focus-visible:ring-2 md:flex"
          aria-label={m.reels_carousel_next()}
          title={m.reels_carousel_next()}
          onclick={() => onMediaStep('media-next')}
          data-reel-carousel-next
        >
          <ChevronRight size={22} strokeWidth={2.5} />
        </Button>
      {/if}
    {/if}
  {/if}

  {#if railDrawerOpen}
    <!-- TAP OUTSIDE RETRACTS THE REACTION DRAWER, AND ONLY THAT (owner, 2026-10-30). Here and not
         in the rail: `fixed` inside the viewer's transformed track is laid out against the track,
         so it covered the first slide's place and a later reel's tap went to the video. A button,
         so the viewer's swipe and the double tap leave it alone; above the caption (`z-20`), under
         the rail (`z-30`) whose drawer must stay tappable. -->
    <Button
      variant="bare"
      class="absolute inset-0 z-25 cursor-default"
      tabindex="-1"
      aria-hidden="true"
      onclick={() => {
        console.debug('[reel-slide] tap outside the reaction drawer closes it');
        railDrawerOpen = false;
      }}
      data-reel-rail-drawer-dismiss
    ></Button>
  {/if}

  {#if expanded}
    <!-- TAP OUTSIDE FOLDS THE TEXT - anywhere on the slide, the letterbox bands included, not only
         inside the frame. A button, so it is not a viewer gesture (`NOT_A_GESTURE`): a tap or a
         stray swipe on it neither pauses the video under it nor turns the reel. Hidden from
         assistive tech and out of the tab order: "Voir moins" is the named way back. Under the
         caption (`z-10` against its `z-20`). -->
    <Button
      variant="bare"
      class="absolute inset-0 z-10 cursor-default"
      tabindex="-1"
      aria-hidden="true"
      onclick={() => setExpanded(false)}
      data-reel-caption-backdrop
    ></Button>
  {/if}
</div>
