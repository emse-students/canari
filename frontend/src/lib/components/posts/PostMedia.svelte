<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { retryMediaOnReconnect } from '$lib/composables/useMediaReconnectRetry.svelte';
  import { untrack } from 'svelte';
  import { FileText, Download, Image as ImageIcon, LoaderCircle, Mic } from '@lucide/svelte';
  import MediaLoadFailure from '$lib/components/shared/MediaLoadFailure.svelte';
  import { Log } from '$lib/utils/Log';
  import { pinchPeek } from '$lib/actions/pinchPeek';
  import LetterboxedImage from '$lib/components/shared/LetterboxedImage.svelte';
  import { MediaService } from '$lib/media';
  import type { MediaRef, MediaType } from '$lib/media';
  import {
    adoptDecryptedMediaBlob,
    releaseDecryptedMediaBlobUrl,
    retainWarmDecryptedMediaBlobUrl,
  } from '$lib/utils/mediaBlobCache';
  import {
    isRetryableMediaFailure,
    logMediaFailure,
    mediaFailureCause,
    type MediaFailureCause,
  } from '$lib/utils/mediaErrors';
  import {
    chooseSegmentedPlayback,
    FEED_STREAM_PACING,
    VIEWER_STREAM_PACING,
    openSegmentedStream,
    type SegmentedStreamHandle,
  } from '$lib/utils/segmentedMediaStream';
  import { mediaUrl } from '$lib/utils/apiUrl';
  import { resolveMediaType, reservesAspectRatio } from '$lib/utils/mediaLayout';
  import { formatFileSize } from '$lib/utils/fileSize';
  import { isPdfAttachment } from '$lib/utils/pdfThumbnail';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { isPhotoRef } from '$lib/utils/portablePicture';
  import PdfThumbnail from '$lib/components/shared/PdfThumbnail.svelte';
  import LazyOverlay from '$lib/components/shared/LazyOverlay.svelte';
  import { loadPdfViewer } from '$lib/components/shared/lazyOverlays';
  import AttachmentCard from '$lib/components/shared/AttachmentCard.svelte';
  import MediaLightbox from '$lib/components/shared/MediaLightbox.svelte';
  import VoiceMessagePlayer from '$lib/components/messages/VoiceMessagePlayer.svelte';
  import VideoPlayer from '$lib/components/shared/VideoPlayer.svelte';
  import VideoPoster from '$lib/components/shared/VideoPoster.svelte';
  import MediaSpinner from '$lib/components/shared/MediaSpinner.svelte';
  import type { MediaViewerInfo } from '$lib/utils/mediaViewerInfo';
  import BlurredBackdrop from '$lib/components/shared/BlurredBackdrop.svelte';
  import { reelPosterUrl } from '$lib/reels/reelPosters.svelte';
  import { placeholderDataUrl } from '$lib/utils/mediaPlaceholder';
  import { m } from '$lib/paraglide/messages';
  import type { MediaLoudness } from '$lib/video/loudnessMeter';

  interface Props {
    /** Encrypted media descriptor containing the download reference and decryption keys. */
    media: {
      type?: MediaType;
      mediaId: string;
      key: string;
      iv: string;
      mimeType: string;
      size: number;
      fileName?: string;
      width?: number;
      height?: number;
      caption?: string;
      /** How the blob is sealed - see `MediaRef.encoding`. Absent: the single block. */
      encoding?: string;
      /** The publisher's ThumbHash of the first frame (`MediaRef.placeholder`). */
      placeholder?: string;
      /** A video's sound as the publisher's device measured it (`MediaRef.loudness`). */
      loudness?: MediaLoudness;
    };
    /**
     * The video's length as its publisher DECLARED it (a reel's `post.durationMs`), in ms. A stream
     * sets it on its source before the first byte, so a file whose header declares none can still be
     * sought in (`segmentedMediaStream`, owner 2026-11-10).
     */
    durationMs?: number | null;
    /** When set, clicking the image calls this instead of opening its own lightbox. */
    onOpen?: () => void;
    /**
     * Two fingers on a PICTURE enlarge it under the fingers and it returns on release (pinch to
     * peek, owner 2026-12-13, `actions/pinchPeek`). Opt-in: the post card's media and the CanaReels
     * pane say yes; a tiny thumbnail or a comment's picture does not. A video peeks only in `galleryMode`
     * (the CanaReels pane, owner 2026-12-15); the feed's clip keeps its own gestures.
     */
    peek?: boolean;
    /** When true, renders the image/video filling its container (used inside gallery lightbox). */
    galleryMode?: boolean;
    /**
     * Show the WHOLE picture, and fill whatever the box has left over with the picture itself.
     *
     * TRUE wherever the box's width is imposed by something other than the picture - a single
     * attachment stacked under the post text, where the card sets the width and the ceiling sets
     * the height, so the two rarely agree with the picture's own shape. FALSE for the multi-image
     * grid, whose square cells are square ON PURPOSE and where filling the cell is the point - except
     * for a VIDEO cell, which sets it: for a clip it means "fill the caller's box, cropped", where
     * without it the clip draws its own 16:9 card inside the square.
     *
     * The fill is the same already-decrypted blob drawn again as a blurred `cover` layer, under a
     * veil of `--cn-surface`. That is deliberately not a dominant-colour extraction: no canvas, no
     * pixel read, no worker, no second decrypt - and the bands still come from the picture's own
     * colours by construction, with the theme holding them.
     */
    letterbox?: boolean;
    /** How a letterboxed VIDEO fills the box: the whole frame (`contain`, the feed's rule) or cropped (`cover`, a square gallery cell). */
    videoFit?: 'contain' | 'cover';
    /**
     * Hold the download until the card comes near the viewport.
     *
     * A feed mounts every attachment of every card it renders, including cards well below the
     * fold, and a four-image gallery is four downloads. On a bad link those queue ahead of the
     * `listPosts` page the reader is actually waiting for. The OWNER of the box decides, because
     * the box is what an `IntersectionObserver` can watch: this component renders a different root
     * per media type and has none of its own. Defaults to `false`, so a lightbox or any other call
     * site that knows the media is on screen is unaffected.
     *
     * A VIDEO THAT BECOMES DEFERRED AGAIN GIVES EVERYTHING BACK: its owner reports the card leaving
     * the viewport band (`nearViewport`'s `onleave`), the stream is closed - its segment in flight
     * aborted - and the `<video>` unmounts, decoder and all; the poster stands in until the card
     * comes back, which opens a new stream. A deferred video takes no warm blob either: holding a
     * decoder for a card nobody can see is the cost the reels audit measured (2026-10-11).
     */
    deferred?: boolean;
    /** The post's publisher and date, for the viewer's title and information panel. */
    postInfo?: Pick<MediaViewerInfo, 'senderName' | 'sentAt'>;
    /** `galleryMode` only: draw the video with the reel viewer's minimal player (`VideoPlayer`). */
    minimalPlayer?: boolean;
    /** With `minimalPlayer`: whether its line pads for the home indicator (the frame reaches the bottom). */
    playerSafeBottom?: boolean;
    /**
     * `galleryMode` only: a picture of the video's first frame, drawn while the file loads and
     * until the player holds that frame (the reel viewer's poster, `reelPosters.svelte.ts`).
     */
    poster?: string | null;
    /** Called with the decrypted URL once the WHOLE file is in this device's media pool. */
    onLoaded?: (url: string) => void;
    /**
     * `galleryMode` only: told once the media will not show by itself - its player was refused,
     * interrupted or failed the autoplay (`refused`, `interrupted`, `errored` - `videoAutoplay.ts`),
     * refused the bytes (`unplayable`), or the download failed (`failed`). The reel viewer stops
     * waiting on it then.
     */
    onPlaybackBlocked?: (
      cause: 'refused' | 'interrupted' | 'errored' | 'unplayable' | 'failed'
    ) => void;
    /**
     * Told WHY the download failed, typed (`mediaFailureCause`), once per failure. A conversation's
     * reel reads `expired` (the `410`) to record the loss on its message (RC-6); nothing else
     * branches on it here.
     */
    onFailure?: (cause: MediaFailureCause) => void;
    /**
     * A FILE drawn as one row of a list - no preview, and NO DOWNLOAD UNTIL ASKED (owner,
     * 2026-11-02: a post with several PDFs was one very long column). The row comes from the
     * metadata the post already holds; the tap, or the download button, fetches the file and then
     * does what was asked. Ignored for anything that is not a generic file.
     */
    compact?: boolean;
    /**
     * `galleryMode` only: whether the download spinner is announced to assistive tech. False for a
     * page drawn ahead of the reader (the reel viewer's preloading neighbour), which is not on screen.
     */
    announceLoading?: boolean;
  }

  let {
    media,
    onOpen,
    peek = false,
    galleryMode = false,
    letterbox = false,
    videoFit = 'contain',
    deferred = false,
    postInfo,
    minimalPlayer = false,
    playerSafeBottom = true,
    poster = null,
    onLoaded,
    onPlaybackBlocked,
    onFailure,
    compact = false,
    announceLoading = true,
    durationMs = null,
  }: Props = $props();

  /**
   * WHAT A FEED VIDEO SHOWS BEFORE ITS FIRST FRAME (owner, 2026-11-10: "pourquoi du noir alors
   * qu'on pourrait afficher la premiere image figee"): the sharp first frame this device decoded
   * (`reelPosters`), else the publisher's ThumbHash of it, drawn with its blurred bands from the first
   * paint and handed to the player, which keeps it until its own frame is in. A video published
   * before posts carried a ThumbHash and never decoded here has neither: Canari's poster.
   */
  const feedPoster = $derived(
    reelPosterUrl(media.mediaId) ?? placeholderDataUrl(media.placeholder)
  );
  /**
   * How the poster sits in its box: EXACTLY as the video will (`videoClass` below), so a grid cell's
   * cropped frame replaces a cropped poster and nothing changes stage (review of #3311).
   */
  const posterFit = $derived<'contain' | 'cover'>(
    letterbox && videoFit === 'cover' ? 'cover' : 'contain'
  );

  // A failed download is decided: the caller stops waiting on this media.
  $effect(() => {
    if (failure && onPlaybackBlocked) untrack(() => onPlaybackBlocked('failed'));
  });

  // ...and told why, for the one caller that keeps a record of it.
  $effect(() => {
    const cause = failure;
    if (cause && onFailure) untrack(() => onFailure(cause));
  });

  // The whole file is in the pool: the caller may draw from it (a reel's first frame).
  $effect(() => {
    if (blobUrl && onLoaded) {
      const url = blobUrl;
      untrack(() => onLoaded(url));
    }
  });

  let blobUrl = $state<string | null>(null);
  /**
   * A segmented video's MSE URL while it streams (`segmentedMediaStream.ts`) - for the ONE inline
   * player, since an MSE URL cannot feed two elements. The lightbox and the download wait for
   * `blobUrl`, which the stream fills from the very segments it played once the last one is in.
   */
  let streamUrl = $state<string | null>(null);
  /** Whether that stream runs through Safari's `ManagedMediaSource`. */
  let streamManaged = $state(false);
  /** Hands a finished stream's whole file to the pool - set by the download effect while it runs. */
  let adoptStreamed: ((blob: Blob) => void) | null = null;
  /**
   * The stream itself while there is one. Outside the viewer it is PACED (`FEED_STREAM_PACING`):
   * the head, then what the inline element is about to play - a card scrolled past without being
   * watched never downloads the whole reel.
   */
  let stream = $state.raw<SegmentedStreamHandle | null>(null);
  /** Hands the inline `<video>` to the paced stream - a new function per stream, so it re-attaches. */
  const attachStream = $derived(
    stream ? (video: HTMLVideoElement) => stream?.attach(video) : undefined
  );
  /** What the inline player shows: the stream while there is one, the blob otherwise. */
  const playUrl = $derived(streamUrl ?? blobUrl);
  let loading = $state(true);
  /** Why the media could not be shown, typed at the throw - see `mediaFailureCause`. */
  let failure = $state<MediaFailureCause | null>(null);
  /** Bumped by "Reessayer": the download effect reads it, so a bump runs it again in place. */
  let attempt = $state(0);

  const mediaType = $derived<MediaType>(resolveMediaType(media));

  // The caller only reserves a box for picture-shaped media, so a file/audio
  // placeholder must take part in the flow instead of filling a parent that has
  // no height of its own.
  const fillsReservedBox = $derived(reservesAspectRatio(mediaType));

  const isPdf = $derived(mediaType === 'file' && isPdfAttachment(media.mimeType, media.fileName));

  /**
   * A compact row: drawn from metadata, the file fetched only once the reader asks for it. Only a
   * PDF has a larger shape (its first page), so any other file is a row whatever the caller asked.
   */
  const compactFile = $derived(mediaType === 'file' && (compact || !isPdf));

  /** The card's chip: "PDF", else the file's extension, else "Fichier". */
  const fileChip = $derived(
    isPdf
      ? m.attachment_chip_pdf()
      : (media.fileName?.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toUpperCase() ??
          m.post_media_file_label())
  );

  /** The media as the download reads it - built from the prop, never tracked through it. */
  function buildMediaRef(): MediaRef {
    return {
      type: mediaType,
      mediaId: media.mediaId,
      key: media.key,
      iv: media.iv,
      mimeType: media.mimeType,
      size: media.size,
      fileName: media.fileName,
      width: media.width,
      height: media.height,
      ...(media.encoding ? { encoding: media.encoding } : {}),
      ...(durationMs && durationMs > 0 ? { durationMs } : {}),
    };
  }

  /**
   * WHAT THE DOWNLOAD DEPENDS ON, AS A VALUE. The feed replaces its list with the server's answer -
   * the stored copy, then the page - and every post in it is a NEW object carrying the SAME media.
   * Tracked through the object, that re-ran the effect: the stream closed and reopened on the same
   * `<video>`, whose `play()` the reload interrupted (two `[media-seg] stream` lines 133 ms apart and
   * one `play() refused` per cold start, Mi 9T v1.2.9-alpha.3). A string changes only when the media
   * does.
   */
  const mediaIdentity = $derived(JSON.stringify(buildMediaRef()));

  $effect(() => {
    void attempt;
    void mediaIdentity;
    const mediaRef = untrack(buildMediaRef);

    // A deferred VIDEO holds nothing, not even a warm blob: a mounted `<video>` with a source is a
    // decoder, and a card outside the band is one nobody sees. The poster draws the same either
    // way - an inline video shows it until its first frame decodes. A viewer the card's tap opened
    // and that is still waiting for the file goes with it: the stream it waited on is closed.
    if (deferred && mediaType === 'video') {
      loading = true;
      failure = null;
      lightboxOpen = false;
      return;
    }

    // Already decrypted in memory - a page rebuilt by a tab swipe: drawn in this very frame instead
    // of a placeholder the reader watches turn into what was just there. Deferred or not for a
    // PICTURE; a deferred video returned above.
    const warm = retainWarmDecryptedMediaBlobUrl(mediaRef);
    if (warm) {
      blobUrl = warm;
      loading = false;
      failure = null;
      return () => {
        releaseDecryptedMediaBlobUrl(mediaRef);
        blobUrl = null;
      };
    }

    // A compact row holds nothing until it is asked for: a post of ten PDFs is ten rows, not ten
    // downloads the reader may never want (`activate`).
    if (compactFile && !asked) {
      loading = false;
      failure = null;
      return;
    }

    // Still far from the viewport: the placeholder is already the right thing on screen, so the
    // download waits rather than competing with the page the reader IS looking at. A compact row
    // the reader TAPPED is not deferred: they asked for it, whatever the observer thinks.
    if (deferred && !(compactFile && asked)) return;

    let destroyed = false;
    let acquired = false;
    loading = true;
    failure = null;

    // A SEGMENTED VIDEO THAT CAN STREAM PLAYS AS IT ARRIVES. The choice is made from facts the ref
    // already holds (`chooseSegmentedPlayback`) and never by trying: everything else - every legacy
    // blob included - takes the whole-blob path below, which reads both formats.
    const playback = mediaType === 'video' ? chooseSegmentedPlayback(mediaRef) : null;
    if (playback?.kind === 'stream') {
      // The viewer (`galleryMode`) is paced too, further ahead: it starts on its head and never
      // waits for the whole file (a 33 MB video took 26 s to start, production 1.6.8).
      const opened = openSegmentedStream(
        mediaRef,
        mediaUrl(),
        playback,
        galleryMode ? VIEWER_STREAM_PACING : FEED_STREAM_PACING
      );
      stream = opened;
      streamUrl = opened.url;
      streamManaged = playback.managed;
      loading = false;
      /** The whole file, from whichever stream finished it first: the card's or the viewer's fork. */
      const adopt = (blob: Blob) => {
        if (destroyed || acquired) return;
        blobUrl = adoptDecryptedMediaBlob(mediaRef, blob);
        acquired = true;
      };
      adoptStreamed = adopt;
      opened.done.then(adopt).catch((err) => {
        if (destroyed) return;
        streamUrl = null;
        // The same vocabulary as the whole-blob path: a segment refused for what it holds is
        // `corrupt`, a range that never arrived is `unreachable` - typed at the throw.
        failure = mediaFailureCause(err);
        logMediaFailure('PostMedia', failure, media.mediaId, err);
      });
      return () => {
        destroyed = true;
        adoptStreamed = null;
        opened.close();
        if (acquired) releaseDecryptedMediaBlobUrl(mediaRef);
        acquired = false;
        stream = null;
        streamUrl = null;
        blobUrl = null;
      };
    }
    // A segmented blob that cannot stream here says why; a single block is the ordinary case.
    if (playback && playback.reason !== 'single-block') {
      console.debug(`[PostMedia] ${mediaRef.mediaId}: segmented, read whole (${playback.reason})`);
    }

    const mediaService = new MediaService();
    // Leaves the gate's queue if the card is torn down before its turn comes.
    const abort = new AbortController();

    mediaService
      .downloadAndDecrypt(mediaRef, abort.signal)
      .then((url) => {
        if (destroyed) {
          releaseDecryptedMediaBlobUrl(mediaRef);
        } else {
          blobUrl = url;
          acquired = true;
        }
      })
      .catch((err) => {
        if (destroyed) return;
        failure = mediaFailureCause(err);
        logMediaFailure('PostMedia', failure, media.mediaId, err);
      })
      .finally(() => {
        if (!destroyed) loading = false;
      });

    return () => {
      destroyed = true;
      abort.abort();
      if (acquired) releaseDecryptedMediaBlobUrl(mediaRef);
      acquired = false;
      blobUrl = null;
    };
  });

  // The link coming back repairs an `unreachable` media.
  retryMediaOnReconnect(
    () => failure,
    () => (attempt += 1)
  );

  /** "Reessayer": the same effect again, in place - no reload, the rest of the feed untouched. */
  function retry() {
    Log.d('PostMedia.retry', { after: failure, mediaId: media.mediaId });
    attempt += 1;
  }

  /** A compact row's file was asked for (its tap or its download button): the download may start. */
  let asked = $state(false);
  /** What the reader asked of a compact row, to run once its file is in. */
  let pendingAction = $state<'open' | 'download' | null>(null);

  /** A compact row's file is being fetched because the reader asked: the row shows it. */
  const busy = $derived(compactFile && asked && loading);

  /**
   * Opens or saves the file.
   *
   * - Ready (a full card, a warm blob, or a row whose fetch is done): it happens now, inside the tap.
   * - A compact row not yet fetched: the request is remembered and the fetch starts. THE FIRST
   *   REQUEST WINS: while one is pending, further taps are ignored (they used to overwrite it).
   *   When the file is in, the request runs by itself: an OPEN shows the viewer, a SAVE calls the
   *   same `downloadBlob` as the ready path. ONE TAP, ON EVERY PLATFORM (owner, 2026-12-14: a
   *   download is never refused there, so the second action runs right after the first): the old
   *   "ready - tap to save" second tap is gone.
   * - A failure drops the pending request. After "Reessayer" the file arrives and the row is
   *   simply ready: the reader taps again, and the tap acts at once.
   */
  function activate(action: 'open' | 'download') {
    Log.d('PostMedia.activate', {
      action,
      mediaId: media.mediaId,
      ready: blobUrl !== null,
      pending: pendingAction,
    });
    if (blobUrl) {
      if (action === 'open') pdfViewerOpen = true;
      else downloadBlob(blobUrl, media.fileName ?? (isPdf ? 'document.pdf' : 'file'));
      return;
    }
    if (pendingAction) {
      Log.d('PostMedia.activate', { ignored: action, kept: pendingAction });
      return;
    }
    pendingAction = action;
    asked = true;
  }

  $effect(() => {
    if (!pendingAction) return;
    if (failure) {
      Log.d('PostMedia.activate', { dropped: pendingAction, after: failure });
      pendingAction = null;
      return;
    }
    if (!blobUrl) return;
    const action = pendingAction;
    pendingAction = null;
    Log.d('PostMedia.activate', { running: action, mediaId: media.mediaId });
    if (action === 'open') pdfViewerOpen = true;
    else downloadBlob(blobUrl, media.fileName ?? (isPdf ? 'document.pdf' : 'file'));
  });

  let lightboxOpen = $state(false);
  let pdfViewerOpen = $state(false);

  /**
   * THE VIEWER OF A STREAMING VIDEO IS A FORK OF ITS STREAM, NOT A WAIT FOR THE FILE (owner,
   * 2026-11-09: 26 s before the viewer of a 33 MB video played, with the head already appended and
   * the card playing). An MSE URL feeds one element, so the viewer gets its own - over the SAME
   * segment feed, so what the card fetched is not fetched again and what the viewer fetches is the
   * card's too. It plays once ITS head is in, paced like the card but further ahead. Closing the
   * viewer closes the fork only. A whole file that arrives meanwhile (from either stream) does not
   * swap the viewer's source: the video would restart at 0.
   */
  let viewerStream = $state.raw<SegmentedStreamHandle | null>(null);
  const attachViewer = $derived(
    viewerStream ? (video: HTMLVideoElement) => viewerStream?.attach(video) : undefined
  );
  $effect(() => {
    if (!lightboxOpen || !stream || untrack(() => blobUrl)) return;
    const fork = stream.fork();
    viewerStream = fork;
    let gone = false;
    fork.done
      .then((blob) => adoptStreamed?.(blob))
      .catch((err) => {
        if (gone) return;
        const cause = mediaFailureCause(err);
        logMediaFailure('PostMedia.viewer', cause, media.mediaId, err);
        // A viewer whose stream broke would sit on a frozen frame with nothing to retry: it closes,
        // and the next tap forks again (a failed segment is not memoised by the feed).
        lightboxOpen = false;
      });
    return () => {
      gone = true;
      fork.close();
      viewerStream = null;
    };
  });

  function handleClick(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!blobUrl) return;
    if (onOpen) {
      onOpen();
    } else {
      lightboxOpen = true;
    }
  }

  function closeLightbox() {
    lightboxOpen = false;
  }

  /** Saves the decrypted bytes; on Tauri an anchor download would silently do nothing. */
  function downloadBlob(url: string, name: string, photo = false) {
    void downloadDecryptedFile(url, name, { photo });
  }

  /** Opens the in-app PDF reader. Bound to the whole card - header and preview alike. */
  function openPdfViewer(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    activate('open');
  }
</script>

{#if galleryMode}
  <!-- Inside parent gallery lightbox - just render the content -->
  {#if loading}
    <!-- THE DOWNLOAD IS THE WAIT, AND IT IS SAID (Mi 9T, 400 kbps: ~55 s of a bare image icon before
         the player mounted). The first-frame poster, when there is one, stays under the spinner. -->
    <div
      class="relative flex h-full min-h-[12rem] w-full items-center justify-center"
      data-media-loading
    >
      {#if poster}
        <img
          src={poster}
          alt=""
          aria-hidden="true"
          class="pointer-events-none h-full w-full object-contain select-none"
          data-video-first-frame-poster
        />
      {/if}
      <MediaSpinner live={announceLoading} />
    </div>
  {:else if failure}
    <div class="p-4">
      <MediaLoadFailure
        cause={failure}
        expiredLabel={m.post_media_expired_label()}
        otherLabel={m.post_image_load_error()}
        onRetry={retry}
        tone="dark"
      />
    </div>
  {:else if blobUrl || streamUrl}
    {#if mediaType === 'image'}
      <img
        src={blobUrl}
        alt={media.fileName ?? m.post_image_alt()}
        class="h-full w-full object-contain select-none"
        {@attach fromAction(pinchPeek, () => ({ enabled: peek }))}
      />
    {:else if mediaType === 'video'}
      <!-- A streamed `playUrl` reaches the element untouched: `VideoPlayer` never appends to it.
           The wrapper carries the pinch to peek of a CLIP (owner, 2026-12-15, `actions/pinchPeek`):
           a canvas copy follows the fingers while the real video goes on playing. -->
      <div class="h-full w-full" {@attach fromAction(pinchPeek, () => ({ enabled: peek }))}>
        <VideoPlayer
          src={playUrl!}
          disableRemotePlayback={streamManaged}
          streamed={streamUrl !== null}
          declaredDurationMs={durationMs}
          onVideo={attachStream}
          class="h-full w-full"
          positionKey={media.mediaId}
          loudness={media.loudness}
          variant={minimalPlayer ? 'reel' : 'lightbox'}
          safeBottom={playerSafeBottom}
          {poster}
          {onPlaybackBlocked}
        />
      </div>
    {:else}
      <div class="flex flex-col items-center gap-3 text-white/80">
        <FileText size={48} strokeWidth={1.5} />
        <span class="text-sm font-medium">{media.fileName ?? m.post_media_file_label()}</span>
      </div>
    {/if}
  {/if}
{:else}
  <!-- Standalone rendering -->
  {#if mediaType === 'file' && !failure}
    <!-- A file card never waits on its download: it is drawn from metadata alone, and the hero's
         first page has its 4:3 box reserved up front, filled once the file is in. -->
    {@render fileCard()}
  {:else if loading}
    {#if mediaType === 'image'}
      <div
        class="absolute inset-0 flex animate-pulse items-center justify-center bg-black/5 dark:bg-white/5"
      >
        <ImageIcon size={32} class="text-text-muted opacity-20" strokeWidth={1.5} />
      </div>
    {:else if mediaType === 'video'}
      <!-- Canari's poster, the one a player shows before its first frame: a camera icon pulsing in
           the middle read as a stray logo on the Mi 9T (2026-09-29), and a flat black box as a
           broken one (2026-10-01). -->
      <div
        class="relative overflow-hidden {letterbox
          ? 'h-full w-full'
          : 'aspect-video w-full max-w-md rounded-3xl'}"
      >
        {#if feedPoster}
          <!-- The first frame, frozen, with its bands: the same two layers the player keeps until
               its own frame is in, so nothing changes stage when it mounts. -->
          {#if letterbox && videoFit === 'contain'}
            <BlurredBackdrop src={feedPoster} />
          {/if}
          <img
            src={feedPoster}
            alt=""
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 h-full w-full select-none {posterFit ===
            'cover'
              ? 'object-cover'
              : 'object-contain'}"
            data-video-first-frame-poster
          />
        {:else}
          <VideoPoster />
        {/if}
      </div>
    {:else if mediaType === 'audio'}
      <div
        class="flex h-14 w-full animate-pulse items-center justify-center rounded-xl bg-black/5 px-4 sm:w-56 dark:bg-white/10"
      >
        <Mic size={20} class="text-text-muted opacity-20" />
        <div class="ml-3 h-2 flex-1 rounded-full bg-current opacity-10"></div>
      </div>
    {/if}
  {:else if failure}
    <div
      class="{fillsReservedBox
        ? 'absolute inset-0'
        : 'w-full rounded-2xl'} {isRetryableMediaFailure(failure)
        ? 'border-red-500/20 bg-red-500/5 dark:bg-red-500/10'
        : 'border-black/10 bg-black/5 dark:border-white/10 dark:bg-white/5'} flex items-center justify-center border border-dashed p-4"
    >
      <MediaLoadFailure
        cause={failure}
        expiredLabel={m.post_media_expired_label()}
        otherLabel={m.post_image_load_error()}
        onRetry={retry}
      />
    </div>
  {:else if blobUrl || streamUrl}
    <!-- Only a VIDEO is ever streamed (`streamUrl`), so every other branch below runs with
         `blobUrl` set - the assertions on it say that, which the guard cannot. -->
    {#if mediaType === 'image'}
      <!-- ========== IMAGE ========== -->
      <!-- `data-double-tap-defers`: on a post card the viewer opens once the double-tap window has
           passed, since a second tap on the picture likes the post (`doubleTapLike`). -->
      <Button
        variant="bare"
        onclick={handleClick}
        class="group/img focus-visible:ring-accent/50 block h-full w-full cursor-zoom-in outline-none focus-visible:z-10 focus-visible:ring-4"
        aria-label={m.post_zoom_image_label()}
        data-double-tap-defers
        {@attach fromAction(pinchPeek, () => ({ enabled: peek }))}
      >
        <!-- NO HOVER ZOOM WHEN THE WHOLE PICTURE IS THE POINT: scaling a contained picture past
             its box crops it again, which is the defect this branch exists to end. The grid cell
             keeps the zoom, having been cropped by design already.

             THE LETTERBOX TREATMENT MOVED TO `LetterboxedImage` ON 2026-09-20, unchanged, because
             two other places need it - the agenda's poster and a shared post's preview card - and a
             blurred fill written three times is three chances to drift apart. This caller RESERVES
             the shape (`mediaAspectStyle` already sized the box), so the picture takes `h-full`
             rather than a ceiling. -->
        {#if letterbox}
          <LetterboxedImage
            src={blobUrl!}
            alt={media.fileName ?? m.post_image_alt()}
            class="h-full w-full"
            imgClass="h-full"
          />
        {:else}
          <img
            src={blobUrl}
            alt={media.fileName ?? m.post_image_alt()}
            class="h-full w-full object-cover object-center transition-transform duration-700 group-hover/img:scale-105"
            loading="lazy"
            decoding="async"
          />
        {/if}
      </Button>
    {:else if mediaType === 'video'}
      <!-- ========== VIDEO ========== -->
      <!-- UNDER A SINGLE-ATTACHMENT POST THE BOX IS THE CALLER'S (`letterbox`): `PostContent`
           reserves it at the video's own shape under the `--media-max-height` ceiling, and the
           video is CONTAINED in it: the whole frame, the sides filled by a blurred copy of its first frame (`VideoPlayer` `backdrop`)
           (user, 2026-10-22; a gallery cell passes `videoFit="cover"`, its square being the point). It used to draw its own 16:9 box inside that reservation,
           which put a phone's vertical clip in a narrow strip over a grey band (Mi 9T, 2026-09-29).
           It was cropped (`object-cover`) until 2026-10-22, which cut a portrait clip. -->
      <VideoPlayer
        variant="feed"
        src={playUrl!}
        disableRemotePlayback={streamManaged}
        streamed={streamUrl !== null}
        declaredDurationMs={durationMs}
        onVideo={attachStream}
        onOpen={() => (onOpen ? onOpen() : (lightboxOpen = true))}
        openLabel={m.post_fullscreen_label()}
        positionKey={media.mediaId}
        loudness={media.loudness}
        poster={feedPoster}
        {posterFit}
        backdrop={letterbox && videoFit === 'contain'}
        class={
          letterbox
            ? videoFit === 'contain'
              ? 'bg-cn-card h-full w-full'
              : 'h-full w-full bg-black'
            : 'aspect-video w-full max-w-md rounded-3xl bg-black/10 shadow-sm dark:bg-black/40'
        }
        videoClass="relative h-full w-full {letterbox && videoFit === 'cover'
          ? 'object-cover object-center'
          : 'object-contain'}"
      />
    {:else if mediaType === 'audio'}
      <!-- ========== AUDIO ========== -->
      <!-- The voice-note player of the conversations (`VoiceMessagePlayer`, owner inventory 2026-11-26):
           the same strip, speed control and loudness law for any audio, never the engine's native
           controls. It is not chat-bound - a source, a type and a loudness are all it takes. -->
      <div
        class="w-full max-w-md overflow-hidden rounded-3xl bg-black/5 dark:bg-white/5"
        data-post-audio
      >
        <VoiceMessagePlayer
          src={blobUrl!}
          mimeType={media.mimeType}
          loudness={media.loudness ?? null}
          onDownload={() => downloadBlob(blobUrl!, media.fileName ?? 'audio')}
        />
      </div>
    {/if}
    <!-- A file never reaches here: its card is drawn from metadata, first branch above. -->
  {/if}

  <!-- In-app PDF reader -->
  {#if pdfViewerOpen && blobUrl}
    <LazyOverlay name="PDF reader" load={loadPdfViewer} onClose={() => (pdfViewerOpen = false)}>
      {#snippet children(PdfViewer)}
        <PdfViewer
          url={blobUrl!}
          fileName={media.fileName ?? m.post_media_file_label()}
          onClose={() => (pdfViewerOpen = false)}
          onDownload={() => downloadBlob(blobUrl!, media.fileName ?? 'document.pdf')}
        />
      {/snippet}
    </LazyOverlay>
  {/if}

  <!-- Lightbox for image/video -->
  <!-- A STREAMED video's viewer opens AT THE TAP, on the poster, and plays from its own fork of the
       stream (`viewerStream` above) as soon as its head is in: waiting for `blobUrl` here made a tap
       on a paced feed video do nothing until the last segment, then pop the viewer up unasked
       (review of #1744), and waiting for the file kept a 33 MB video from starting for 26 s. -->
  {#if lightboxOpen && (blobUrl || streamUrl) && (mediaType === 'image' || mediaType === 'video')}
    <MediaLightbox
      open={lightboxOpen}
      onClose={closeLightbox}
      ariaLabel={mediaType === 'image' ? m.post_image_enlarged_alt() : m.post_fullscreen_label()}
      title={
        media.fileName ??
        (mediaType === 'image' ? m.post_image_label() : m.post_media_video_label())
      }
      info={{
        ...postInfo,
        fileName: media.fileName,
        sizeBytes: media.size,
        width: media.width,
        height: media.height,
      }}
      onDownload={
        blobUrl
          ? () =>
              downloadBlob(
                blobUrl!,
                media.fileName ?? (mediaType === 'image' ? 'image' : 'video'),
                mediaType === 'image'
              )
          : undefined
      }
    >
      {#if mediaType === 'image'}
        <img
          src={blobUrl}
          alt={media.fileName ?? m.post_image_enlarged_alt()}
          class="h-full w-full object-contain select-none"
        />
      {:else}
        <!-- Canari's player, never the engine's `controls` (`VideoPlayer`). Opened from a video
             that is still STREAMING, the MSE URL feeds the one inline element only, so the viewer
             plays its own fork of the stream; the poster shows only until the fork exists. -->
        {#if viewerStream}
          <VideoPlayer
            src={viewerStream.url}
            positionKey={media.mediaId}
            loudness={media.loudness}
            streamed
            disableRemotePlayback={streamManaged}
            onVideo={attachViewer}
            class="h-full w-full"
          />
        {:else if blobUrl}
          <VideoPlayer
            src={blobUrl}
            positionKey={media.mediaId}
            loudness={media.loudness}
            class="h-full w-full"
          />
        {:else}
          <div class="relative h-full w-full"><VideoPoster /></div>
        {/if}
      {/if}
    </MediaLightbox>
  {/if}
{/if}

<!-- THE FILE CARD, IN THE ONE CARD FAMILY (`AttachmentCard`, owner 2026-11-15): the file glyph, a
     "PDF" (or extension) chip, the name, the size, and the download beside it. A tap on a PDF opens
     the in-app reader. `compact` (every file of a post that is not its lone attachment) is the row
     drawn from metadata alone; the hero is a lone PDF, whose first page runs full width above it. -->
{#snippet fileCard()}
  {#snippet fileTile()}
    <FileText size={24} strokeWidth={2} />
  {/snippet}
  {#snippet pdfPage()}
    <span class="block aspect-[4/3] w-full overflow-hidden bg-white" data-pdf-page-slot>
      {#if blobUrl}
        <PdfThumbnail
          url={blobUrl}
          maxWidth={640}
          imgClass="h-full w-full object-cover object-top bg-white"
        />
      {:else}
        <span class="block h-full w-full animate-pulse bg-black/5" aria-hidden="true"></span>
      {/if}
    </span>
  {/snippet}
  {#snippet download()}
    <Button
      variant="bare"
      onclick={(e) => {
        e.stopPropagation();
        activate('download');
      }}
      class="ui-icon-button focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/10 focus-visible:ring-2 dark:hover:bg-white/10"
      aria-label={m.post_download_label()}
    >
      {#if busy}
        <LoaderCircle
          size={18}
          strokeWidth={2.5}
          class="animate-spin opacity-70"
          data-file-spinner
        />
      {:else}
        <Download
          size={18}
          strokeWidth={2.5}
          class="opacity-70 transition-opacity group-hover/att:opacity-100"
        />
      {/if}
    </Button>
  {/snippet}

  <div class="w-full max-w-full" aria-busy={busy} data-file-card data-busy={busy ? '' : undefined}>
    <AttachmentCard
      kind="file"
      onclick={isPdf ? openPdfViewer : undefined}
      ariaLabel={
        isPdf
          ? m.pdf_open_named_document_label({ name: media.fileName ?? m.post_media_file_label() })
          : undefined
      }
      chip={fileChip}
      title={media.fileName ?? m.post_media_file_label()}
      subtitle={formatFileSize(media.size)}
      tile={fileTile}
      hero={isPdf && !compactFile}
      banner={pdfPage}
      trailing={download}
      showArrow={false}
    />
  </div>
{/snippet}
