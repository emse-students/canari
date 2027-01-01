<script module lang="ts">
  /**
   * The surface a player is (owner, 2026-11-09: one player, a `variant` each): the full-screen
   * viewer, a CanaReel, a feed card's inline video, a conversation's, a conversation's viewer.
   */
  import type { VideoVariant as TapVariant } from '$lib/utils/videoTapAction';
  export type VideoVariant = TapVariant;
</script>

<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { videoTapAction } from '$lib/utils/videoTapAction';
  import { videoGlass } from '$lib/utils/videoGlass';
  import { useViewerChrome } from '$lib/utils/videoViewerChrome.svelte';
  import { CircleAlert, Ellipsis, Maximize, Minimize, Pause } from '@lucide/svelte';
  import { videoGestures } from '$lib/actions/videoGestures';
  import VideoChipButton from '$lib/components/ui/player/VideoChipButton.svelte';
  import VideoPlayGlyph from '$lib/components/ui/player/VideoPlayGlyph.svelte';
  import VideoScrubber from '$lib/components/ui/player/VideoScrubber.svelte';
  import { applyVideoLevel } from '$lib/utils/videoVolume';
  import VideoSoundButton from '$lib/components/ui/player/VideoSoundButton.svelte';
  import VideoFeedbackGlyph, {
    type VideoFeedbackKind,
  } from '$lib/components/ui/player/VideoFeedbackGlyph.svelte';
  import { TRANSPARENT_VIDEO_POSTER } from '$lib/utils/videoPoster';
  import {
    followVideoSound,
    markReaderPaused,
    playWhileVisible,
    type VideoSoundScope,
  } from '$lib/actions/playWhileVisible';
  import { arbitratePlayback } from '$lib/actions/playbackArbiter';
  import { feedAutoplayPermitted } from '$lib/video/autoplayPolicy';
  import { loudnessAudio, type LoudnessHandle } from '$lib/video/loudnessPlayback';
  import type { MediaLoudness } from '$lib/video/loudnessMeter';
  import { captureVideoFrame } from '$lib/utils/videoFrameBackdrop';
  import BlurredBackdrop from './BlurredBackdrop.svelte';
  import { videoSound } from '$lib/stores/videoSound.svelte';
  import {
    CONTROLS_FADE_MS,
    barLength,
    loadedSpans,
    type LoadedSpan,
    formatVideoTime,
    videoKeyAction,
  } from '$lib/utils/videoPlayback';
  import {
    awaitVideoHandBack,
    handBackVideoPosition,
    rememberVideoPosition,
    resumePosition,
    takeVideoPosition,
  } from '$lib/utils/videoResume';
  import {
    decideAutoplayRejection,
    playRejectionName,
    type AutoplayBlockCause,
  } from '$lib/utils/videoAutoplay';
  import VideoPoster from './VideoPoster.svelte';
  import {
    isTimeBuffered,
    streamProgressOf,
    streamSeekFloor,
  } from '$lib/utils/segmentedMediaStream';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import MediaSpinner from './MediaSpinner.svelte';

  /**
   * CANARI'S VIDEO PLAYER - the full-screen viewer's, wherever a video is opened (user, 2026-10-01).
   *
   * WHY NOT `controls`: the native bar is the engine's, not the app's. On the Mi 9T it was Android's
   * grey strip with its own "plein ecran" pill and download button, on iOS a different one, and
   * neither can be themed, sized to a 44 px target or kept off the picture. This draws one bar for
   * every engine: play/pause, a seek bar showing what is buffered, elapsed/duration, the app's ONE
   * sound answer (`followVideoSound`) and full screen where the engine offers it.
   *
   * THE FULL PLAYER IS THE SHARED KIT'S (owner, 2026-11-09, `docs/wiki/frontend/modules/video-player.md`):
   * one floating glass bar (`ui/player/`: play/pause, time, scrubber with its time bubble, the speaker,
   * full screen), the glass play disc, and the gestures of every video surface (`videoGestures`): a
   * TAP toggles the sound and brings the bar up, a PRESS HELD pauses while held and resumes on
   * release. The tap used to toggle the bar (user, 2026-10-02); it now only RAISES it - the bar goes
   * by itself after the fade.
   *
   * THE CONTROLS FADE after {@link CONTROLS_FADE_MS} of playback without a touch, and come back on
   * ANY mouse movement over the player, a tap ANYWHERE on it, a key, or a pause (user, 2026-10-02:
   * *"sur web, afficher les controles lors de tout mouvement de souris"*). Anywhere means the black
   * around a letterboxed clip too, which a tap listener on the `<video>` alone never reached. A paused
   * video keeps them: there is nothing to watch - except a pause the reader is HOLDING, which is for
   * watching the frame. A faded bar is UNMOUNTED, not transparent: a transparent layer with a backdrop
   * filter still pays its blur over every frame.
   *
   * NO NATIVE POSTER, EVER: `poster` stays `TRANSPARENT_VIDEO_POSTER` (the Android WebView would
   * otherwise draw its grey play button), and until `loadeddata` says the first frame is in the
   * element the box shows the caller's picture of that frame (the `poster` prop) or, without one,
   * `VideoPoster` - except the minimal reel player, which shows black: its play button answers an
   * autoplay REFUSAL and nothing else.
   *
   * `#t=0.1` IS WHAT MAKES THE ANDROID WEBVIEW DECODE A FIRST FRAME of an inline video (the feed's,
   * a conversation's) instead of its grey default poster. NEVER ON A STREAM (`streamed`): an MSE URL
   * names a `MediaSource` in the engine's registry, and a URL with a fragment is a different URL -
   * Chromium refuses it with `MEDIA_ERR_SRC_NOT_SUPPORTED` ("Format error") before `sourceopen`,
   * measured on the Mi 9T (2026-10-01). The viewers never append it: they open on a playing clip.
   *
   * INSIDE `MediaLightbox` the bar carries `data-video-controls`, which the viewer's swipe, pinch and
   * pan read as "not mine" exactly as they read a `<button>`: a drag on the seek bar is a seek, never
   * a swipe to the next media.
   *
   * THE CONTROLS ARE AN OVERLAY ON A ZOOMABLE PICTURE (user, 2026-10-02): the viewer zooms and pans
   * only the `<video>`, handing its transform down as `--lightbox-zoom`, which the element applies to
   * itself. The bar, the play button and the poster are siblings of it, so a zoom never scales them or
   * carries them off the screen.
   */
  interface Props {
    /** The decrypted blob URL, or a segmented stream's MSE URL. */
    src: string;
    /** Starts playing when mounted (the viewer). */
    autoplay?: boolean;
    /**
     * Starts over at the end, as a feed video does (Instagram): the default. A looping element never
     * fires `ended` and stays playing, so the bar keeps its fade and the time reads from 0 again.
     */
    loop?: boolean;
    /** Set for a `ManagedMediaSource` stream, which Safari only opens without AirPlay. */
    disableRemotePlayback?: boolean;
    /** Classes of the root - its box. */
    class?: string;
    /** Classes of the `<video>` - how it sits in that box. */
    videoClass?: string;
    /**
     * Whose sound answer the bar's button gives: the app's (a feed viewer, the default) or this
     * video's own (a conversation's) - see `VideoSoundScope`.
     */
    soundScope?: VideoSoundScope;
    /**
     * Whether the bar pads for the home indicator. Off when the player is NOT at the screen's bottom
     * edge (the reel review keeps its own bar beneath), so the inset is paid once, not twice.
     */
    safeBottom?: boolean;
    /**
     * WHICH SURFACE THIS PLAYER IS (owner, 2026-11-09: one player, a `variant` each):
     *
     * - `lightbox` (the default): the full-screen viewer's glass bar, disc and fade;
     * - `feed`: a post's video, playing while on screen, muted by the app's answer: a bare quiet
     *   speaker bottom-right while it plays, no chip, no bar, no disc (Instagram's); the tap opens
     *   the viewer;
     * - `chat`: a conversation's video, played when asked (user, 2026-10-02, Discord's way): the
     *   play triangle until started, then its bare quiet speaker (the feed's, owner 2026-11-15)
     *   and progress line; never looped, its sound its own. THE TAP OPENS THE VIEWER (owner,
     *   2026-11-15), as the feed's does; the hold pauses; no expand chip, no pause chip;
     * - `conversation`: a conversation's MEDIA VIEWER (owner, 2026-11-10: "moche et casse", make it
     *   minimal like the CanaReels): the line on the bottom edge (dragged to seek), its speaker in
     *   the bottom-right corner, the glass play glyph while paused - no bar, no time, no fade. The
     *   tap PAUSES and PLAYS (`videoTapAction`); never looped; its sound the caller's scope;
     * - `reel`: THE REEL VIEWER'S PLAYER (user, 2026-10-23: *"les Reels d'instagram sont beaucoup plus
     *   epures, la barre de lecture est discrete et collee en bas, sans timecode"*): no control row,
     *   no timecode, no big play button except on an autoplay refusal. One thin progress line on the
     *   very bottom edge, ABOVE the caption's vignette (`z-40` over its `z-20`) so the scrim never dims
     *   it, thickening with a handle only while touched. Its speaker is the reel rail's
     *   (`ReelActionRail`, the kit's `VideoSoundButton`), on the same `videoSound` answer.
     *
     * The tap is `videoTapAction`'s table (a feed tap opens full screen, a full-screen tap is the
     * sound, a conversation viewer's the pause); a hold pauses everywhere (`videoGestures`).
     */
    variant?: VideoVariant;
    /**
     * WHAT NAMES THIS VIDEO across the two players of an opening (`videoResume`): a post's media id,
     * so the feed card and the CanaReels viewer - two downloads, two URLs - hand the time over. The
     * URL when absent (a conversation's inline video and its viewer share one blob URL).
     */
    positionKey?: string;
    /** `src` is a segmented stream's MSE URL, which must reach the element exactly as minted. */
    streamed?: boolean;
    /**
     * The stream's owner re-fetches whatever a seek lands on (a live replay's `ReplayPlayer`), so the
     * buffered part is a WINDOW around the playhead, never what the clip still holds: the seek is not
     * clamped to `buffered.start(0)`. Without it a backward drag lands on the window's own start - the
     * playhead stays put. THE DEPENDENCY: the owner must be alive to refetch, which holds because
     * `ReplayPane` unmounts the player in every terminal state (`isTerminalReplayState`); a stream with
     * no owner left to refetch must not set this.
     */
    seekAnywhere?: boolean;
    /**
     * The video's TOTAL length as its publisher declared it, in ms (a CanaReel's `post.durationMs`, a
     * conversation reel's `MediaRef.durationMs`). The seek line is fixed to it from the first frame
     * while the engine does not know a length yet (`barLength`), so it never maps onto what has
     * loaded so far and never rewinds as segments arrive (owner, 2026-11-18).
     */
    declaredDurationMs?: number | null;
    /**
     * Opens the full-screen viewer: an inline video's tap (`feed`, `chat`; the expand chip is gone,
     * owner 2026-11-15) and Enter / `f`. Where it is, the viewer resumes (`videoResume`). Without
     * it, the chat's tap plays or pauses.
     */
    onOpen?: () => void;
    /** The picture's accessible name when its tap opens the viewer ("open in full screen"). */
    openLabel?: string;
    /**
     * A conversation's video: opens the MESSAGE's actions (the bubble's long-press sheet). A hold on
     * the picture is the pause only (owner, 2026-11-09), so a bubble that is nothing but its video
     * keeps its menu through this chip. Without it, no chip.
     */
    onActions?: () => void;
    /** The element's `loadedmetadata` - a `MediaFrame` reads an undeclared clip's size from it. */
    onMetadata?: (event: Event) => void;
    /**
     * Handed the `<video>` once it exists, and again with a new callback; the function it returns
     * runs when either goes. A PACED stream reads its demand from this element (`PostMedia`,
     * `SegmentedStreamHandle.attach`): what it plays decides what is fetched.
     */
    onVideo?: (video: HTMLVideoElement) => (() => void) | void;
    /**
     * Fill the bands a CONTAINED inline clip leaves with a blurred copy of its own first frame, drawn
     * once to a tiny canvas (`captureVideoFrame`) - the same backdrop a picture has. The caller's box
     * should be `bg-cn-surface`, which is what shows until that frame exists.
     */
    backdrop?: boolean;
    /**
     * A picture of the video's first frame, drawn in its place until the element holds that frame
     * (a reel's: `reelPosters.svelte.ts` or the publisher's ThumbHash). Given, it replaces Canari's
     * glyph poster: a loading reel shows its picture, never a play button (owner, 2026-10-31).
     */
    poster?: string | null;
    /**
     * How {@link poster} sits in the box: the caller's `videoClass` fit, so a cropped grid cell
     * (`cover`) shows a cropped poster and never changes stage when its frame arrives.
     */
    posterFit?: 'contain' | 'cover';
    /**
     * Told once when this video will NOT play by itself and the reader has to act: the engine
     * refused the autoplay (`refused`), something paused it while it was asked (`interrupted`), it
     * failed otherwise (`errored`) - the play button is shown for each (`videoAutoplay.ts`) - or the
     * engine refused the bytes (`unplayable`). The reel viewer stops waiting on it then, so the
     * next reel preloads.
     */
    onPlaybackBlocked?: (cause: AutoplayBlockCause | 'unplayable') => void;
    /**
     * The video's sound as its author's device measured it (`MediaRef.loudness`): the player brings
     * it toward one loudness through Web Audio (`loudnessPlayback.ts`, owner 2026-11-11). Absent (a
     * video sent before, a live replay) it plays exactly as it always did.
     */
    loudness?: MediaLoudness | null;
  }

  let {
    src,
    autoplay = true,
    loop = true,
    disableRemotePlayback = false,
    class: klass = '',
    videoClass = 'h-full w-full object-contain',
    soundScope = 'app',
    safeBottom = true,
    variant = 'lightbox',
    poster = null,
    posterFit = 'contain',
    onPlaybackBlocked,
    streamed = false,
    seekAnywhere = false,
    declaredDurationMs = null,
    onOpen,
    openLabel,
    onActions,
    onMetadata,
    onVideo,
    backdrop = false,
    positionKey,
    loudness = null,
  }: Props = $props();

  /** The key positions travel under (`positionKey`, else the URL). */
  const resumeKey = $derived(positionKey ?? src);

  /**
   * HOW THE ELEMENT TAKES TURNS, chosen once at mount - the variant is not live:
   * - `feed`: plays while it is on screen, muted by the app's answer (`playWhileVisible`);
   * - `chat`: plays when asked, and pauses whatever else plays (`arbitratePlayback`); its sound is
   *   its own (`local`), never the app's (user, 2026-10-02);
   * - a viewer (`lightbox`, `reel`): the only media playing while open, on its scope's sound
   *   (`followVideoSound`).
   */
  function playback(node: HTMLVideoElement, scope: VideoSoundScope) {
    Log.d('VideoPlayer', `mounted as ${variant}`);
    if (variant === 'feed') return playWhileVisible(node);
    if (variant === 'chat') return arbitratePlayback(node);
    return followVideoSound(node, scope);
  }

  /** An inline video (the feed's, a conversation's): no bar, chips in its corners. */
  const inline = $derived(variant === 'feed' || variant === 'chat');
  /** A conversation's viewer: the minimal chrome (a line, a speaker, the glyph while paused). */
  const conversation = $derived(variant === 'conversation');
  /** A conversation's sound is the element's own, whatever the caller says. */
  const scope = $derived<VideoSoundScope>(variant === 'chat' ? 'local' : soundScope);
  /** What the element is given: a decrypted file seeks to its first frame inline (see above). */
  const elementSrc = $derived(inline && !streamed ? `${src}#t=0.1` : src);
  /** The blurred backdrop's picture: one frame of THIS element, taken once per source. */
  let backdropUrl = $state<string | null>(null);
  /** A conversation's video has been started once: its line and speaker show from then on. */
  let started = $state(false);

  /**
   * WHERE THE INLINE VIDEO THIS ONE WAS OPENED FROM HAD GOT TO (`videoResume`), taken once at mount.
   * The seek waits for `loadedmetadata`: before it the element has no duration to seek within, and
   * a clip that played to its end starts over rather than resuming on its last frame.
   */
  let resumeFrom = 0;
  onMount(() => {
    // An inline video is where a position is WRITTEN for the viewer about to open; it takes none.
    if (!inline) resumeFrom = takeVideoPosition(resumeKey);
  });

  /** The inline player waits for the viewer it opened to hand its time back (`videoResume`). */
  let stopAwaiting: (() => void) | null = null;
  onDestroy(() => {
    stopAwaiting?.();
    // A VIEWER HANDS BACK WHERE IT GOT TO as it leaves, so the inline video resumes there - or, if
    // it never reached its resume point (closed before the metadata), the point it was opened at.
    if (!inline) handBackVideoPosition(resumeKey, resumeFrom > 0 ? resumeFrom : currentTime);
  });

  $effect(() => {
    if (!video || !onVideo) return;
    return onVideo(video) ?? undefined;
  });

  // ONE LOUDNESS FOR EVERY VIDEO (owner, 2026-11-11): the wiring lives as long as the ELEMENT (an
  // element takes one source node in its life), and the measurement is applied to it - keyed on its
  // two NUMBERS, so a parent handing a new object with the same values changes nothing.
  let loudnessHandle: LoudnessHandle | null = null;
  $effect(() => {
    if (!video) return;
    const handle = loudnessAudio.attach(video, { streamed: untrack(() => streamed) });
    loudnessHandle = handle;
    return () => {
      handle.destroy();
      if (loudnessHandle === handle) loudnessHandle = null;
    };
  });
  const loudnessLufs = $derived(loudness?.integratedLufs);
  const loudnessPeak = $derived(loudness?.samplePeakDbfs);
  $effect(() => {
    const integratedLufs = loudnessLufs;
    const samplePeakDbfs = loudnessPeak;
    if (!video) return;
    untrack(() => loudnessHandle)?.setLoudness(
      integratedLufs === undefined || samplePeakDbfs === undefined
        ? null
        : { integratedLufs, samplePeakDbfs }
    );
  });

  /**
   * Opens the viewer from a tap, Enter, a screen reader's activation or `f`, noting where this video had got to, and
   * waiting for the viewer to hand back where it left it (owner, 2026-11-10: entering and leaving
   * full screen never restart at 0).
   */
  function openViewer() {
    if (!onOpen) return;
    Log.d('VideoPlayer', `${variant}: the viewer is opened`);
    rememberVideoPosition(resumeKey, video?.currentTime ?? 0);
    stopAwaiting?.();
    stopAwaiting = awaitVideoHandBack(resumeKey, (seconds) => {
      if (!video) return;
      // A STREAMED CARD TAKES THE TIME ONLY IF IT HOLDS IT (review of #3311): the viewer is its own
      // download, and a card sought outside its buffer fetches every segment up to there - a third
      // copy of the clip - or stalls behind a cut. It stays where it was instead. A whole file seeks
      // for free.
      if (streamed && !isTimeBuffered(video.buffered, seconds)) {
        Log.d(
          'VideoPlayer',
          `${variant}: the viewer's ${seconds.toFixed(1)} s is not buffered here - kept at ${video.currentTime.toFixed(1)} s`
        );
        return;
      }
      Log.d(
        'VideoPlayer',
        `${variant}: resumes at ${seconds.toFixed(1)} s, where the viewer left it`
      );
      video.currentTime = seconds;
      currentTime = seconds;
    });
    onOpen();
  }

  /** Seeks to {@link resumeFrom} once, as soon as the element knows its duration. */
  function resumeOnce() {
    if (!video || resumeFrom <= 0) return;
    const at = resumePosition(resumeFrom, video.duration);
    resumeFrom = 0;
    if (at > 0) {
      Log.d('VideoPlayer', `resuming at ${at.toFixed(1)} s`);
      video.currentTime = at;
    }
  }

  /** The reel's spare player: a line, no bar, its play disc only on a decided refusal. */
  const minimal = $derived(variant === 'reel');

  let root: HTMLDivElement | null = $state(null);
  let video: HTMLVideoElement | null = $state(null);
  /**
   * EVERY FULL-SCREEN VIDEO FILLS ITS BOX AND IS NEVER CROPPED (owner, 2026-12-14, "Agrandir partout",
   * replacing the 2026-11-09 cover rule): the element is the whole box (`h-full w-full`) and
   * `object-contain` scales a clip smaller than the box UP to touch it. An element with no size of its
   * own is drawn at the clip's intrinsic size under `max-h/max-w`, which leaves bands on ALL FOUR
   * sides; sized to the box there are at most two, and only when the shapes differ.
   */
  const REEL_VIDEO_CLASS = 'absolute inset-0 h-full w-full object-contain';

  let paused = $state(true);
  let muted = $state(true);
  let currentTime = $state(0);
  let duration = $state(Number.NaN);
  /** What the seek line is fixed to (`barLength`): the video's total, 0 while nobody knows it. */
  let length = $state(0);
  /** Where `length` came from; `unknown` draws no played part (`data-video-length`). */
  let lengthSource = $state<'engine' | 'declared' | 'seekable' | 'unknown'>('unknown');
  /** Every loaded range, as fractions of `length`: the grey part of the line. */
  let loaded = $state<LoadedSpan[]>([]);
  /** The first frame is in the element: the poster gives way to it. */
  let frameReady = $state(false);
  /** The engine refused the bytes (codec, container): said, rather than a black box. */
  let unplayable = $state(false);
  /**
   * THE AUTOPLAY WILL NOT HAPPEN AND THE READER MUST ACT (`videoAutoplay.ts`: refused, interrupted
   * by a pause, failed). Only then does the minimal player draw a play button: it is the answer to
   * a decided outcome, never a loading state - and it is drawn even before the first frame (over the
   * poster or the black box), since a paused `preload="metadata"` element may never fetch one.
   */
  let autoplayRefused = $state(false);
  /** The autoplay of the current load has an answer (playing, or a decided failure). */
  let autoplayDone = false;
  /** A `play()` is pending: a second load event does not ask twice. */
  let autoplayInFlight = false;
  /** THE LOAD THE ELEMENT IS ON, bumped by every `loadstart`: it names each load in the logs. */
  let loadGeneration = 0;
  /**
   * THE ELEMENT WAITS FOR DATA WHILE IT SHOULD PLAY (`waiting`): the network is slow. The minimal
   * player draws a spinner then - a loading state, never the play button, which only a decided
   * outcome earns. Cleared by `playing`, a pause or a new load.
   */
  let buffering = $state(false);
  let controlsVisible = $state(true);
  /** Bumped by every interaction: the fade timer restarts from it. */
  let poke = $state(0);
  let scrubbing = $state(false);
  let fullscreen = $state(false);

  /** Capability, not a fallback: an engine without element full screen draws no button for it. */
  const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true;

  /**
   * A PRESS IS HELD (`videoGestures`): the video is paused for the reader to look at a frame, so
   * neither the bar nor the play disc comes up for that pause. `heldWasPlaying` is what the release
   * restores - a hold on a paused video resumes nothing.
   */
  let holding = $state(false);
  let heldWasPlaying = false;

  /** What the reader's last gesture did, for the glyph (`VideoFeedbackGlyph`). */
  let feedback = $state<{ kind: VideoFeedbackKind; n: number } | null>(null);
  let feedbackCount = 0;
  /**
   * The big glyph was activated from the keyboard: it unmounts as playback starts, so focus would drop
   * to the body. Once the player plays, focus moves to the bar's Pause chip (the glyph's successor).
   */
  let refocusPauseChip = $state(false);
  $effect(() => {
    if (!refocusPauseChip || paused) return;
    refocusPauseChip = false;
    const chip = root?.querySelector<HTMLElement>('[data-video-bar] span:not([inert]) button');
    Log.d('VideoPlayer', `keyboard play: focus moves to ${chip ? 'the Pause chip' : 'the player'}`);
    (chip ?? root)?.focus();
  });
  /** The gesture whose pop has ended (`VideoFeedbackGlyph`'s `animationend`, bound). */
  let feedbackDoneN = $state<number | null>(null);
  /**
   * A play or pause POP is on screen. DERIVED from `feedback` and `feedbackDoneN`, the two values the
   * pop itself is drawn from, so the resting triangle hides in the SAME render that mounts the pop and
   * returns in the one that ends it (owner, 2026-12-23: never two glyphs at the centre, not even for
   * a frame; it was a flag an effect set after the pop had mounted).
   */
  const transportPopping = $derived(
    feedback !== null &&
      (feedback.kind === 'play' || feedback.kind === 'pause') &&
      feedback.n !== feedbackDoneN
  );
  function showFeedback(kind: VideoFeedbackKind) {
    feedback = { kind, n: ++feedbackCount };
  }

  // THE VIEWER'S BARS FOLLOW THESE CONTROLS (`videoViewerChrome`): the header fades with the glass bar
  // on the same clock, comes back with it, and a player that leaves - another slide, the next video
  // of a gallery - gives the bars back. Only the viewer's own player reports.
  const viewerChrome = useViewerChrome();
  const chromeOwner = {};
  $effect(() => {
    if (variant !== 'lightbox') return;
    viewerChrome?.report(chromeOwner, !controlsVisible);
  });
  $effect(() => () => viewerChrome?.leave(chromeOwner));
  // Any variant counts as "a video is on show" for the viewer's rotation (not only the lightbox one).
  $effect(() => {
    viewerChrome?.enter();
    return () => viewerChrome?.exit();
  });
  // The reader reached for the header (a mouse over it, a focus on Back): the controls come up.
  $effect(() => {
    const raised = viewerChrome?.raised ?? 0;
    if (raised > 0 && variant === 'lightbox') untrack(showControls);
  });

  // The fade: only while playing, never mid-scrub, restarted by every `poke`.
  $effect(() => {
    void poke;
    // An unplayable video has no bar to fade: the viewer's header stays up with its message.
    if (paused || scrubbing || unplayable || !controlsVisible) return;
    const timer = setTimeout(() => (controlsVisible = false), CONTROLS_FADE_MS);
    return () => clearTimeout(timer);
  });

  // THE APP'S ONE SOUND ANSWER, BOTH WAYS: `followVideoSound` carries the element's change to the
  // store, and this carries a change made elsewhere (the reel rail's sound button) to the element.
  $effect(() => {
    const muted = videoSound.muted;
    if (scope === 'app' && video && video.muted !== muted) {
      video.muted = muted;
      sync();
    }
  });

  // THE APP'S ONE VOLUME LEVEL (owner, 2026-11-11), on every video that follows the app or a chat's
  // own mute: a newly bound element starts at the stored level, the slider moves them all at once.
  $effect(() => {
    const level = videoSound.level;
    if (scope !== 'silent' && video) applyVideoLevel(video, level);
  });

  /**
   * The volume slider's answer. `app`: the app's one volume (0 is mute, a drag up unmutes, for every
   * video at once); `local` (a chat's video): the shared level, with the mute of this element only.
   */
  function changeLevel(next: number) {
    if (!video || scope === 'silent') return;
    showControls();
    if (scope === 'app') {
      videoSound.setVolume(next);
    } else {
      videoSound.setLevel(next);
    }
    video.muted = scope === 'app' ? videoSound.muted : next <= 0;
    muted = video.muted;
  }

  // THE LINE IS FIXED TO THE DECLARED LENGTH FROM THE FIRST FRAME: read once the element is bound, not
  // at its first media event, which a slow link delays by seconds.
  $effect(() => {
    void declaredDurationMs;
    if (video) untrack(sync);
  });

  function showControls() {
    controlsVisible = true;
    poke += 1;
  }

  function sync() {
    if (!video) return;
    paused = video.paused;
    muted = video.muted;
    currentTime = video.currentTime;
    duration = video.duration;
    const fixed = seekLength(video);
    length = fixed.seconds;
    if (fixed.source !== lengthSource) {
      // A STREAM'S LENGTH IS LEARNED ONCE, so a change of source is the line worth one entry. The
      // unknown case is a state, said when it is entered: the line draws no played part until it ends.
      Log.d(
        'VideoPlayer',
        `${variant}: the seek line's length is ${fixed.source} (${fixed.seconds} s)`
      );
      lengthSource = fixed.source;
    }
    // Against the TOTAL only: mapped onto what is buffered, the loaded part would always read full.
    // No length yet, nothing is drawn.
    loaded = loadedSpans(video.buffered ?? { length: 0, start: () => 0, end: () => 0 }, length);
  }

  /** {@link barLength} of the element - `seekable` absent (a test double) reads as nothing sought. */
  function seekLength(el: HTMLVideoElement) {
    return barLength({
      duration: el.duration,
      declaredSeconds: declaredDurationMs ? declaredDurationMs / 1000 : null,
      seekable: el.seekable ?? { length: 0, start: () => 0, end: () => 0 },
      streamed,
    });
  }

  function togglePlay() {
    if (!video) return;
    showControls();
    if (minimal || inline || conversation) showFeedback(video.paused ? 'play' : 'pause');
    if (video.paused) {
      playNow();
    } else {
      pauseByReader();
    }
  }

  /** Asks the element to play; a refusal is logged with what it was asked with. */
  function playNow() {
    video?.play().catch((err: unknown) => {
      console.warn('[VideoPlayer] play() refused', {
        name: err instanceof Error ? err.name : String(err),
        muted: video?.muted,
      });
    });
  }

  /** A pause the READER made: a feed video then stays paused (`markReaderPaused`). */
  function pauseByReader() {
    if (!video) return;
    if (variant === 'feed') markReaderPaused(video);
    video.pause();
  }

  /**
   * THE PICTURE'S TAP (stack review, 2026-11-09): the sound everywhere, and two cases where a sound
   * toggle alone would leave the reader with a still picture and nothing to press:
   * - a conversation's video NOT YET STARTED: the tap plays it, audible, as its disc does - its sound
   *   is the tap's once it has started;
   * - a feed video ON SCREEN BUT PAUSED (an autoplay the engine refused, the reader's own pause): the
   *   tap gives the sound, then plays it.
   */
  function onPictureTap() {
    if (!video) return;
    const action = videoTapAction({
      variant,
      canOpen: !!onOpen,
      paused: video.paused,
      muted: video.muted,
      autoplayRefused,
    });
    Log.d('VideoPlayer', `${variant}: tap -> ${action}`);
    switch (action) {
      case 'open-viewer':
        openViewer();
        break;
      case 'toggle-play':
        togglePlay();
        break;
      case 'toggle-sound':
        toggleMute();
        break;
      case 'toggle-sound-and-play':
        toggleMute();
        playNow();
        break;
      case 'sound-on':
        turnSoundOn();
        break;
      case 'none':
        break;
    }
  }

  /**
   * A tap's sound is only ever ON (owner, 2026-11-10): the same write as the speaker's unmute, so the
   * app's one answer follows the same way (a viewer's `followVideoSound` reads the element's change).
   * A `silent` video has none to give and only raises the bar.
   */
  function turnSoundOn() {
    if (!video) return;
    if (video.muted && scope !== 'silent') toggleMute();
    else showControls();
  }

  /**
   * The sound, from the speaker, the `m` key or a tap on the picture. In the `app` scope it becomes
   * the app's one answer, remembered (a viewer's `followVideoSound` reads the element's change; an
   * inline video writes it, having no viewer action); `local` mutes this element only; a `silent`
   * video has no sound to give and only raises the bar.
   */
  function toggleMute() {
    if (!video) return;
    showControls();
    if (scope === 'silent') return;
    video.muted = !video.muted;
    // The unmute is the reader's GESTURE: a measured video's AudioContext is resumed inside it.
    if (!video.muted) void loudnessHandle?.prime();
    // Drawn from the element at once, not at its `volumechange`: the speaker is the answer.
    muted = video.muted;
    if (inline && scope === 'app') videoSound.setMuted(video.muted);
    showFeedback(video.muted ? 'sound-off' : 'sound-on');
  }

  /** A press held on the picture: pause for as long as it is held. */
  function onHoldStart() {
    if (!video) return;
    holding = true;
    heldWasPlaying = !video.paused;
    if (heldWasPlaying) pauseByReader();
  }

  /** The hold ended: resume what it paused, and nothing it did not. */
  function onHoldEnd() {
    holding = false;
    if (!video || !heldWasPlaying) return;
    heldWasPlaying = false;
    video.play().catch((err: unknown) => {
      console.warn('[VideoPlayer] play() refused after a hold', {
        name: err instanceof Error ? err.name : String(err),
      });
    });
  }

  /**
   * Seeks within the clip. A STREAM IS CLAMPED TO WHAT IT STILL HOLDS (`streamSeekFloor`): its
   * declared duration makes the whole clip seekable to the engine, but a segment trimmed or evicted
   * behind the playhead is never appended again, and a seek there would stall for ever.
   */
  function seekTo(seconds: number) {
    if (!video) return;
    const end = seekLength(video).seconds;
    if (end <= 0) return;
    const floor =
      streamed && !seekAnywhere ? streamSeekFloor(streamProgressOf(src), video.buffered) : 0;
    if (seconds < floor) {
      Log.d('VideoPlayer', `seek to ${seconds.toFixed(1)} s clamped to ${floor.toFixed(1)} s`);
    }
    if (
      streamed &&
      seekAnywhere &&
      seconds < streamSeekFloor(streamProgressOf(src), video.buffered)
    ) {
      Log.d(
        'VideoPlayer',
        `seek to ${seconds.toFixed(1)} s is before the buffered window - refetched`
      );
    }
    video.currentTime = Math.min(end, Math.max(floor, seconds));
    currentTime = video.currentTime;
  }

  async function toggleFullscreen() {
    if (!root || !canFullscreen) return;
    showControls();
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch (err) {
      console.warn('[VideoPlayer] full screen refused', err);
    }
  }

  /**
   * A SCREEN READER'S ACTIVATION OPENS THE VIEWER (review, 2026-11-15): VoiceOver and TalkBack answer a
   * double tap on a `button` with a click whose `detail` is 0, which `videoGestures` never reads as a tap
   * (the keyboard map answers those). The inline picture, whose tap opens the viewer, is that button; an
   * inner control's own activation (the speaker, a click it stops itself) never reaches here.
   */
  function onActivate(e: MouseEvent) {
    if (e.detail !== 0 || !inline || !onOpen) return;
    if ((e.target as HTMLElement).closest('button, [data-video-controls]')) return;
    e.stopPropagation();
    Log.d('VideoPlayer', `${variant}: assistive activation`);
    openViewer();
  }

  function onKeydown(e: KeyboardEvent) {
    // A focused button answers its own space bar: the sound button must not play the video.
    if (e.key === ' ' && (e.target as HTMLElement).closest('button')) return;
    // A feed card's tap is the viewer, so its keyboard twin is Enter on the focused card.
    if (e.key === 'Enter' && inline && onOpen && e.target === root) {
      e.preventDefault();
      e.stopPropagation();
      openViewer();
      return;
    }
    const action = videoKeyAction(e.key);
    if (!action) return;
    // The viewer around uses the same arrows for previous/next: the player's focus wins.
    e.preventDefault();
    e.stopPropagation();
    Log.d('VideoPlayer.key', { key: e.key, action: action.kind });
    switch (action.kind) {
      case 'toggle-play':
        togglePlay();
        break;
      case 'seek-by':
        showControls();
        seekTo(currentTime + action.seconds);
        break;
      case 'seek-to':
        showControls();
        if (length > 0) seekTo(action.fraction * length);
        break;
      case 'toggle-mute':
        toggleMute();
        break;
      case 'toggle-fullscreen':
        // An inline video's full screen is the viewer.
        if (inline) openViewer();
        else void toggleFullscreen();
        break;
    }
  }

  /**
   * Focus reaching the player FROM THE KEYBOARD brings the controls up. Only from the keyboard: a
   * tap focuses the player too, and its `focusin` ran BEFORE its `click` - the controls came up on
   * the focus and the click that followed read them as up and hid them again, so on the Mi 9T the
   * first tap on a playing video did nothing visible (2026-10-01).
   */
  function onFocusIn(e: FocusEvent) {
    if ((e.target as HTMLElement).matches(':focus-visible')) showControls();
  }

  /**
   * A MOUSE MOVING OVER THE PLAYER BRINGS THE CONTROLS UP, wherever it is on it. Mouse only: a
   * finger's `pointermove` is a drag - a swipe in the viewer around, a seek on the bar - and must not
   * show anything by itself.
   */
  function onPointerMove(e: PointerEvent) {
    // Only a player with a bar has controls to raise; elsewhere this would restart the fade timer on
    // every mouse movement for nothing.
    if (e.pointerType === 'mouse' && !minimal && !inline && !conversation) showControls();
  }

  /** A drag on the scrubber keeps the controls up; its end restarts the fade. */
  function onScrubbingChange(next: boolean) {
    scrubbing = next;
    if (next) controlsVisible = true;
    else poke += 1;
  }

  function onFullscreenChange() {
    fullscreen = !!root && document.fullscreenElement === root;
  }

  /**
   * THE AUTOPLAY, ASKED SO ITS REFUSAL IS KNOWN. The `autoplay` attribute fails silently; `play()`
   * answers. Asked once the element can play: a refusal is `NotAllowedError`, typed at the throw;
   * an interruption (`AbortError`, a new `src`) is not a refusal and leaves the button off.
   */
  function tryAutoplay() {
    // The full player draws its button on any pause already; only the minimal one needs the answer.
    if (!minimal || !autoplay || autoplayDone || autoplayInFlight || !video) return;
    if (!video.paused) {
      autoplayDone = true;
      return;
    }
    askAutoplay(video);
  }

  /**
   * Asks `play()` for the current load and acts on the answer (`decideAutoplayRejection`). Asked
   * from `loadedmetadata` on: `play()` before the data is legal and makes the engine fetch it,
   * whereas waiting for `canplay` left a reel the engine had stopped loading at its metadata (an
   * iPhone with `preload="metadata"` whose `autoplay` attribute WebKit declined - its
   * `InvisibleAutoplayNotPermitted` rule, a reel not yet in the viewport) with nobody ever asking.
   */
  function askAutoplay(el: HTMLVideoElement) {
    autoplayInFlight = true;
    // The source the ask is made on: a rejection that finds another one was interrupted by that
    // new load (`videoAutoplay.ts` - the load rejects synchronously, before its `loadstart`).
    const askedSrc = el.src;
    const muted = el.muted;
    Log.d(
      'VideoPlayer',
      `autoplay asked (load ${loadGeneration}, ${muted ? 'muted' : 'with sound'})`
    );
    el.play()
      .then(() => {
        autoplayInFlight = false;
        autoplayDone = true;
      })
      .catch((err: unknown) => {
        autoplayInFlight = false;
        const name = playRejectionName(err);
        const verdict = decideAutoplayRejection(name, { sourceChanged: el.src !== askedSrc });
        if (verdict.kind === 'ask-at-next-load') {
          console.debug(
            `[VideoPlayer] autoplay interrupted by a new source (${name}) - its load asks again`
          );
          return;
        }
        if (verdict.cause === 'refused' && !muted && scope !== 'silent') {
          // A full-screen viewer opens WITH sound where the app may; the engine refused it, so it
          // plays muted rather than sit paused (owner, 2026-11-10) - the rail's speaker turns the sound on.
          console.warn(
            `[VideoPlayer] autoplay with sound refused (${name}) - playing muted, the speaker turns the sound on`,
            err
          );
          if (scope === 'app') videoSound.muteForRefusedStart();
          el.muted = true;
          sync();
          askAutoplay(el);
          return;
        }
        autoplayDone = true;
        if (verdict.cause === 'interrupted') {
          console.info(
            `[VideoPlayer] autoplay interrupted by a pause (${name}, same source) - the play button is shown`
          );
        } else {
          console.warn(
            `[VideoPlayer] autoplay ${verdict.cause} (${name}, ${muted ? 'muted' : 'with sound'}) - the play button is shown`,
            err
          );
        }
        autoplayRefused = true;
        buffering = false;
        tellBlocked(verdict.cause);
      });
  }

  /** `onPlaybackBlocked` was called: the contract is ONE call per player, whatever follows. */
  let blockedTold = false;

  /** Says once that this video will not play by itself; a later verdict is only logged. */
  function tellBlocked(cause: AutoplayBlockCause | 'unplayable') {
    if (blockedTold) {
      Log.d('VideoPlayer', `blocked again (${cause}) - already told`);
      return;
    }
    blockedTold = true;
    onPlaybackBlocked?.(cause);
  }

  /** A new load of the element: its autoplay is asked afresh, earlier answers are void. */
  function onLoadStart() {
    loadGeneration += 1;
    autoplayDone = false;
    autoplayRefused = false;
    buffering = false;
    // A new source has no frame yet: the poster comes back until it decodes one.
    frameReady = false;
    backdropUrl = null;
    Log.d('VideoPlayer', `load ${loadGeneration} started`);
  }

  /** The first frame is decoded: show it, and take the backdrop from it if the box wants one. */
  function onFirstFrame() {
    frameReady = true;
    // A first-frame picture is already the backdrop's source: no second capture, no swap.
    if (backdrop && video && backdropUrl === null && !poster) {
      backdropUrl = captureVideoFrame(video);
      Log.d('VideoPlayer', `backdrop frame taken=${backdropUrl !== null}`);
    }
  }

  /** `waiting`: the element should play but has no data - a slow network, drawn as a spinner. */
  function onWaiting() {
    if (!video || video.paused || buffering) return;
    buffering = true;
    Log.d(
      'VideoPlayer',
      `waiting for data (readyState ${video.readyState}, networkState ${video.networkState})`
    );
  }

  /** `stalled`: the download made no progress for a while - logged; the spinner is `waiting`'s. */
  function onStalled() {
    if (!video) return;
    Log.d(
      'VideoPlayer',
      `download stalled (readyState ${video.readyState}, ${video.paused ? 'paused' : 'playing'})`
    );
  }

  function onVideoError() {
    const code = video?.error?.code ?? 0;
    console.error('[VideoPlayer] the engine refused the video', {
      code,
      msg: video?.error?.message,
    });
    unplayable = true;
    // The error replaces the bar: if the bar had faded, the viewer's header would stay hidden over
    // a message nobody can dismiss, so the controls (and with them the header) come back.
    controlsVisible = true;
    tellBlocked('unplayable');
  }
</script>

<svelte:document onfullscreenchange={onFullscreenChange} />

<!-- The player is ONE keyboard stop, like a native one: focus lands on it, its keys drive it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={root}
  class="relative flex items-center justify-center overflow-hidden outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-white {inline
    ? ''
    : 'bg-black'} {klass}"
  role={inline && onOpen ? 'button' : 'group'}
  aria-label={inline && onOpen && openLabel ? openLabel : m.video_player_label()}
  tabindex="0"
  data-video-player={variant}
  {@attach fromAction(videoGestures, () => ({ onTap: onPictureTap, onHoldStart, onHoldEnd }))}
  onkeydown={onKeydown}
  onclick={onActivate}
  onfocusin={onFocusIn}
  onpointermove={onPointerMove}
>
  {#if backdrop && (backdropUrl ?? poster)}
    <!-- The bands' blur, from the first-frame picture while there is one, so the picture and its
         backdrop come in TOGETHER (owner, 2026-11-10: three visible stages before). -->
    <BlurredBackdrop src={(backdropUrl ?? poster)!} />
  {/if}
  <!-- svelte-ignore a11y_media_has_caption -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- An unmuted autoplay is the product here: the sound is the reader's `videoSound` answer, set on
       the element in script, and a refused start is shown as a play button (`videoAutoplay.ts`). -->
  <!-- svelte-ignore a11y_autoplay -->
  <video
    bind:this={video}
    src={elementSrc}
    autoplay={autoplay && !inline}
    loop={loop && variant !== 'chat' && !conversation}
    playsinline
    preload="metadata"
    poster={TRANSPARENT_VIDEO_POSTER}
    disableremoteplayback={disableRemotePlayback || undefined}
    {@attach fromAction(playback, () => scope)}
    class="{minimal ? REEL_VIDEO_CLASS : videoClass} {backdrop && !frameReady && !unplayable
      ? 'opacity-0'
      : ''}"
    style="transform: var(--lightbox-zoom, none); transform-origin: center;"
    onloadstart={onLoadStart}
    onloadedmetadata={(e) => {
      if (video) {
        // NO LENGTH, NO SEEK (owner, 2026-11-10): a FILE that declares none is said, so the
        // population of such videos is countable (`mp4Duration.ts`). A STREAM is not said here: at
        // its metadata it has only its head, and its length comes later from its tail - the
        // stream itself says when it cannot (`[media-seg] ... none read from its tail - <why>`).
        if (!streamed && (!Number.isFinite(video.duration) || video.duration <= 0)) {
          console.info(
            `[VideoPlayer] ${variant}: the file declares no duration (${video.duration}) - the line maps onto what can be sought`
          );
        }
      }
      resumeOnce();
      sync();
      tryAutoplay();
      onMetadata?.(e);
    }}
    onloadeddata={() => {
      onFirstFrame();
      sync();
      tryAutoplay();
    }}
    oncanplay={tryAutoplay}
    ondurationchange={sync}
    ontimeupdate={sync}
    onprogress={sync}
    onplay={() => {
      autoplayRefused = false;
      started = true;
      sync();
      poke += 1;
    }}
    onplaying={() => (buffering = false)}
    onwaiting={onWaiting}
    onstalled={onStalled}
    onpause={() => {
      buffering = false;
      sync();
      // A pause the reader holds is for looking at the frame: the bar stays where it was.
      if (!holding) controlsVisible = true;
    }}
    onvolumechange={sync}
    onerror={onVideoError}
  ></video>

  {#if unplayable}
    <div
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-white/75"
      role="status"
    >
      <CircleAlert size={24} strokeWidth={2} class="opacity-70" />
      <span class="text-xs font-semibold">{m.video_unplayable()}</span>
    </div>
  {:else}
    {#if !frameReady}
      {#if poster}
        <!-- The first frame's picture, in the place the frame will take (fitted as the video is,
             `posterFit`, in the same box), so the frame replaces it without a jump. -->
        <img
          src={poster}
          alt=""
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 h-full w-full select-none {posterFit ===
          'cover'
            ? 'object-cover'
            : 'object-contain'}"
          data-video-first-frame-poster
        />
      {:else if !minimal}
        <VideoPoster />
      {/if}
      <!-- The minimal (reel) player with no picture yet draws its black box: a play glyph there
           read as "tap to play" on a video that was only loading (owner, 2026-10-31). -->
    {/if}

    {#if
      (variant !== 'feed' || !feedAutoplayPermitted()) &&
      paused &&
      !holding &&
      !transportPopping &&
      (minimal ? autoplayRefused : frameReady)
    }
      <!-- The one big target while nothing plays; the bar below repeats it for the keyboard. The
           minimal player draws it on a decided outcome only, with or without a first frame; the
           feed's only when the reader's "Lecture automatique des vidéos" keeps it from starting
           (`video/autoplayPolicy.ts`) - otherwise it plays by being on screen, as Instagram's does. -->
      <!-- THE CHAT'S TRIANGLE IS A POSTER, NOT A BUTTON (owner, 2026-11-15, "tap = open full screen"): a
           centre tap opens the viewer like the rest of the picture, which plays it; Space still plays
           inline from the keyboard. -->
      <VideoPlayGlyph
        onclick={(viaKeyboard) => {
          if (viaKeyboard) refocusPauseChip = true;
          togglePlay();
        }}
        size={minimal ? 'lg' : 'md'}
        tabindex={minimal || inline ? -1 : 0}
        decorative={variant === 'chat' && !!onOpen}
      />
    {/if}

    {#if minimal && buffering}
      <!-- A SLOW NETWORK, NOT A REFUSAL: the reel was asked to play and waits for its data. -->
      <MediaSpinner />
    {/if}

    <!-- THE GLYPH IS THE FEEDBACK OF A GESTURE, NEVER A STATE: a tap's sound, a reel's pause. -->
    <VideoFeedbackGlyph {feedback} bind:doneN={feedbackDoneN} />

    {#if inline}
      <!-- AN INLINE VIDEO'S CHROME (owner, 2026-11-10: minimal, as Instagram and CanaReels; owner,
           2026-11-15: the chat's is the feed's). NO EXPAND CHIP: the tap opens the viewer and the
           root carries `openLabel` (Enter and `f` open it from the keyboard). The speaker
           bottom-right is a bare quiet glyph in both, drawn only while the feed's video plays
           (nothing on a poster that is not playing) and once a chat's has started, the chat's
           with its progress line. No bar: there is nothing to fade. -->
      {#if variant === 'feed' ? !paused : started}
        <VideoSoundButton
          {muted}
          onToggle={toggleMute}
          onLevel={changeLevel}
          quiet
          class="absolute right-0.5 bottom-0.5 z-20"
        />
      {/if}
      {#if onActions}
        <!-- The message's actions: a hold on the picture is the pause, so the menu is a chip. -->
        <VideoChipButton
          label={m.msg_more_actions_label()}
          onclick={onActions}
          glass={false}
          class="absolute top-0.5 left-0.5 z-20"
          data-video-actions
        >
          <Ellipsis size={18} strokeWidth={2.25} class="drop-shadow-md" />
        </VideoChipButton>
      {/if}
      {#if variant === 'chat' && started}
        <!-- No pause chip (owner, 2026-11-15): a hold pauses, and a paused video draws the
             play triangle that plays it again - the feed's rule, with no second control. -->
        <div class="absolute inset-x-0 bottom-0 z-10" data-video-line-slot>
          <VideoScrubber
            variant="line"
            {currentTime}
            duration={length}
            {loaded}
            onSeek={seekTo}
            {onScrubbingChange}
          />
        </div>
      {/if}
    {:else if conversation}
      <!-- A CONVERSATION'S VIEWER, MINIMAL (owner, 2026-11-10): the line on the bottom edge, always
           drawn and dragged to seek, and the speaker in the corner above it. No bar, no time, no
           fade - so nothing hides the viewer's header either. -->
      <VideoSoundButton
        {muted}
        onToggle={toggleMute}
        onLevel={changeLevel}
        quiet
        disabled={scope === 'silent'}
        class="absolute right-1 z-40 {safeBottom
          ? 'bottom-[calc(var(--safe-area-inset-bottom,0px)+2rem)]'
          : 'bottom-8'}"
      />
      <div
        class="absolute inset-x-0 bottom-0 z-40"
        style={safeBottom ? 'bottom: var(--safe-area-inset-bottom, 0px)' : undefined}
        data-video-line-slot
      >
        <VideoScrubber
          variant="line"
          {currentTime}
          duration={length}
          {loaded}
          onSeek={seekTo}
          {onScrubbingChange}
        />
      </div>
    {:else if minimal}
      <!-- THE LINE: on the bottom edge (above the home indicator when the player reaches it), above
           the caption's vignette (`z-40` over its `z-20`). Always drawn: it is not part of the
           controls' fade. -->
      <div
        class="absolute inset-x-0 bottom-0 z-40"
        style={safeBottom ? 'bottom: var(--safe-area-inset-bottom, 0px)' : undefined}
        data-video-line-slot
      >
        <VideoScrubber
          variant="line"
          {currentTime}
          duration={length}
          {loaded}
          onSeek={seekTo}
          {onScrubbingChange}
        />
      </div>
    {:else if controlsVisible}
      <!-- THE BAR, ONE FLOATING GLASS PILL over a free scrim gradient, UNMOUNTED when faded. Its
           buttons draw no chip of their own: one blur per player. -->
      <div
        data-video-controls
        class="video-controls-in from-cn-scrim/60 absolute inset-x-0 bottom-0 bg-linear-to-t to-transparent px-3 pt-10 {safeBottom
          ? 'pb-[max(0.75rem,var(--safe-area-inset-bottom,0px))]'
          : 'pb-3'}"
        onpointerdown={(e) => e.stopPropagation()}
        onclick={(e) => e.stopPropagation()}
        role="presentation"
      >
        <div
          class="glass-video flex w-full items-center gap-1 rounded-3xl px-1.5"
          data-glass={videoGlass()}
          data-video-bar
        >
          <!-- WHILE PAUSED THE BIG CENTRED GLYPH IS THE ONE PLAY AFFORDANCE (owner, 2026-12-23): this chip
               is only ever Pause. Its slot stays (hidden, out of the tab order and the tree) so the bar
               does not shift when the video starts; Space and K still toggle from the keyboard. -->
          <span
            class={paused ? 'invisible' : ''}
            aria-hidden={paused ? 'true' : undefined}
            inert={paused}
          >
            <VideoChipButton label={m.video_pause_label()} onclick={togglePlay} glass={false}>
              <Pause size={20} strokeWidth={2.25} fill="currentColor" class="drop-shadow" />
            </VideoChipButton>
          </span>

          <span class="text-2xs shrink-0 font-semibold tabular-nums" aria-hidden="true">
            {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
          </span>

          <VideoScrubber
            variant="bar"
            class="mx-2 min-w-0 flex-1"
            {currentTime}
            duration={length}
            {loaded}
            onSeek={seekTo}
            {onScrubbingChange}
          />

          <VideoSoundButton
            {muted}
            onToggle={toggleMute}
            onLevel={changeLevel}
            glass={false}
            disabled={scope === 'silent'}
          />

          {#if canFullscreen}
            <VideoChipButton
              label={fullscreen ? m.video_exit_fullscreen_label() : m.video_fullscreen_label()}
              onclick={() => void toggleFullscreen()}
              glass={false}
            >
              {#if fullscreen}
                <Minimize size={20} strokeWidth={2.25} class="drop-shadow" />
              {:else}
                <Maximize size={20} strokeWidth={2.25} class="drop-shadow" />
              {/if}
            </VideoChipButton>
          {/if}
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  /* The bar comes in with a short fade; it leaves by being unmounted (a hidden blur must not pay). */
  .video-controls-in {
    animation: video-controls-in 150ms ease-out;
  }
  @media (prefers-reduced-motion: reduce) {
    .video-controls-in {
      animation: none;
    }
  }
  @keyframes video-controls-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>
