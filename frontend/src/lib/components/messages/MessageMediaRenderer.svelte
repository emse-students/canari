<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { MEDIA_CORNER_CLASS } from '$lib/utils/chat/messageDisplay';
  import VideoPlayer from '$lib/components/shared/VideoPlayer.svelte';
  import Button from '../ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import {
    FileText,
    Download,
    CircleAlert,
    Image as ImageIcon,
    Video as VideoIcon,
    Play,
    Mic,
    RotateCw,
    Trash2,
  } from '@lucide/svelte';
  import MediaLoadFailure from '$lib/components/shared/MediaLoadFailure.svelte';
  import { isRetryableMediaFailure, type MediaFailureCause } from '$lib/utils/mediaErrors';
  import { mediaFailureLabel } from '$lib/utils/mediaFailureLabel';
  import VoiceMessagePlayer from './VoiceMessagePlayer.svelte';
  import { loadVoiceTranscript } from '$lib/transcription/voiceTranscriptLoader';
  import type { MediaRef } from '$lib/media';
  import MediaFrame from '$lib/components/shared/MediaFrame.svelte';
  import { formatFileSize } from '$lib/utils/fileSize';
  import { isPdfAttachment } from '$lib/utils/pdfThumbnail';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import PdfThumbnail from '$lib/components/shared/PdfThumbnail.svelte';
  import LazyOverlay from '$lib/components/shared/LazyOverlay.svelte';
  import { loadPdfViewer, loadReelViewer } from '$lib/components/shared/lazyOverlays';
  import AppLink from '$lib/components/shared/AppLink.svelte';
  import MessageInlineText from './MessageInlineText.svelte';
  import InlineFormatSpan from './InlineFormatSpan.svelte';
  import { formatInlineSegments } from '$lib/utils/chat/inlineFormat';
  import ConversationMediaViewer from '$lib/components/chat/ConversationMediaViewer.svelte';
  import { useChatMediaSequence } from '$lib/utils/chat/chatMediaSequence';
  import { buildViewerSequence, viewerItemKey } from '$lib/utils/chat/viewerSequence';
  import type { SharedMediaItem } from '$lib/utils/chat/sharedContent';
  import { Log } from '$lib/utils/Log';
  import { measuredMediaSize } from '$lib/utils/mediaSizeCache';
  import {
    stackCount,
    stackSheets,
    stackFolder,
    stackFanPadding,
    stackFanColumns,
    stackCardHeight,
    stackFanTransform,
    stackFanMaxAngle,
    STACK_FAN_SPREAD,
    STACK_CARD_WIDTH,
    stackInFlight,
    stackViewerItems,
    type MediaBatchStack,
  } from '$lib/utils/chat/mediaBatchGrouping';
  import { nearViewport } from '$lib/actions/nearViewport';
  import ChatReelTile from './ChatReelTile.svelte';
  import StackBackCard from './StackBackCard.svelte';
  import UploadAction from './UploadAction.svelte';
  import { uploadCaption } from '$lib/utils/chat/uploadLabel';
  import type { UploadView } from '$lib/utils/chat/uploadProgress.svelte';
  import { NO_FURTHER_REELS } from '$lib/reels/allReels';
  import { isReelMessage, reelMessageAsPost, reelTombstoneOf } from '$lib/reels/chatReel';
  import { dropGoneReelCopy } from '$lib/reels/chatReelCache';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import type { TextLinkSegment } from '$lib/utils/chat/messageDisplay';

  interface Props {
    /** The conversation's nickname scope ("Modifier les pseudos"): names drawn here are read in it. */
    nicknameScope?: string | null;
    /** How far this row is from the screen: the fan's back cards queue by it, like the front photo. */
    distance?: () => number;
    /** Parsed media descriptor from the message envelope, or null for text-only messages. */
    mediaRef: MediaRef | null;
    /** Decrypted object URL for the media blob, or null while loading. */
    blobUrl: string | null;
    /** Why the media could not be shown (`mediaFailureCause`), or null while it can still arrive. */
    failure: MediaFailureCause | null;
    /** Downloads it again in place; the failure box offers it when a retry can help. */
    onRetry?: () => void;
    /** Caption text shown below the media (or the full text for text-only messages). */
    textContent: string;
    /** When true, adjusts colours for the amber bubble used on own messages (see `onBubble`). */
    isOwn?: boolean;
    /**
     * Whether a bubble is drawn behind this media. A media-only message has NONE (`MessageBubble`'s
     * `isMediaOnly`): the card then sits on the page itself, so an own message must not assume the
     * amber one - its navy ink and `black/10` wash vanished on the dark page (Mi 9T, alpha.3).
     */
    onBubble?: boolean;
    /** See `MessageInlineText`'s `everyoneHonoured`. */
    everyoneHonoured?: boolean;
    /**
     * The message carries a media reference that no upload is advancing and that never got a
     * `mediaId` (`isOrphanMediaRef`): nothing will ever arrive, so the row says so and offers the
     * delete instead of an endless spinner.
     */
    orphan?: boolean;
    /**
     * Pre-split text+link segments used to render the caption with clickable links - the text runs
     * between them go through {@link MessageInlineText}, which is what resolves a mention to a
     * name. Printing `segment.value` here is what showed a raw `@[64-hex]` under a photo.
     */
    textSegments?: TextLinkSegment[];
    /**
     * The stack this message leads (`collapseMediaBatches`): the photos and videos of one send,
     * drawn as sheets behind this one with a count, a tap opening the viewer on THEM. Absent = an
     * ordinary media.
     */
    mediaStack?: MediaBatchStack;
    /** A stack's viewer reacts to the WHOLE send (the lead), like the long-press does. */
    onReactSend?: (emoji: string) => void;
    /** The emojis the reader already put on the send (highlighted in the viewer's bar). */
    reactedByMe?: string[];
    /** Called when the user clicks a link inside the caption. */
    onNavigateLink?: (e: MouseEvent) => void;
    /**
     * Called once, the first time this row comes near the viewport.
     *
     * The DOWNLOAD is the caller's, so the gate on it has to be too: `MessageBubble` renders a
     * dozen mutually exclusive branches and has no single element to observe, while this component
     * has exactly one whenever there is media at all.
     */
    onNear?: () => void;
    /**
     * Called when the row has gone FAR from the screen after it was near (two-way observer, the
     * entry and exit edges apart so a row resting on one does not flicker). Setting it keeps the
     * observer connected: `onNear` then fires on every return.
     */
    onLeave?: () => void;
    /** A big video held back for the reader: the frame offers a button instead of a spinner. */
    videoDeferred?: boolean;
    /** The reader asked for the held-back video. */
    onLoadVideo?: () => void;
    /**
     * Opens the message's actions sheet from a video's own chip: a hold on a conversation's video is
     * its pause (owner, 2026-11-09), so a video-only bubble needs another way to its menu.
     */
    onActions?: () => void;
    /**
     * The picture or video fills the top of its bubble edge to edge, and the caption sits under it
     * in the same bubble (Messenger's and WhatsApp's). Set by `MessageBubble` for a photo or a video
     * that carries text: the bubble clips the media's corners, so this only cancels the bubble's own
     * padding around it and the media's own rounding.
     */
    bleed?: boolean;
    /** Who sent the message, for the viewer's information panel. */
    senderId?: string;
    /** When the message was sent: the viewer's title and its information panel. */
    sentAt?: Date;
    /** The message's id: a received reel's viewer keys its slide, and names a saved file, by it. */
    messageId?: string;
    /**
     * When THIS device met the reel's `410`, as its stored row records it (`mediaPurgedAt`): the
     * tile is then a tombstone across reloads without a request (RC-6).
     */
    reelPurgedAt?: number;
    /**
     * The reel viewer met the `410`, at `atMs`: the caller records it on the message's local row,
     * once. The tile draws the tombstone at once either way.
     */
    onReelPurged?: (atMs: number, conversationId: string) => void;
    /** The conversation this bubble is drawn in: copied when the reel viewer OPENS (`reelOpenedFrom`). */
    conversationId?: string;
    /**
     * The upload this bubble stands for, while the sender's outbox still holds the bytes. Draws the
     * real progress, a cancel and a retry where the plain skeleton had an endless spinner.
     */
    upload?: UploadView | null;
    /** The upload was refused for good: says so and offers the delete (`onCancelUpload`). */
    uploadFailed?: boolean;
    /** What a failed upload says: the group's reason, or the server's refusal (the default). */
    uploadFailedLabel?: string;
    /** Withdraws the message and stops its transfer (the sender's delete of an unsent message). */
    onCancelUpload?: () => void;
    /** Tries the upload again now, skipping the backoff. */
    onRetryUpload?: () => void;
  }

  let {
    mediaRef = null,
    distance,
    mediaStack,
    onReactSend,
    reactedByMe,
    blobUrl = null,
    failure = null,
    onRetry,
    textContent = '',
    isOwn = false,
    onBubble = true,
    everyoneHonoured = true,
    orphan = false,
    textSegments = [],
    onNavigateLink: _onNavigateLink,
    onNear,
    onLeave,
    videoDeferred = false,
    onLoadVideo,
    onActions,
    bleed = false,
    senderId,
    sentAt,
    messageId = '',
    reelPurgedAt,
    onReelPurged,
    conversationId,
    upload = null,
    uploadFailed = false,
    uploadFailedLabel = m.upload_failed_label(),
    onCancelUpload,
    onRetryUpload,
    nicknameScope = null,
  }: Props = $props();

  /**
   * A CanaReel SENT IN A CONVERSATION is a tile, not a video. Decided by the sender's declared
   * intent, never by the file name or the bytes - a picked clip stays an ordinary video.
   */
  const isReel = $derived(isReelMessage(mediaRef));
  /** The photo fan (no caption): the stack drawn as turned cards. A caption keeps its own path. */
  const fanned = $derived(!!mediaStack && !bleed);
  /** True while a finger or pen is DOWN on the fan: the touch twin of hover, it spreads the fan. */
  let fanPressed = $state(false);
  /** A reader who asked for less motion gets no spread, hover or press. */
  function prefersReducedMotion(): boolean {
    return (
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }
  function onFanPress(e: PointerEvent) {
    if (e.pointerType === 'mouse') return; // a mouse spreads on hover, in CSS
    if (prefersReducedMotion()) return; // no spread for this reader: nothing to log per press
    fanPressed = true;
  }
  function onFanRelease() {
    fanPressed = false;
  }
  /** The fan's wrapper padding, from the front card's own shape, so the layout box holds the cards. */
  const fanPad = $derived.by(() => {
    if (!fanned || !mediaRef || !mediaStack) return { x: 0, top: 0, bottom: 0 };
    const height = stackCardHeight(mediaRef, measuredMediaSize(mediaRef.mediaId || undefined));
    return stackFanPadding(STACK_CARD_WIDTH, height, mediaStack.members.length);
  });
  let showReelViewer = $state(false);
  /**
   * The conversation the viewer was opened from, copied at the tap: props are live, and a 410 that
   * arrives after the reader moved on must be recorded where the reel was, not where they are.
   */
  let reelOpenedFrom = $state<string | null>(null);
  /** The `410` the viewer met in THIS mount, before the caller's record comes back down. */
  let purgedHere = $state<number | null>(null);
  /**
   * Which tombstone, if any: the recorded `410` first, then the hint read when the row is drawn - a
   * tombstone needs no request to be told it is one (`reelTombstoneOf`).
   */
  const reelTombstone = $derived(
    mediaRef && isReel ? reelTombstoneOf(mediaRef, reelPurgedAt ?? purgedHere, Date.now()) : null
  );
  // A tombstone's local copy goes with it (3.3): the cache would otherwise replay a reel the server
  // forgot. Once per media id per page life (`dropGoneReelCopy`).
  $effect(() => {
    if (reelTombstone && mediaRef?.mediaId) dropGoneReelCopy(mediaRef.mediaId);
  });

  function reelGone() {
    if (reelPurgedAt !== undefined || purgedHere !== null) return;
    const at = Date.now();
    purgedHere = at;
    console.debug(`[chat-reel] ${messageId.slice(0, 8)} answered 410 in the viewer - recorded`);
    if (!reelOpenedFrom) {
      console.warn(
        `[chat-reel] ${messageId.slice(0, 8)} answered 410 from a viewer opened with no conversation - not recorded`
      );
      return;
    }
    onReelPurged?.(at, reelOpenedFrom);
  }
  const reelSenderName = $derived(
    senderId ? getUserDisplayNameSync(senderId, senderId, nicknameScope ?? undefined) : ''
  );
  const reelPost = $derived(
    showReelViewer && mediaRef && isReel
      ? reelMessageAsPost({
          messageId: messageId || mediaRef.mediaId,
          media: mediaRef,
          caption: textContent,
          senderId: senderId ?? '',
          senderName: reelSenderName,
          sentAt: sentAt ?? new Date(),
        })
      : null
  );

  let showLightbox = $state(false);
  let showPdfViewer = $state(false);

  const loadSequence = useChatMediaSequence();
  /**
   * What the viewer can walk through. It opens at once on THIS media (already decrypted, no wait)
   * and the conversation's other images and videos join it when the local read answers - the
   * viewer stays on the same item and only gains neighbours.
   */
  let viewerItems = $state<SharedMediaItem[]>([]);
  /** The key of the media the viewer opened on, kept while the list around it changes. */
  let viewerStartKey = $state('');

  /** This bubble's media as a viewer item; the key is the one the conversation's list carries. */
  function ownViewerItem(): SharedMediaItem | null {
    if (!mediaRef) return null;
    return {
      messageId: messageId || mediaRef.mediaId,
      senderId: senderId ?? '',
      timestamp: sentAt?.getTime() ?? Date.now(),
      media: mediaRef,
      caption: textContent,
    };
  }

  /** Idempotent: a double tap, or a tap on a viewer still mounting, opens ONE viewer. */
  function openViewer() {
    if (showLightbox) return;
    const own = ownViewerItem();
    if (!own || !blobUrl) return;
    viewerStartKey = viewerItemKey(own);
    if (mediaStack) {
      // A STACK OPENS ON ITS OWN SEND, not on the conversation's gallery: the reader swipes between
      // the photos and videos sent together. The lead is this bubble's own item (it carries the
      // caption); a member still uploading has no blob to open and is left out.
      const items = stackViewerItems(mediaStack).map((item) =>
        viewerItemKey(item) === viewerStartKey ? own : item
      );
      const opensOnStack = items.some((item) => viewerItemKey(item) === viewerStartKey);
      Log.d(
        'MessageMediaRenderer',
        `viewer opened on a stack of ${mediaStack.members.length}: ${items.length} item(s)${opensOnStack ? '' : ', lead not viewable, single item kept'}`
      );
      viewerItems = opensOnStack ? items : [own];
      showLightbox = true;
      return;
    }
    viewerItems = [own];
    showLightbox = true;
    if (!loadSequence) return;
    const ownKey = viewerItemKey(own);
    void loadSequence()
      .then((all) => {
        const sequence = buildViewerSequence(all, Date.now());
        if (!sequence.some((item) => viewerItemKey(item) === ownKey)) {
          Log.d(
            'MessageMediaRenderer',
            `viewer sequence (${sequence.length}) lacks the opened media, single item kept`
          );
          return;
        }
        Log.d('MessageMediaRenderer', `viewer sequence loaded: ${sequence.length} items`);
        if (showLightbox) viewerItems = sequence;
      })
      .catch((err) => {
        Log.w(
          'MessageMediaRenderer',
          `viewer sequence could not be read, single item kept: ${err}`
        );
      });
  }

  function openLightbox(e: MouseEvent) {
    e.stopPropagation();
    openViewer();
  }

  function closeLightbox() {
    showLightbox = false;
    viewerItems = [];
  }

  /**
   * THE AMBER BUBBLE IS BEHIND US ONLY WHEN IT IS DRAWN: an own message with a caption or a quote.
   * A media-only one has no bubble, so it takes the theme-adaptive tones like everything else.
   */
  const onAmber = $derived(isOwn && onBubble);

  // Dynamic classes adapt to what is behind the card.
  // onAmber = amber bubble (dark ink); otherwise the page or the incoming bubble (theme tokens).
  const glassBoxClass = $derived(
    onAmber
      ? 'bg-black/10 border-black/10 text-cn-ink'
      : 'bg-black/5 dark:bg-white/10 border-black/5 dark:border-white/10 text-text-main'
  );

  /**
   * A FILE ROW IS A COMPACT ROW, NOT A BORDERED CARD (design audit M6, 2026-11-09): the fill alone
   * separates it from the bubble, as Messenger's attachment does; the border is what made two files
   * take 150 dp.
   */
  const fileRowClass = $derived(
    onAmber ? 'bg-black/10 text-cn-ink' : 'bg-black/5 dark:bg-white/10 text-text-main'
  );

  /** Red is unreadable on one's own amber bubble, so the failure box speaks in its ink there. */
  const failureTone = $derived(onAmber ? 'ink' : 'surface');

  /**
   * What an image or video frame shows behind its layers: the bubble-aware tone until the bytes are
   * drawn, then a near-transparent tone under a picture and black under a clip (its letterbox).
   */
  const frameSurfaceClass = $derived(
    blobUrl && mediaRef?.type === 'video'
      ? 'bg-black shadow-sm'
      : blobUrl
        ? 'bg-black/5 dark:bg-white/5'
        : onAmber
          ? 'bg-black/10'
          : 'bg-black/5 dark:bg-white/10'
  );

  const isPdf = $derived(
    mediaRef?.type === 'file' && isPdfAttachment(mediaRef.mimeType, mediaRef.fileName)
  );

  /** Saves the decrypted bytes; on Tauri an anchor download would silently do nothing. */
  function downloadBlob(url: string, fileName: string, photo = false) {
    void downloadDecryptedFile(url, fileName, { photo });
  }

  /** Opens the in-app PDF reader from the attachment row. */
  function openPdfViewer(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!blobUrl) return;
    showPdfViewer = true;
  }
</script>

{#snippet orphanDelete()}
  {#if onCancelUpload}
    <Button
      variant="bare"
      onclick={(e) => {
        e.stopPropagation();
        onCancelUpload();
      }}
      aria-label={m.upload_delete_label()}
      title={m.upload_delete_label()}
      class="ui-icon-button rounded-xl outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
    >
      <Trash2 size={18} strokeWidth={2.5} />
    </Button>
  {/if}
{/snippet}

<!-- A finger lifted OFF the fan (or a gesture the browser took over) must still close it: the
     document sees every release, whatever element it lands on. -->
<svelte:window onpointerup={onFanRelease} onpointercancel={onFanRelease} />

{#if mediaRef}
  <!-- THE ROW'S ONE ELEMENT THAT ALWAYS EXISTS WHEN THERE IS MEDIA, which is why the viewport
       hook lives here and the download it gates lives in `MessageBubble`: that component renders
       a dozen mutually exclusive branches and has no root of its own to observe. -->
  <div
    class="{bleed ? (mediaStack ? '' : 'overflow-hidden') : fanned ? '' : 'overflow-hidden'} {bleed
      ? '-mx-3 -mt-2'
      : MEDIA_CORNER_CLASS}"
    {@attach fromAction(nearViewport, () => ({ onnear: () => onNear?.(), onleave: onLeave }))}
  >
    <!-- ================= IMAGE / VIDEO ================= -->
    <!-- ONE FRAME FOR THE SKELETON, THE FAILURE AND THE MEDIA (user, 2026-10-02: "le LAYOUT SHIFTING
         c'est tres mauvais"). Each state used to draw its own box - the skeleton `max-w-[14rem]`, the
         failure `max-w-xs`, a video skeleton 16:9 whatever the clip - so the row moved when the bytes
         landed. The frame is sized from what the MESSAGE declares, before a byte is downloaded, and
         every state is a layer inside it. `w-56`, or `w-68` under a caption: an explicit width at
         every breakpoint, because the bubble is `w-fit` and a percentage has nothing to resolve
         against. docs/wiki/frontend/media-frame.md -->
    {#if isReel}
      <ChatReelTile
        {mediaRef}
        tombstone={reelTombstone}
        senderName={reelSenderName}
        sentAt={sentAt ?? new Date()}
        {bleed}
        onOpen={() => {
          reelOpenedFrom = conversationId ?? null;
          showReelViewer = true;
        }}
        {upload}
        {uploadFailed}
        {uploadFailedLabel}
        {orphan}
        {onCancelUpload}
        {onRetryUpload}
      />
    {:else if mediaRef.type === 'image' || mediaRef.type === 'video'}
      {#snippet pictureFrame()}
        <MediaFrame
          width={mediaRef.width}
          height={mediaRef.height}
          measureKey={mediaRef.mediaId || undefined}
          fallbackAspect={mediaRef.type === 'video' ? 16 / 9 : undefined}
          placeholder={mediaRef.type === 'image' || !blobUrl ? mediaRef.placeholder : undefined}
          class="group/media max-w-full {bleed
            ? 'w-68'
            : fanned
              ? `max-h-56! w-48 ${MEDIA_CORNER_CLASS}`
              : `w-56 ${MEDIA_CORNER_CLASS}`} {frameSurfaceClass}"
        >
          {#snippet children(frame)}
            {#if blobUrl && mediaRef.type === 'image'}
              <Button
                variant="bare"
                onclick={openLightbox}
                onpointerdown={(e) => e.stopPropagation()}
                aria-label={m.msg_open_image_fullscreen_label()}
                class="absolute inset-0 block"
              >
                <img
                  src={blobUrl}
                  alt={mediaRef.fileName ?? m.msg_shared_image_alt()}
                  onload={frame.onLoad}
                  class="h-full w-full cursor-zoom-in object-cover object-center transition-transform duration-500 md:group-hover/media:scale-[1.02]"
                />
              </Button>
            {:else if blobUrl}
              <!-- CANARI'S PLAYER, NOT THE ENGINE'S (2026-10-01): played when asked, its sound its
                 own, a tap opening the viewer (`VideoPlayer` `chat`). ITS OWN SHAPE, NEVER
                 CROPPED (user, 2026-10-02): CONTAINED in the frame, so past the height ceiling it
                 letterboxes on the black rather than losing its edges. -->
              <div class="absolute inset-0">
                <VideoPlayer
                  variant="chat"
                  src={blobUrl}
                  loudness={mediaRef?.loudness}
                  onOpen={openViewer}
                  {onActions}
                  onMetadata={frame.onLoad}
                  openLabel={m.msg_open_video_fullscreen_label()}
                  class="h-full w-full"
                  videoClass="h-full w-full object-contain object-center"
                />
              </div>
            {:else if failure}
              <!-- `compact`: the frame of a 4:1 panorama is 56 px tall, and the failure must fit the
                 box the picture would have had rather than re-shape the row. The frame's own
                 `overflow-hidden` rounds this layer's corners. -->
              <div
                class="absolute inset-0 flex items-center justify-center border border-dashed p-2 {glassBoxClass}"
              >
                <MediaLoadFailure
                  cause={failure}
                  expiredLabel={
                    mediaRef.type === 'video'
                      ? m.msg_video_expired_label()
                      : m.msg_media_expired_label()
                  }
                  otherLabel={
                    mediaRef.type === 'video' ? m.msg_video_load_error() : m.msg_image_load_error()
                  }
                  {onRetry}
                  tone={failureTone}
                  compact
                />
              </div>
            {:else if uploadFailed}
              <div
                class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-center"
                role="alert"
              >
                <CircleAlert size={22} class="text-red-500" />
                <p class="text-2xs leading-tight font-semibold">{uploadFailedLabel}</p>
                {#if onCancelUpload}
                  <Button
                    variant="bare"
                    onclick={(e) => {
                      e.stopPropagation();
                      onCancelUpload();
                    }}
                    aria-label={m.upload_delete_label()}
                    title={m.upload_delete_label()}
                    class="ui-icon-button rounded-xl outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
                  >
                    <Trash2 size={18} strokeWidth={2.5} />
                  </Button>
                {/if}
              </div>
            {:else if orphan}
              <div
                class="text-text-main absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-center"
                role="alert"
              >
                <CircleAlert size={22} class="text-red-500" />
                <p class="text-2xs leading-tight font-semibold">{m.media_orphan_label()}</p>
                {@render orphanDelete()}
              </div>
            {:else if upload}
              <!-- THE SENDER'S OWN UPLOAD: the real figure and the two buttons, over the same frame
                 the picture will fill, so nothing moves when it lands. -->
              <div
                class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-center"
                role="status"
              >
                <UploadAction view={upload} onCancel={onCancelUpload} onRetry={onRetryUpload} />
                <p class="text-2xs leading-tight font-semibold opacity-70">
                  {uploadCaption(upload, mediaRef.size)}
                </p>
              </div>
            {:else if videoDeferred && mediaRef.type === 'video'}
              <!-- A BIG VIDEO WAITS FOR A TAP (`shouldAutoLoadMedia`): the size is said, nothing moves
                 when it loads, and the photos around it are not queued behind it. -->
              <Button
                variant="bare"
                onclick={(e) => {
                  e.stopPropagation();
                  onLoadVideo?.();
                }}
                aria-label={m.msg_video_load_label({ size: formatFileSize(mediaRef.size) })}
                class="absolute inset-0 flex flex-col items-center justify-center gap-1 text-white/90"
              >
                <span class="rounded-full bg-black/50 p-3"><Play size={28} /></span>
                <span class="text-2xs font-semibold">{formatFileSize(mediaRef.size)}</span>
              </Button>
            {:else}
              <div class="absolute inset-0 flex animate-pulse items-center justify-center">
                {#if mediaRef.type === 'video'}
                  <VideoIcon size={32} class="opacity-20" />
                {:else}
                  <ImageIcon size={32} class="opacity-20" />
                {/if}
              </div>
            {/if}
          {/snippet}
        </MediaFrame>
      {/snippet}
      {#if mediaStack && fanned}
        <!-- A FAN OF PHOTOS (owner, 2026-12-10): the cards fill [-M, +M] degrees uniformly about
             their bottom centre (M grows with the count, 6 for a pair), the front photo at +M and the others behind it in order. The
             wrapper's padding (stackFanPadding) is the room the turned corners need AT REST, inside
             the layout box: nothing is clipped (no overflow-hidden here or above) and the bubble
             does not move when the fan appears. Hover, or a finger down, multiplies every angle by
             --s (1.7): the wrapper is the hit area and the spread fan stays inside its hover, so it
             never flickers; the back cards take no pointer events. The count is said once, by the
             pill, on the front card. -->
        <div
          data-media-stack={mediaStack.members.length}
          role="group"
          data-media-fan
          data-pressed={fanPressed}
          class="media-fan relative grid w-fit max-w-full"
          style="grid-template-columns: {stackFanColumns(
            fanPad.x
          )}; padding: {fanPad.top}px 0 {fanPad.bottom}px{fanPressed
            ? `; --s: ${STACK_FAN_SPREAD}`
            : ''}"
          onpointerdowncapture={onFanPress}
          onpointerleave={onFanRelease}
          onlostpointercapture={onFanRelease}
        >
          <div class="relative col-start-2">
            {#each stackSheets(mediaStack.members.length) as sheet (sheet.depth)}
              <div
                aria-hidden="true"
                data-media-stack-sheet={sheet.depth}
                data-angle={sheet.angle}
                class="media-fan-card border-cn-border pointer-events-none absolute inset-0 overflow-hidden rounded-3xl border {sheet.depth ===
                1
                  ? 'bg-cn-surface-alt'
                  : 'bg-control-fill'}"
                style="transform: {sheet.transform}"
              >
                {#if mediaStack.members[sheet.depth]}
                  <StackBackCard
                    media={mediaStack.members[sheet.depth].media}
                    enabled={!!blobUrl}
                    {distance}
                  />
                {/if}
              </div>
            {/each}
            <div
              data-media-fan-front
              class="media-fan-card relative"
              style="transform: {stackFanTransform(stackFanMaxAngle(mediaStack.members.length))}"
            >
              {@render pictureFrame()}
              <span
                data-media-stack-count
                role="img"
                aria-label={m.msg_media_stack_count_label({ count: stackCount(mediaStack) })}
                class="pointer-events-none absolute top-2.5 right-2.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-black/60 px-2 text-xs font-bold text-white shadow-lg {stackInFlight(
                  mediaStack
                )
                  ? 'animate-pulse'
                  : ''}"
              >
                {stackCount(mediaStack)}
              </span>
            </div>
          </div>
        </div>
      {:else if mediaStack}
        <div
          data-media-stack={mediaStack.members.length}
          data-media-stack-style="folder"
          class="group/pile relative w-fit max-w-full before:absolute before:inset-x-0 before:bottom-full before:hidden before:h-(--zone) before:content-[''] hover:before:block"
          style="padding-top: {stackFolder(mediaStack.members.length)
            .reserveRem}rem; --zone: {stackFolder(mediaStack.members.length).hoverZoneRem}rem"
        >
          <!-- THE FOLDER (owner, 2026-12-10): under a caption the loose fan would break the
               bubble's edge-to-edge media, so the next photos peek ABOVE the front one as
               straight, narrower tabs inside the bubble's own box. The height they take is
               reserved by the padding above (stackFolder), so the row's height never changes. -->
          {#each stackFolder(mediaStack.members.length).tabs as tab (tab.depth)}
            <div
              aria-hidden="true"
              data-media-stack-tab={tab.depth}
              class="border-cn-border pointer-events-none absolute overflow-hidden rounded-t-2xl border border-b-0 motion-safe:transition-transform motion-safe:duration-450 motion-safe:ease-[cubic-bezier(.2,.8,.2,1)] motion-safe:group-hover/pile:transform-[translateY(calc(-1*var(--lift)))_rotate(var(--tilt))] motion-safe:group-active/pile:transform-[translateY(calc(-1*var(--lift)))_rotate(var(--tilt))] {tab.depth ===
              1
                ? 'bg-cn-surface-alt'
                : 'bg-control-fill'}"
              style="top: {tab.topRem}rem; bottom: 0; left: {tab.insetPercent}%; right: {tab.insetPercent}%; --lift: {tab.liftRem}rem; --tilt: {tab.tiltDeg}deg"
            >
              {#if mediaStack.members[tab.depth]}
                <StackBackCard
                  media={mediaStack.members[tab.depth].media}
                  enabled={!!blobUrl}
                  {distance}
                />
              {/if}
            </div>
          {/each}
          <div class="rounded-t-bubble relative overflow-hidden">
            {@render pictureFrame()}
            <span
              data-media-stack-count
              role="img"
              aria-label={m.msg_media_stack_count_label({ count: stackCount(mediaStack) })}
              class="pointer-events-none absolute top-2.5 right-2.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-black/60 px-2 text-xs font-bold text-white shadow-lg {stackInFlight(
                mediaStack
              )
                ? 'animate-pulse'
                : ''}"
            >
              {stackCount(mediaStack)}
            </span>
          </div>
        </div>
      {:else}
        {@render pictureFrame()}
      {/if}
      <!-- ================= AUDIO ================= -->
    {:else if mediaRef.type === 'audio'}
      {#if blobUrl}
        <!--
          THE BUBBLE HAS 351px ON A PHONE AND THIS ASKED FOR 200 (measured on A1, Mi 9T, 436 x 945
          CSS px, 2026-09-14). A `min-w` with no `w` IS the width: the bubble shrink-wraps, so the
          player landed at its floor and left 151px of the row unused. Inside that 200, the fixed
          furniture takes 174 - a 44px play button and its 14px gap, two 36px controls and theirs,
          and 28px of padding - which left the timestamp line 26px to draw two stamps needing 54.
          They touched, and "0:00" beside "0:01" read as "0:000:01" (user, 2026-09-14).

          `w-[20rem]` ASKS, `max-w-full` OBEYS THE BUBBLE. 320px gives the middle column 146px, so
          the two stamps have 92px between them; where the bubble is narrower than that - 298px at a
          375px window, 252px at 320px - the cap clamps it and nothing overflows.
        -->
        <div class="w-[20rem] max-w-full">
          <VoiceMessagePlayer
            src={blobUrl}
            mimeType={mediaRef.mimeType}
            loudness={mediaRef.loudness}
            onDownload={() => downloadBlob(blobUrl!, mediaRef.fileName ?? 'vocal.webm')}
          />
          <!--
            LOADED ONLY WHEN IT CAN RUN: `loadVoiceTranscript` is null while the switch is off (a module-level
            constant the bundler folds), so the dynamic import is dropped and the block, its worker and the speech runtime are not in the build
            (`scripts/check-transcription-chunks.mjs` asserts it). The block itself picks the web engine or, in the
            native shells, the system's offline recogniser, and draws nothing where neither can run.
          -->
          {#if loadVoiceTranscript && conversationId && messageId}
            {#await loadVoiceTranscript() then { default: VoiceTranscript }}
              <VoiceTranscript {conversationId} {messageId} src={blobUrl} />
            {/await}
          {/if}
        </div>
      {:else if failure}
        <div
          class="h-[5.25rem] w-[20rem] max-w-full rounded-2xl border border-dashed {glassBoxClass} flex items-center justify-center px-3 py-1"
        >
          <MediaLoadFailure
            cause={failure}
            expiredLabel={m.msg_audio_expired_label()}
            otherLabel={m.msg_audio_load_error()}
            {onRetry}
            tone={failureTone}
            compact
          />
        </div>
      {:else if orphan}
        <div
          class="h-[5.25rem] w-[20rem] max-w-full rounded-2xl border border-dashed {glassBoxClass} flex flex-col items-center justify-center gap-1 px-3 py-1 text-center"
          role="alert"
        >
          <p class="text-2xs leading-tight font-semibold">{m.media_orphan_label()}</p>
          {@render orphanDelete()}
        </div>
      {:else}
        <!-- Skeleton Audio. THE PLAYER'S BOX, NOT A SMALLER ONE (2026-10-02): it was `h-14` and
             `w-full` - 56 px tall, and a percentage width inside a `w-fit` bubble - so the row grew
             by 28 px when the recording decrypted. `w-[20rem] max-w-full` is the player's own width
             below, and 5.25rem the player's height measured at 436 px (one 44 px button, the
             timestamp line, `py-3` and the border). -->
        <div
          class="h-[5.25rem] w-[20rem] max-w-full rounded-2xl {onAmber
            ? 'bg-black/10'
            : 'bg-black/5 dark:bg-white/10'} flex animate-pulse items-center justify-center px-4"
        >
          <Mic size={20} class="opacity-20" />
          <div class="ml-3 h-2 flex-1 rounded-full bg-current opacity-10"></div>
        </div>
      {/if}

      <!-- ================= GENERIC FILE ================= -->
    {:else}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="flex w-full max-w-full items-center gap-3 rounded-2xl py-1.5 pr-1.5 pl-2.5 {fileRowClass} group/file transition-colors"
        ontouchstart={(e) => e.stopPropagation()}
        ontouchend={(e) => e.stopPropagation()}
      >
        {#snippet fileRowContent()}
          <!-- File icon, or the PDF's own first page once it is decrypted. -->
          <div
            class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-current/10 text-current opacity-80"
          >
            {#if isPdf && blobUrl}
              <PdfThumbnail
                url={blobUrl}
                maxWidth={36}
                imgClass="w-full h-full object-cover object-top"
              >
                {#snippet fallback()}
                  <FileText size={20} strokeWidth={2} />
                {/snippet}
              </PdfThumbnail>
            {:else}
              <FileText size={20} strokeWidth={2} />
            {/if}
          </div>

          <!-- File metadata. -->
          <div class="min-w-0 flex-1 overflow-hidden text-left">
            <p class="mb-0.5 truncate text-xs leading-tight font-bold">
              {mediaRef!.fileName ?? m.msg_attached_file_label()}
            </p>
            {#if failure && failure !== 'other' && failure !== 'expired'}
              <!-- A file row has no box to fill, so the cause is its second line. -->
              <p class="text-2xs leading-tight font-semibold opacity-70">
                {mediaFailureLabel(failure, {
                  expired: m.msg_expired_label(),
                  other: m.msg_image_load_error(),
                })}
              </p>
            {:else if !failure && uploadFailed}
              <p class="text-2xs leading-tight font-semibold text-red-500" role="alert">
                {uploadFailedLabel}
              </p>
            {:else if !failure && orphan}
              <p class="text-2xs leading-tight font-semibold text-red-500" role="alert">
                {m.media_orphan_label()}
              </p>
            {:else if !failure && upload}
              <p class="text-2xs leading-tight font-semibold opacity-70" role="status">
                {uploadCaption(upload, mediaRef!.size)}
              </p>
            {:else if !failure}
              <!-- No `uppercase`: it would render the "Ko" unit as "KO". -->
              <p class="text-2xs font-semibold opacity-60">
                {formatFileSize(mediaRef!.size)}
              </p>
            {/if}
          </div>
        {/snippet}

        {#if isPdf && blobUrl}
          <!-- The row opens the document; the download button beside it is carved out of the
               clickable area, which is why this button wraps the content rather than the row. -->
          <Button
            variant="bare"
            onclick={openPdfViewer}
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-current"
            aria-label={m.pdf_open_document_label()}
          >
            {@render fileRowContent()}
          </Button>
        {:else}
          {@render fileRowContent()}
        {/if}

        <!-- Actions -->
        {#if blobUrl}
          <Button
            variant="bare"
            onclick={(e) => {
              e.stopPropagation();
              downloadBlob(blobUrl!, mediaRef!.fileName ?? 'fichier');
            }}
            aria-label={m.msg_download_file_label()}
            title={m.common_download_label()}
            class="ui-icon-button rounded-xl transition-all outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
          >
            <Download
              size={18}
              strokeWidth={2.5}
              class="opacity-70 transition-opacity group-hover/file:opacity-100"
            />
          </Button>
        {:else if failure === 'expired'}
          <span
            class="text-2xs shrink-0 rounded-md bg-red-500/10 px-2 py-1 font-bold text-red-600 dark:text-red-400"
          >
            {m.msg_expired_label()}
          </span>
        {:else if failure && onRetry && isRetryableMediaFailure(failure)}
          <Button
            variant="bare"
            onclick={(e) => {
              e.stopPropagation();
              onRetry();
            }}
            aria-label={m.media_retry_button()}
            title={m.media_retry_button()}
            class="ui-icon-button rounded-xl text-red-500 transition-all outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
          >
            <RotateCw size={18} strokeWidth={2.5} />
          </Button>
        {:else if failure}
          <CircleAlert size={18} class="shrink-0 text-red-500 opacity-50" />
        {:else if uploadFailed || orphan}
          <Button
            variant="bare"
            disabled={!onCancelUpload}
            onclick={(e) => {
              e.stopPropagation();
              onCancelUpload?.();
            }}
            aria-label={m.upload_delete_label()}
            title={m.upload_delete_label()}
            class="ui-icon-button rounded-xl text-red-500 outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
          >
            <Trash2 size={18} strokeWidth={2.5} />
          </Button>
        {:else if upload}
          <UploadAction view={upload} onCancel={onCancelUpload} onRetry={onRetryUpload} />
        {:else}
          <div
            class="h-8 w-8 shrink-0 animate-spin rounded-full border-2 border-current/20 border-t-current"
          ></div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Caption text below the media. -->
  {#if textContent}
    <!-- Under a bleeding media the bubble is exactly the media's width (`w-68`, 17rem): a width in
         PERCENT would resolve against a bubble that is itself sized by its content and balloon it
         over the whole row, so the caption wraps at that width less the bubble's side padding. -->
    <p
      class="text-sm leading-relaxed wrap-break-word whitespace-pre-wrap select-text pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] {bleed
        ? 'mt-1.5 w-[calc(17rem-1.5rem)] max-w-full'
        : 'mt-2'}"
    >
      {#each
        formatInlineSegments(
          textSegments
        ) as segment, index (`${segment.type}-${segment.value}-${index}`)
      }
        <InlineFormatSpan style={segment.style}>
          {#if segment.type === 'link'}
            <AppLink href={segment.value} />
          {:else}
            <MessageInlineText text={segment.value} onOwnBubble={onAmber} {everyoneHonoured} />
          {/if}
        </InlineFormatSpan>
      {/each}
    </p>
  {/if}
{/if}

{#if reelPost}
  <!-- THE FEED'S REEL VIEWER, on this one reel: it downloads and streams on its own (nothing was
       fetched by the tile), shows the sender and the age, and carries the save beside the volume.
       No further page: a conversation's reels are not the feed's. -->
  <LazyOverlay name="reel viewer" load={loadReelViewer} onClose={() => (showReelViewer = false)}>
    {#snippet children(Viewer)}
      <Viewer
        startPost={reelPost}
        onClose={() => (showReelViewer = false)}
        loadPage={NO_FURTHER_REELS}
        onMediaGone={reelGone}
      />
    {/snippet}
  </LazyOverlay>
{/if}

{#if showPdfViewer && blobUrl && mediaRef}
  <LazyOverlay name="PDF reader" load={loadPdfViewer} onClose={() => (showPdfViewer = false)}>
    {#snippet children(PdfViewer)}
      <PdfViewer
        url={blobUrl}
        fileName={mediaRef.fileName ?? m.msg_attached_file_label()}
        onClose={() => (showPdfViewer = false)}
        onDownload={() => downloadBlob(blobUrl, mediaRef.fileName ?? 'document.pdf')}
      />
    {/snippet}
  </LazyOverlay>
{/if}

{#if
  showLightbox &&
  blobUrl &&
  mediaRef &&
  (mediaRef.type === 'image' || mediaRef.type === 'video') &&
  viewerItems.length > 0
}
  <ConversationMediaViewer
    items={viewerItems}
    startKey={viewerStartKey}
    onClose={closeLightbox}
    known={{ key: viewerStartKey, url: blobUrl }}
    onReact={mediaStack ? onReactSend : undefined}
    reactedEmojis={reactedByMe}
  />
{/if}

<style>
  .media-fan-card {
    transform-origin: 50% 100%;
  }
  @media (prefers-reduced-motion: no-preference) {
    .media-fan-card {
      transition: transform 0.25s ease;
    }
    @media (hover: hover) {
      .media-fan:hover {
        --s: 1.7;
      }
    }
  }
</style>
