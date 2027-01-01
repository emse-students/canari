<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { ChevronDown, CornerDownRight, ImageIcon, ImagePlus, Send, X } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { imageNotCleanableMessage } from '$lib/utils/imageFormat';
  import GifPickerModal from '$lib/components/chat/GifPickerModal.svelte';
  import MentionComposerInput from '$lib/components/shared/MentionComposerInput.svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AnonymousAvatar from '$lib/components/shared/AnonymousAvatar.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { fetchGifFile, GifRelayError, proxiedGifUrl } from '$lib/utils/gifMediaProxy';
  import {
    commentGifRendition,
    pickGridRendition,
    type GifResult,
  } from '$lib/utils/chat/gifSearch';
  import { compressImage, looksLikeImage, IMAGE_COMPRESS_PRESETS } from '$lib/media';
  import { mediaAspectStyle } from '$lib/utils/mediaLayout';
  import { isCoarsePointerDevice } from '$lib/utils/pointerDevice';
  import { currentAttachRuntime, opensNatively } from '$lib/utils/chat/attachSources';
  import { pickNatively } from '$lib/utils/chat/nativeAttachPicker';
  import NativePickProgress from '$lib/components/shared/NativePickProgress.svelte';
  import { COMMENT_MAX_LENGTH } from '$lib/posts/api';
  import type { PreparedPicture } from '$lib/posts/commentPicture';
  import { ANONYMOUS_POST_IDENTITY } from '$lib/posts/postComposerDraft';
  import { loadCommentPicture, saveCommentPicture } from '$lib/posts/composerMediaStore';
  import { getSavedUserId } from '$lib/stores/user';
  import {
    clearPostCommentDraft,
    loadPostCommentDraft,
    savePostCommentDraft,
  } from '$lib/posts/postCommentDraft';
  import {
    commentIdentityOf,
    listPostAsAssociations,
    type CommentIdentity,
  } from '$lib/posts/postIdentity';
  import type { CommentOutcome } from '$lib/posts/postCommentThread.svelte';
  import { associationPickerOptions } from '$lib/associations/selectGroups';
  import type { Association } from '$lib/associations/api';
  import { getSavedDisplayName } from '$lib/stores/user';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { keyboardMediaTarget } from '$lib/utils/keyboardMedia';
  import { m } from '$lib/paraglide/messages';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import DropOverlay from '$lib/components/shared/DropOverlay.svelte';

  /**
   * THE BOX A COMMENT IS WRITTEN IN, and everything that belongs to writing one: the reply banner,
   * the identity (the member, anonymous, or an association they may speak for), one attached image
   * or GIF, the draft kept per account and per post, and the error of a failed send said HERE, next
   * to the box - it used to be a banner at the bottom of the whole card, off screen in a long thread.
   *
   * The text is the host's (`value` / `onChange`, as before); the host also owns the REPLY target and
   * the send itself (`onSubmit`), because both are the thread's. This component never reads a comment.
   */
  interface Props {
    postId: string;
    /** The text, controlled by the host. */
    value: string;
    onChange: (text: string) => void | Promise<void>;
    placeholder: string;
    /** A comment is on its way: the send button waits. */
    submitting: boolean;
    currentUserId: string;
    /** The comment being answered, if any. */
    replyTo: { id: string; answeredId: string; name: string } | null;
    onCancelReply: () => void;
    /** A kept draft named a comment it was answering: the host re-enters reply mode on it. */
    onRestoreReply?: (commentId: string) => void;
    /**
     * Sends. The identity is returned to the host with the picture (a file, prepared HERE, not yet
     * uploaded: the publish queue sends it); its outcome decides what resets.
     */
    onSubmit: (send: {
      parentId?: string;
      /** The comment answered when it is not the thread root (`parentId`). */
      replyToId?: string;
      picture?: PreparedPicture;
      identity: CommentIdentity;
    }) => Promise<CommentOutcome>;
    /** Why the last send did not go, in the reader's words; shown until they type again. */
    sendError?: string;
    /** Optional external keydown handler, called after the internal shortcuts. */
    onKeyDown?: (e: KeyboardEvent) => void;
  }

  let {
    postId,
    value,
    onChange,
    placeholder,
    submitting,
    currentUserId,
    replyTo,
    onCancelReply,
    onRestoreReply,
    onSubmit,
    sendError = '',
    onKeyDown,
  }: Props = $props();

  let inputRef = $state<{
    focusEditor: () => void;
    setSelectionRange: (start: number, end?: number) => void;
  } | null>(null);

  /**
   * Puts the caret in the box, AFTER what it holds - on a tap on "Répondre", which used to leave the
   * reader to find it. A focused contenteditable starts at offset 0, so a reply pre-filled with
   * `@[id] ` took the typing BEFORE the token (`text@[id] `), glued to it.
   */
  export function focus(): void {
    Log.d('CommentComposer', `focus: caret to the end of ${value.length} chars`);
    inputRef?.focusEditor();
    inputRef?.setSelectionRange(value.length);
  }

  // --- Attached media --------------------------------------------------------------------------
  /** The picture attached to the comment being written: prepared, kept on the device, not uploaded. */
  let pendingPicture = $state<PreparedPicture | null>(null);
  let pendingPreviewUrl = $state<string | null>(null);
  /** The picture is being compressed (a moment on a large photo). */
  let preparingMedia = $state(false);
  let showGifPicker = $state(false);
  /** The picture that could not be prepared, kept for "Retry"; cleared by a new attempt or a dismissal. */
  let mediaFailure = $state<File | null>(null);
  /** The photo library is the native picker (the iOS app), never a file input (as the post composer's). */
  const nativeLibrary = opensNatively(currentAttachRuntime(false), 'library');
  let imageInput = $state<HTMLInputElement | null>(null);

  function clearPendingMedia() {
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    pendingPicture = null;
    pendingPreviewUrl = null;
  }

  /**
   * Prepares an image/GIF and stages it as the pending picture (preview + file). GIFs stay as they
   * are: canvas compression would keep one frame and drop the animation. NOTHING IS UPLOADED HERE:
   * on send the comment and its picture are queued (`queueComment`), and the publish queue uploads
   * the picture in resumable parts and sends the comment under its client id - so a weak link or a
   * suspended app costs the member nothing. Shared by paste, the in-app GIF picker and
   * keyboard-committed GIFs.
   */
  async function stageMediaFile(file: File) {
    preparingMedia = true;
    mediaFailure = null;
    try {
      let preparedFile = file;
      let dims: { width: number; height: number } | undefined;
      if (await looksLikeImage(file)) {
        // A GIF comes back as it is (sniffed from its bytes, not its label) with its size read.
        const { maxWidth, maxHeight, quality } = IMAGE_COMPRESS_PRESETS.comment;
        const compressed = await compressImage(file, maxWidth, maxHeight, quality);
        preparedFile = compressed.file;
        dims =
          compressed.width > 0 ? { width: compressed.width, height: compressed.height } : undefined;
      }
      clearPendingMedia();
      pendingPicture = { file: preparedFile, ...(dims ? { dims } : {}) };
      pendingPreviewUrl = URL.createObjectURL(preparedFile);
    } catch (err) {
      console.error('Failed to prepare comment media', err);
      showToast(imageNotCleanableMessage(err) ?? m.post_comment_media_error());
      // Kept, so the chip beside the box can offer a retry without picking the file again.
      mediaFailure = file;
    } finally {
      preparingMedia = false;
    }
  }

  /**
   * The "image" button: ONE picture from the library, through the SAME `stageMediaFile` as a paste
   * or a GIF - compressed as a post's photo is, encrypted client-side, uploaded, and only then
   * attachable, so no comment is ever sent ahead of its picture. Anything that is not an image is
   * refused out loud.
   */
  async function takePickedFiles(files: File[]) {
    const file = files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      Log.d('CommentComposer', `picked file is ${file.type || 'untyped'}, not an image - refused`);
      showToast(m.post_comment_media_error());
      return;
    }
    Log.d('CommentComposer', `image picked (${file.type}, ${file.size} bytes)`);
    await stageMediaFile(file);
  }

  /** True while an image is dragged over the composer. */
  let dropActive = $state(false);

  function openImagePicker() {
    if (!nativeLibrary) {
      imageInput?.click();
      return;
    }
    pickNatively('library')
      .then((files) => takePickedFiles(files.filter((f) => f.type.startsWith('image/'))))
      .catch((error: unknown) => {
        console.error(`[CommentComposer] the native library picker failed: ${String(error)}`);
        showToast(m.chat_attach_picker_failed());
      });
  }

  function handleImageInput(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    void takePickedFiles(files);
  }

  async function handlePaste(e: ClipboardEvent) {
    const fileItem = Array.from(e.clipboardData?.items ?? []).find((item) => item.kind === 'file');
    if (!fileItem) return;
    e.preventDefault();
    const file = fileItem.getAsFile();
    if (file) await stageMediaFile(file);
  }

  /**
   * A picked GIF on its way: shown AT ONCE as the attachment chip with a progress bar, and, when it
   * does not arrive, with the cause and a retry - the reader never faces a closed picker, a silent
   * wait and a toast that vanished.
   */
  let gifLoad = $state<{
    gif: GifResult;
    progress: number;
    error: string;
  } | null>(null);
  let gifAbort: AbortController | null = null;

  /** The sentence for a failed GIF download, by the cause the relay client classified. */
  function gifFailureMessage(error: unknown): string {
    if (error instanceof GifRelayError) {
      if (error.failure === 'busy') return m.post_comment_gif_busy();
      if (error.failure === 'timeout') return m.post_comment_gif_timeout();
      if (error.failure === 'too-large') return m.post_comment_gif_too_large();
    }
    return m.post_comment_gif_fetch_error();
  }

  /**
   * In-app GIF picker: fetches the chosen GIF's bytes (the SMALL rendition, which is plenty at a
   * comment's width) and stages them as encrypted media. The bytes come through Canari's GIF relay
   * (`fetchGifFile`), never from KLIPY's CDN, so KLIPY does not see the person attaching it.
   */
  async function handleGifSelected(gif: GifResult) {
    showGifPicker = false;
    gifAbort?.abort();
    const controller = new AbortController();
    gifAbort = controller;
    gifLoad = { gif, progress: 0, error: '' };
    try {
      const file = await fetchGifFile(commentGifRendition(gif).url, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (gifAbort === controller && gifLoad) gifLoad = { ...gifLoad, progress: fraction };
        },
      });
      if (gifAbort !== controller) return;
      gifLoad = null;
      await stageMediaFile(file);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Failed to load GIF', err);
      gifLoad = { gif, progress: 0, error: gifFailureMessage(err) };
    } finally {
      if (gifAbort === controller) gifAbort = null;
    }
  }

  /** Drops the GIF being fetched (or the failed one): no request keeps running behind the chip. */
  function dismissGifLoad() {
    gifAbort?.abort();
    gifAbort = null;
    gifLoad = null;
  }

  // --- Draft: per account and per post -----------------------------------------------------------
  let draftReady = $state(false);

  onMount(() => {
    const draft = loadPostCommentDraft(postId);
    if (draft && !value) {
      Log.d('CommentComposer', `draft restored on ${postId.slice(0, 8)}`);
      void onChange(draft.text);
      if (draft.parentId) onRestoreReply?.(draft.parentId);
    }
    draftReady = true;
    void restorePicture();

    return () => {
      gifAbort?.abort();
      // Unmounted: no object URL outlives the box, and a restore still reading must not make one.
      destroyed = true;
      if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    };
  });

  /** The device copy of the picture was read: only then may an empty state delete it. */
  let pictureRead = $state(false);
  /** The box was unmounted: a restore that resolves now makes nothing. */
  let destroyed = false;
  /** A send started since mount: an older device copy must never put its picture back. */
  let sentSinceMount = false;
  /** A send is on its way: the copy is kept until its outcome says the picture went. */
  let sendInFlight = $state(false);

  /**
   * Brings back the picture kept for this post (GIF or image) when the box has none: a killed app
   * or a reload cost the member the text never, and now not the picture either. A picture picked
   * while the read was running wins (an older copy never overwrites a newer pick).
   */
  async function restorePicture() {
    const userId = getSavedUserId();
    if (!userId) return;
    const copy = await loadCommentPicture(userId, postId);
    if (copy === null) {
      Log.d('CommentComposer', 'picture copy unreadable - left untouched');
      return;
    }
    if (destroyed) {
      Log.d('CommentComposer', 'picture copy ignored: the box was closed meanwhile');
      return;
    }
    if (sentSinceMount) {
      Log.d('CommentComposer', 'picture copy ignored: a comment was sent meanwhile');
      pictureRead = true;
      return;
    }
    if (copy && !pendingPicture) {
      Log.d(
        'CommentComposer',
        `picture restored on ${postId.slice(0, 8)} (${copy.file.size} bytes)`
      );
      pendingPicture = copy;
      pendingPreviewUrl = URL.createObjectURL(copy.file);
    } else if (copy) {
      Log.d('CommentComposer', 'picture copy ignored: the member picked another meanwhile');
    }
    pictureRead = true;
  }

  /** The attached picture follows the text's rule: kept on the device, forgotten when gone. */
  $effect(() => {
    const picture = pendingPicture;
    if (!pictureRead || sendInFlight) return;
    const userId = getSavedUserId();
    if (!userId) return;
    void saveCommentPicture(userId, postId, picture);
  });

  /** Every change is kept; an empty box forgets the draft (the module clears on empty text). */
  $effect(() => {
    const text = value;
    // The answered comment, not its thread root: a restored draft re-targets the right author.
    const parentId = replyTo?.answeredId ?? null;
    if (!draftReady) return;
    if (text.trim() === '') clearPostCommentDraft(postId);
    else savePostCommentDraft(postId, { text, parentId });
  });

  // --- Identity -----------------------------------------------------------------------------------
  /** `''` (the member), `ANONYMOUS_POST_IDENTITY`, or an association id - the post composer's own field. */
  let identityValue = $state('');
  let associations = $state<Association[]>([]);
  let associationsAsked = false;

  /**
   * Asks which associations the member may speak for, ONCE, when the box is first used: not on
   * mount, because every card with a comment draws this composer and a global admin's list is every
   * association. A failure is logged and leaves the two choices that need no list.
   */
  async function ensureAssociations() {
    if (associationsAsked) return;
    associationsAsked = true;
    try {
      associations = await listPostAsAssociations();
    } catch (err) {
      Log.d('CommentComposer', `could not list the associations to comment as: ${String(err)}`);
    }
  }

  const personalLabel = getSavedDisplayName() || m.post_create_personal_profile_label();
  const identityOptions = $derived<PickerOption[]>([
    { value: '', label: personalLabel },
    { value: ANONYMOUS_POST_IDENTITY, label: m.post_create_anonymous_label() },
    ...associationPickerOptions(associations),
  ]);
  const chosenAssociation = $derived(
    identityValue && identityValue !== ANONYMOUS_POST_IDENTITY
      ? associations.find((a) => a.id === identityValue)
      : undefined
  );

  // --- Sending ------------------------------------------------------------------------------------
  const canSend = $derived(
    (value.trim() !== '' || pendingPicture !== null) &&
      !submitting &&
      !preparingMedia &&
      // A GIF still arriving would be left behind by a send: wait for it, or dismiss it.
      !(gifLoad && !gifLoad.error)
  );
  const nearLimit = $derived(value.length >= COMMENT_MAX_LENGTH - 200);

  async function submit() {
    if (!canSend) return;
    const identity = commentIdentityOf(identityValue, associations);
    if (!identity) {
      // The chosen association is not in the list this device holds: sending would sign the
      // comment with the member's own name. Said, never sent.
      Log.d('CommentComposer', `identity ${identityValue.slice(0, 8)} is not offered - not sent`);
      showToast(m.post_comment_identity_unavailable());
      return;
    }
    const used = identityValue;
    const picture = pendingPicture ?? undefined;
    sentSinceMount = true;
    sendInFlight = true;
    clearPendingMedia();
    let outcome: CommentOutcome;
    try {
      outcome = await onSubmit({
        parentId: replyTo?.id,
        replyToId: replyTo && replyTo.answeredId !== replyTo.id ? replyTo.answeredId : undefined,
        picture,
        identity,
      });
    } finally {
      sendInFlight = false;
    }
    // The copy goes ONLY once the picture went (sent or queued): a failed send re-stages it below
    // and the effect keeps the copy; the effect itself skipped the empty state while in flight.
    if (picture && (outcome === 'sent' || outcome === 'queued')) {
      const userId = getSavedUserId();
      if (userId) void saveCommentPicture(userId, postId, null);
    }
    // A comment that did not go keeps its picture: the file is still here, never uploaded.
    if (picture && !pendingPicture && outcome !== 'sent' && outcome !== 'queued') {
      pendingPicture = picture;
      pendingPreviewUrl = URL.createObjectURL(picture.file);
    }
    // Back to the member's own name after a SENT comment - an anonymous or association identity
    // must not stick to the next one by accident. A failed send KEEPS it: the retry goes out as the
    // writer chose, never silently under their own name.
    if ((outcome === 'sent' || outcome === 'queued') && identityValue === used) identityValue = '';
  }

  function handleKeyDown(e: KeyboardEvent) {
    // A touch keyboard's Enter is a new line (the button sends); a physical keyboard's Enter sends.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isCoarsePointerDevice()) {
      e.preventDefault();
      void submit();
    }
    if (e.key === 'Escape' && replyTo) onCancelReply();
    onKeyDown?.(e);
  }
</script>

<div
  class="relative flex flex-col gap-2"
  role="group"
  aria-label={m.post_comment_add_image_label()}
  {@attach fromAction(composerDropZone, () => ({
    onFiles: (files) => void takePickedFiles(files),
    onActiveChange: (v) => (dropActive = v),
    disabled: preparingMedia || (gifLoad !== null && !gifLoad.error),
  }))}
>
  {#if dropActive}
    <DropOverlay label={m.drop_overlay_image()} />
  {/if}
  <NativePickProgress />
  {#if replyTo}
    <div
      class="animate-in fade-in slide-in-from-bottom-1 text-2xs border-accent/20 bg-accent/10 text-accent-text ml-10 flex items-center justify-between rounded-xl border px-3 py-1.5 font-bold"
    >
      <span class="flex items-center gap-1.5">
        <CornerDownRight size={14} />
        {m.post_replying_to_label({ name: replyTo.name })}
      </span>
      <Button
        variant="bare"
        onclick={onCancelReply}
        class="ui-icon-button hover:bg-accent/20 rounded-full transition-colors outline-none"
        aria-label={m.post_cancel_reply_label()}
      >
        <X size={14} strokeWidth={2.5} />
      </Button>
    </div>
  {/if}

  {#if identityValue === ANONYMOUS_POST_IDENTITY}
    <p class="text-text-muted text-2xs ml-10">{m.post_comment_anonymous_hint()}</p>
  {:else if chosenAssociation}
    <p class="text-text-muted text-2xs ml-10">
      {m.post_comment_as_association_caption({ name: chosenAssociation.name })}
    </p>
  {/if}

  <div class="relative">
    {#if gifLoad}
      <div class="mb-2 ml-10 flex items-center gap-2" data-testid="comment-gif-load">
        <div
          class="relative max-h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-black/10 dark:bg-white/10"
          style={mediaAspectStyle(gifLoad.gif.preview.width, gifLoad.gif.preview.height)}
        >
          <!-- The thumbnail the grid already drew: in the browser's cache, so it is there at once. -->
          <img
            src={proxiedGifUrl(pickGridRendition(gifLoad.gif, 80).url)}
            alt=""
            class="h-full w-full object-cover {gifLoad.error ? 'opacity-40' : ''}"
          />
          {#if !gifLoad.error}
            <div class="absolute inset-x-0 bottom-0 h-1 bg-black/20">
              <div
                class="bg-accent h-full transition-[width]"
                style="width: {Math.round(gifLoad.progress * 100)}%"
                data-testid="comment-gif-progress"
              ></div>
            </div>
          {/if}
          <Button
            variant="bare"
            onclick={dismissGifLoad}
            class="tap-target absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-red-500"
            aria-label={m.post_remove_image_label()}
          >
            <X size={10} strokeWidth={3} />
          </Button>
        </div>
        {#if gifLoad.error}
          <span class="text-2xs text-red-500" role="alert">{gifLoad.error}</span>
          <Button
            variant="ghost"
            size="compact"
            onclick={() => gifLoad && void handleGifSelected(gifLoad.gif)}
            data-testid="comment-gif-retry"
          >
            {m.chat_gif_retry()}
          </Button>
        {:else}
          <span class="text-text-muted text-2xs animate-pulse">{m.common_loading_label()}</span>
        {/if}
      </div>
    {:else if mediaFailure && !preparingMedia}
      <div class="mb-2 ml-10 flex items-center gap-2" data-testid="comment-media-failed">
        <span class="text-2xs text-red-500" role="alert">{m.post_comment_media_error()}</span>
        <Button
          variant="ghost"
          size="compact"
          onclick={() => mediaFailure && void stageMediaFile(mediaFailure)}
          data-testid="comment-media-retry"
        >
          {m.chat_gif_retry()}
        </Button>
        <Button
          variant="ghost"
          size="compact"
          icon
          onclick={() => (mediaFailure = null)}
          aria-label={m.post_remove_image_label()}
        >
          <X size={12} strokeWidth={3} />
        </Button>
      </div>
    {:else if pendingPreviewUrl || preparingMedia}
      <div class="mb-2 ml-10 flex items-center gap-2">
        <div
          class="relative max-h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-black/10 dark:bg-white/10"
          style={
            pendingPicture?.dims
              ? mediaAspectStyle(pendingPicture.dims.width, pendingPicture.dims.height)
              : 'aspect-ratio: 10/7'
          }
        >
          {#if pendingPreviewUrl}
            <img src={pendingPreviewUrl} alt="GIF" class="h-full w-full object-cover" />
          {:else}
            <div class="flex h-full w-full items-center justify-center">
              <ImageIcon size={20} class="animate-pulse opacity-30" />
            </div>
          {/if}
          {#if !preparingMedia}
            <Button
              variant="bare"
              onclick={clearPendingMedia}
              class="tap-target absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-red-500"
              aria-label={m.post_remove_image_label()}
            >
              <X size={10} strokeWidth={3} />
            </Button>
          {/if}
        </div>
        {#if preparingMedia}
          <span class="text-text-muted text-2xs animate-pulse">{m.common_loading_label()}</span>
        {/if}
      </div>
    {/if}

    <div class="flex items-end gap-2.5">
      <!-- The avatar is the identity: tapping it picks who this comment is written as. -->
      <!-- The list of associations is asked when the picker is reached (focus or press), once. -->
      <div
        role="presentation"
        class="shrink-0 pb-2 [@media(min-width:768px)_and_(pointer:fine)]:pb-1.25"
        onfocusin={() => void ensureAssociations()}
        onpointerdown={() => void ensureAssociations()}
      >
        <Picker
          id={`composer-identity-${postId}`}
          value={identityValue}
          options={identityOptions}
          onValueChange={(v) => (identityValue = v)}
          label={m.post_comment_identity_label()}
          triggerClass="tap-target block h-8 w-8 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent-icon"
        >
          {#snippet trigger()}
            <span class="relative block h-8 w-8">
              <!-- The small chevron says the avatar is a choice: it picks who this is written as. -->
              <span
                aria-hidden="true"
                class="text-text-muted absolute -right-1 -bottom-1 z-10 flex h-4 w-4 items-center justify-center rounded-full border border-black/10 bg-white shadow-sm dark:border-white/20 dark:bg-neutral-800"
              >
                <ChevronDown size={10} strokeWidth={3} />
              </span>
              {#if identityValue === ANONYMOUS_POST_IDENTITY}
                <AnonymousAvatar fill />
              {:else if chosenAssociation}
                <AssociationAvatar
                  id={chosenAssociation.id}
                  fill
                  shape="circle"
                  name={chosenAssociation.name}
                  logoUrl={chosenAssociation.logoUrl}
                />
              {:else}
                <Avatar userId={currentUserId} fill />
              {/if}
            </span>
          {/snippet}
          {#snippet leading(option)}
            <span class="block h-9 w-9">
              {#if option.value === ANONYMOUS_POST_IDENTITY}
                <AnonymousAvatar fill />
              {:else if option.value === ''}
                <Avatar fill userId={currentUserId} fallbackLabel={personalLabel} />
              {:else}
                {const asso = $derived(associations.find((a) => a.id === option.value))}
                <AssociationAvatar
                  id={asso?.id ?? option.value}
                  fill
                  shape="circle"
                  name={asso?.name ?? option.label}
                  logoUrl={asso?.logoUrl}
                />
              {/if}
            </span>
          {/snippet}
        </Picker>
      </div>

      <div
        class="flex min-w-0 flex-1 items-end rounded-3xl bg-black/5 py-0.5 pr-0.5 pl-3.5 transition-all dark:bg-white/10"
        onfocusin={() => void ensureAssociations()}
        {@attach fromAction(keyboardMediaTarget, () => ({
          surface: 'comment',
          accept: (file) => {
            void stageMediaFile(file);
            return true;
          },
        }))}
      >
        <!-- Several lines now (it was `singleLine`), growing to about five and scrolling after: a
             long comment could not be read back or edited in one line. The send button and GIF sit
             at the bottom of the box, where a growing composer keeps them under the thumb. -->
        <MentionComposerInput
          bind:this={inputRef}
          {value}
          onchange={(text) => onChange(text)}
          {placeholder}
          maxlength={COMMENT_MAX_LENGTH}
          class="min-w-0 flex-1"
          editorClass="flex-1 bg-transparent text-sm font-medium text-text-main outline-none py-3 [@media(min-width:768px)_and_(pointer:fine)]:py-2.25 min-h-0 max-h-32 overflow-y-auto"
          minHeight="0"
          onpaste={handlePaste}
          onkeydown={handleKeyDown}
        />
        <input
          bind:this={imageInput}
          type="file"
          accept="image/*"
          class="sr-only"
          tabindex="-1"
          aria-hidden="true"
          data-testid="comment-image-input"
          onchange={handleImageInput}
        />
        <Button
          variant="bare"
          onclick={openImagePicker}
          disabled={preparingMedia || (gifLoad !== null && !gifLoad.error)}
          title={m.post_comment_add_image_label()}
          aria-label={m.post_comment_add_image_label()}
          data-testid="comment-image-button"
          class="ui-icon-button text-text-muted hover:text-accent-text shrink-0 transition-colors disabled:opacity-40"
        >
          <ImagePlus size={18} strokeWidth={2.25} />
        </Button>
        <Button
          variant="bare"
          onclick={() => (showGifPicker = true)}
          disabled={preparingMedia || (gifLoad !== null && !gifLoad.error)}
          title={m.chat_send_gif_label()}
          aria-label={m.chat_send_gif_label()}
          class="text-text-muted text-2xs tap-target hover:text-accent-text mr-0.5 flex h-11 shrink-0 items-center px-1.5 font-bold tracking-tight transition-colors disabled:opacity-40 [@media(min-width:768px)_and_(pointer:fine)]:h-9.5"
        >
          GIF
        </Button>
        <Button
          variant="bare"
          onclick={submit}
          disabled={!canSend}
          class="ui-icon-button text-accent-text hover:bg-accent/10 hover:text-accent-text focus-visible:ring-accent-icon ml-1 rounded-full transition-all outline-none focus-visible:ring-2 active:scale-95 disabled:opacity-40 disabled:hover:bg-transparent"
          aria-label={m.post_send_comment_label()}
        >
          <Send size={18} strokeWidth={2.5} class="ml-0.5" />
        </Button>
      </div>
    </div>

    {#if nearLimit}
      <p class="text-text-muted text-2xs mt-1 text-right tabular-nums">
        {m.post_comment_length_counter({ count: value.length, max: COMMENT_MAX_LENGTH })}
      </p>
    {/if}
    {#if sendError}
      <p role="alert" class="text-red-err text-2xs mt-1.5 ml-10 font-semibold">{sendError}</p>
    {/if}
  </div>
</div>

<GifPickerModal
  open={showGifPicker}
  onClose={() => (showGifPicker = false)}
  onSelect={(gif) => handleGifSelected(gif)}
/>
