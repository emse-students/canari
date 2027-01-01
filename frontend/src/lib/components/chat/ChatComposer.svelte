<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { usesGlassChrome } from '$lib/mobile/glassChrome';
  import { notifyComposeText } from '$lib/linkPreview/senderLinkPreview';
  import { appendLog } from '$lib/utils/sessionLog';
  import { nativeGlassPiece } from '$lib/mobile/nativeGlassPiece.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import {
    Send,
    Paperclip,
    ChevronRight,
    X,
    FileText,
    CloudUpload,
    ChartColumn,
    SmilePlus,
    Images,
    FolderOpen,
    ImagePlay,
    Plus,
    Check,
    Camera,
    Mic,
    Sparkles,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import LazyOverlay from '$lib/components/shared/LazyOverlay.svelte';
  import { loadCameraOverlay } from '$lib/components/shared/lazyOverlays';
  import { chatReelAllowed } from '$lib/reels/chatReelWriter';
  import GlassMenuButton, {
    type GlassMenuItem,
  } from '$lib/components/shared/GlassMenuButton.svelte';
  import PdfThumbnail from '$lib/components/shared/PdfThumbnail.svelte';
  import { untrack, tick, onMount, onDestroy, type Snippet } from 'svelte';
  import { slide, fade, scale } from 'svelte/transition';
  import { getPreviewText, parseEnvelope } from '$lib/envelope';
  import VoiceRecorder from './VoiceRecorder.svelte';
  import { getUserDisplayNameSync, resolveUserDisplayName } from '$lib/utils/users/displayName';
  import MentionComposerInput from '$lib/components/shared/MentionComposerInput.svelte';
  import MediaLightbox from '$lib/components/shared/MediaLightbox.svelte';
  import GifPickerModal from './GifPickerModal.svelte';
  import ComposerGifPanel from './ComposerGifPanel.svelte';
  import type { GifResult } from '$lib/utils/chat/gifSearch';
  import { withGifSize, gifPreviewUrl } from '$lib/utils/chat/messageDisplay';
  import ReplyGifThumb from '$lib/components/messages/ReplyGifThumb.svelte';
  import {
    gifPanelHeight,
    menuPressKeepsFocus,
    nextComposerSurface,
    panelSpacerPx,
    surfaceReservesPanel,
    surfaceTakesBack,
    type ComposerSurface,
    type ComposerSurfaceEvent,
  } from '$lib/utils/chat/composerSurface';
  import {
    acceptFor,
    ALL_FILES_ACCEPT,
    attachSourcesFor,
    currentAttachRuntime,
    opensInAppCamera,
    opensNatively,
    type AttachSource,
  } from '$lib/utils/chat/attachSources';
  import { pickNatively } from '$lib/utils/chat/nativeAttachPicker';
  import NativePickProgress from '$lib/components/shared/NativePickProgress.svelte';
  import { getKeyboardViewport } from '$lib/stores/keyboardViewport.svelte';
  import { rememberedKeyboardHeight } from '$lib/stores/keyboardHeightMemory';
  import { abandonHistoryOverlay, pushHistoryOverlay } from '$lib/utils/historyOverlayStack';
  import ComposerEmojiPicker from './ComposerEmojiPicker.svelte';
  import { warmEmojiPicker, whenIdleAfterPaint } from '$lib/utils/emojiPreload';
  import {
    emojiPickerDataSource,
    getPreferredSkinTone,
    getRecentEmojis,
  } from '$lib/components/messages/emojiPickerShared';
  import { clickOutside } from '$lib/actions/clickOutside';
  import { portal } from '$lib/actions/portal';
  import { Log } from '$lib/utils/Log';
  import { keyboardMediaTarget } from '$lib/utils/keyboardMedia';
  import { refuseLockedAttachment } from '$lib/utils/chat/lockedAttachmentRefusal';
  import { publishComposerHeight } from '$lib/utils/chat/composerHeight';
  import type { PendingMediaFile } from '$lib/media';
  import type { VideoPreparationState } from '$lib/video/videoPreparationState.svelte';
  import VideoPreparationProgress from '$lib/components/shared/VideoPreparationProgress.svelte';
  import { pickCopy, watchNativePickCopy } from '$lib/utils/chat/pickCopyState.svelte';
  import { mediaAspectStyle } from '$lib/utils/mediaLayout';
  import { isTauriRuntime } from '$lib/utils/openExternal';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import VoiceMessagePlayer from '$lib/components/messages/VoiceMessagePlayer.svelte';
  import { isNarrowChatLayout, NARROW_CHAT_QUERY, onViewportChange } from '$lib/utils/viewport';
  import type { MentionRosterMember } from '$lib/utils/users/mentionRoster';
  import type { MediaLoudness } from '$lib/video/loudnessMeter';
  import MediaThumbRemoveButton from '$lib/components/posts/MediaThumbRemoveButton.svelte';
  import {
    isQuoteParentDeleted,
    resolveDeletedQuoteParents,
  } from '$lib/utils/chat/deletedQuoteParents.svelte';
  import { placeholderDataUrl } from '$lib/utils/mediaPlaceholder';

  interface ReplyTo {
    id: string;
    senderId: string;
    content: string;
  }

  interface Props {
    /** Current value of the message text area (controlled). */
    messageText: string;
    /** Callback fired on each keystroke in the text area. */
    onMessageChange: (value: string) => void;
    /** Callback to submit the composed message. */
    onSend: () => void;
    /** Optional callback reporting text-area focus state changes. */
    onFocusChange?: (focused: boolean) => void;
    /** Optional callback emitting throttled typing start/stop signals. */
    onTyping?: (isTyping: boolean) => void;
    /**
     * Optional callback to send a picked GIF by direct URL. The URL already carries the size the
     * provider declared for the rendition sent (`withGifSize`, `#cn-size=WxH`), which is how every
     * reader's `MediaFrame` reserves its box. Enables the GIF entry.
     */
    onSendGif?: (url: string) => void;
    /** Optional callback to open the poll composer. Enables the "Sondage" button (channels only). */
    onCreatePoll?: () => void;
    /** Message being replied to, shown as a preview above the input. */
    replyingTo?: ReplyTo | null;
    /** Callback to cancel the current reply. */
    onCancelReply?: () => void;
    /**
     * The text of the message being EDITED, or null. While set, the composer is an edit field
     * (user, 2026-10-02: *"modification des messages -> pas dans la bulle, dans le composer"*): a
     * banner names the message, Send saves instead of sending, attachments and the microphone step
     * aside, and Escape cancels. The text field's own content (`messageText`) is the edit.
     */
    editingText?: string | null;
    /**
     * The edit is a media message's CAPTION (owner, 2026-11-11), which may be emptied: the photo
     * stays and loses its caption. A text message's edit may not be empty.
     */
    editingAllowsEmpty?: boolean;
    /** Abandons the edit and gives the draft back. */
    onCancelEdit?: () => void;
    /** Saves the edit. Called instead of `onSend`; the parent restores the draft itself. */
    onConfirmEdit?: () => void;
    /** Callback fired when the user selects or drops files to attach. */
    onFilesSelected?: (files: File[]) => void;
    /**
     * The conversation takes a CanaReel filmed here (a DM, a group or - since RC-8 - a salon). Only effective
     * while the writer switch is on (`CHAT_REEL_WRITER_ENABLED`: on in every build since the `1.7.0` flip).
     */
    reelMessages?: boolean;
    /**
     * The conversation this composer writes to - its id and its name as the header shows it. A
     * camera that films (`reelMessages`, the writer on) says whom it films for and sends there in one
     * tap (reels-in-chat section 22, path 2); ignored by a photo-only camera.
     */
    cameraTarget?: { id: string; name: string } | null;
    /** The conversation this composer writes to: the @mention picker closes when it changes. */
    conversationId?: string | null;
    /**
     * Sends a finished recording immediately, as its own message.
     *
     * The recording does NOT go through `onFilesSelected`, and the difference is the gesture:
     * picking a file is a choice that still wants a send, while holding the microphone, watching
     * the clock and lifting the finger away from the bin IS the send. Staging it asked for the
     * same consent twice, behind a "files pending" banner.
     */
    /** A finished recording, and its sound measured while recorded (null: unmeasured). */
    onSendVoiceNote?: (file: File, loudness: MediaLoudness | null) => void;
    /**
     * Before `mlsReady` only text can be sent (it is held): attach, camera, drop, paste, poll and
     * the voice note are disabled, with a hint. A GIF is a URL in a text and stays.
     */
    attachmentsLocked?: boolean;
    /** Files staged for sending but not yet uploaded. */
    pendingFiles?: PendingMediaFile[];
    /** Callback to remove a staged file by its index. */
    onRemovePendingFile?: (index: number) => void;
    /** HD toggle of the staged photos (off by default); shown only when a photo can grow. */
    photoHd?: boolean;
    /**
     * Asks for the HD state `hd` for the photos of this send. The parent re-encodes the staged photos
     * and answers through `photoHd`; the switch never assumes its own tap succeeded.
     */
    onTogglePhotoHd?: (hd: boolean) => void;
    /** A picked video being re-encoded before it joins `pendingFiles` - drawn with its cancel. */
    videoPreparation?: VideoPreparationState;
    /** The conversation's members, suggested locally by the @mention picker. */
    mentionRoster?: MentionRosterMember[];
    /** Whether the picker offers `@tous` here (`ChatArea`'s `mentionEveryone`). */
    mentionEveryone?: boolean;
    /**
     * A line ABOUT the send (its refusal, or what it waits for), drawn at the top of the composer
     * stack. Inside the footer on purpose: the footer's measured height is the thread's
     * padding-bottom (--chat-composer-height), so the notice pushes the last messages up
     * instead of floating over them, which is what it did (user's screenshot, 2026-10-13).
     */
    notice?: Snippet;
    /** The conversation's nickname scope ("Modifier les pseudos"): the reply bar names its sender in it. */
    nicknameScope?: string | null;
  }

  let {
    messageText,
    onMessageChange,
    onSend,
    onFocusChange,
    onTyping,
    onSendGif,
    onCreatePoll,
    replyingTo,
    onCancelReply,
    editingText = null,
    editingAllowsEmpty = false,
    onCancelEdit,
    onConfirmEdit,
    onFilesSelected,
    reelMessages = false,
    cameraTarget = null,
    conversationId = null,
    onSendVoiceNote,
    attachmentsLocked = false,
    pendingFiles = [],
    onRemovePendingFile,
    photoHd = false,
    onTogglePhotoHd,
    videoPreparation,
    mentionRoster,
    mentionEveryone = false,
    notice,
    nicknameScope = null,
  }: Props = $props();

  /**
   * Height of exactly one empty composer line, DERIVED FROM THE SAME TOKENS AS THE PADDING rather
   * than typed as a number: the line box, plus `.chat-composer-textarea`'s 0.5rem of padding top and
   * bottom.
   *
   * IT IS A VARIABLE AND NOT A `calc`, BECAUSE THE ANSWER DIFFERS BY VIEWPORT AND AN INLINE STYLE
   * CANNOT. `--composer-field-height` is declared beside the padding that produces it, so the floor
   * and the padding cannot disagree.
   *
   * The height comes from the PADDING, never from a floor above the natural height: the placeholder
   * is `absolute inset-0` and positions its text with the same padding, so a floor taller than the
   * content leaves the placeholder off the line the real text sits on. That was the previous defect
   * here and it is the reason this is not simply `min-height: 2.75rem`.
   *
   * IT NO LONGER SIZES THE ROW'S VERTICAL ALIGNMENT (`.chat-composer-panel` moved to
   * `align-items: center` 2026-09-11 - see the comment there for why `flex-end` stopped working
   * once the GIF toggle, a shorter sibling, joined the row); this floor is now only about the
   * placeholder staying on the line the real text sits on.
   */
  const COMPOSER_MIN_HEIGHT = 'var(--composer-field-height)';
  /** Ceiling before the field scrolls instead of growing. Mirrors `.chat-composer-textarea`'s `max-height: 10rem`. */
  const COMPOSER_MAX_HEIGHT_PX = 160;

  let mentionComposer = $state<MentionComposerInput | null>(null);
  let composerFooter = $state<HTMLElement | null>(null);
  /**
   * ONE FILE INPUT PER PICKER THE MENU CAN OPEN, each with the exact `accept` / `capture` that makes
   * the system open THAT picker and no chooser of its own (`attachSources.ts`, where the table and the
   * reason live). `files` is always present: it is the desktop dialog, the iOS browser's single
   * input, and a phone's "every file" entry.
   */
  /** Narrow chat layout - a phone, or a narrow window (`isNarrowChatLayout`). */
  let isMobileViewport = $state(false);
  const pickerInputs: Partial<Record<AttachSource, HTMLInputElement>> = $state({});
  /**
   * The in-app camera is open over the conversation (D-camera, 2026-10-11: no native camera). IN A CHAT
   * IT TAKES PHOTOS ONLY, and a photo goes out as an ORDINARY image message through the same path as a
   * picked one - no new wire format. A video filmed in a chat is the reel message (RC-3..RC-5, not
   * built): docs/wiki/frontend/modules/reels-in-chat.md.
   */
  let cameraOpen = $state(false);

  /** A file offered while attachments are locked is refused and said, never ignored. */
  function refuseOffered(what: string) {
    refuseLockedAttachment(what, appendLog);
  }

  /** Where a picked, dropped or pasted file goes. */
  const takeFiles = $derived(
    attachmentsLocked
      ? (files: File[]) => refuseOffered(`${files.length} offered file(s)`)
      : onFilesSelected
  );
  /** What a drop is told BEFORE it is read further, so a locked composer fetches nothing. */
  const refuseDrop = $derived(
    attachmentsLocked ? () => refuseOffered('a dropped attachment') : undefined
  );

  /** A photo taken with the in-app camera: sent exactly like one picked from the library. */
  function onCameraCapture(file: File) {
    Log.d(
      'ChatComposer',
      `camera ${file.type.startsWith('video/') ? 'reel' : 'photo'} taken (${file.size} bytes)`
    );
    takeFiles?.([file]);
  }
  let isDragOver = $state(false);
  /** The DESKTOP GIF dialog. A phone opens the keyboard-sized panel instead (`surface === 'gif'`). */
  let showGifPicker = $state(false);

  /**
   * IN THE PHONE APPS THE COMPOSER'S ACTIONS ARE ONE "+" THAT GROWS INTO THEM (user, 2026-09-30:
   * "do the same for the composer") - photos, camera, files, GIF, poll, each under the condition its
   * button keeps elsewhere. One button needs no fold, so the chevron and its fold stay the website's,
   * which keeps its classic composer at every width (`usesGlassChrome`).
   */
  const glassChrome = usesGlassChrome();

  // -- The surface: nothing, the menu, or the GIF panel (`composerSurface.ts`) --
  let surface = $state<ComposerSurface>('idle');
  /** The panel's search field has the keyboard up: the panel then rides above it. */
  let gifSearchFocused = $state(false);
  /** The search was opened: the picker is then the WHOLE screen above the keyboard, until it closes. */
  let gifFullscreen = $state(false);
  /** The panel's height, fixed when it opens: the last keyboard measured here, else the first guess. */
  let panelHeight = $state(0);
  /** The history entry that lets Back close the menu or the panel - one for the whole surface. */
  let historyClose: (() => void) | null = null;

  /**
   * THE ONE WAY THE SURFACE CHANGES. The transition is `nextComposerSurface`'s; this applies it and
   * keeps the history entry in step: pushed when a state that Back closes begins, ABANDONED (with
   * its popstate absorbed) when it ends any way but Back - so a pick that opens a modal or a picker
   * never has its own entry popped by ours.
   */
  function dispatchSurface(event: ComposerSurfaceEvent) {
    const prev = surface;
    const next = nextComposerSurface(prev, event);
    if (next === prev) return;
    const why = event.type === 'dismiss' ? `dismiss:${event.reason}` : event.type;
    Log.d('ChatComposer', `surface ${prev} -> ${next} (${why})`);
    if (next === 'gif' && prev !== 'handoff') {
      panelHeight = gifPanelHeight(
        rememberedKeyboardHeight(),
        keyboard.isOpen ? keyboard.viewportHeight + keyboard.keyboardHeight : window.innerHeight
      );
    }
    if (!surfaceReservesPanel(next)) {
      gifSearchFocused = false;
      gifFullscreen = false;
    }
    surface = next;
    const takesBack = surfaceTakesBack(next);
    if (takesBack && !historyClose) {
      const close = () => {
        historyClose = null;
        dispatchSurface({ type: 'dismiss', reason: 'back' });
      };
      historyClose = close;
      pushHistoryOverlay(close);
    } else if (!takesBack && historyClose) {
      const close = historyClose;
      historyClose = null;
      abandonHistoryOverlay(close);
    }
  }

  onDestroy(() => {
    if (historyClose) abandonHistoryOverlay(historyClose);
    historyClose = null;
  });

  const keyboard = $derived(getKeyboardViewport());
  const keyboardOpen = $derived(keyboard.isOpen);
  // A keyboard rising closes the menu and completes a panel's hand-off (see the machine).
  $effect(() => {
    if (keyboardOpen) untrack(() => dispatchSurface({ type: 'keyboardOpened' }));
  });

  /** The room under the composer, in px - what keeps it still between keyboard and panel. */
  const panelSpacer = $derived(
    panelSpacerPx({
      reserved: surfaceReservesPanel(surface),
      panelHeight,
      keyboardOverlap: keyboard.keyboardHeight,
      searchFocused: gifSearchFocused,
    })
  );

  /** Where this composer runs, as far as pickers go - decides the menu's entries. */
  const attachRuntime = $derived(currentAttachRuntime(isMobileViewport));
  const attachSources = $derived(attachSourcesFor(attachRuntime));

  /**
   * Opens one picker. SYNCHRONOUS for an input: a picker opens only inside the tap that asked. The
   * iOS app's library and files go native and arrive asynchronously, through the same upload path.
   */
  function openSource(source: AttachSource) {
    Log.d('ChatComposer', `attach: ${source} (${attachRuntime})`);
    if (opensInAppCamera(source)) {
      cameraOpen = true;
      return;
    }
    if (opensNatively(attachRuntime, source)) {
      const kind = source === 'library' ? 'library' : 'files';
      void pickNatively(kind)
        .then((files) => {
          if (files.length > 0) takeFiles?.(files);
        })
        .catch((error) => {
          console.error(`[ChatComposer] the native ${kind} picker failed: ${String(error)}`);
          showToast(m.chat_attach_picker_failed());
        });
      return;
    }
    const input = pickerInputs[source];
    if (!input) {
      console.error(
        `[ChatComposer] no input mounted for ${source} - the menu offered a dead entry`
      );
      return;
    }
    input.click();
  }

  const SOURCE_ENTRIES: Record<AttachSource, { label: () => string; icon: GlassMenuItem['icon'] }> =
    {
      library: { label: () => m.chat_attach_menu_library(), icon: Images },
      camera: { label: () => m.chat_attach_menu_camera(), icon: Camera },
      files: { label: () => m.chat_attach_menu_files(), icon: FolderOpen },
    };

  /** The picker entries - the website's phone paperclip, and the first ones of the apps' "+". */
  const attachMenuItems = $derived(
    attachSources.map((source): GlassMenuItem => ({
      id: source,
      label: SOURCE_ENTRIES[source].label(),
      icon: SOURCE_ENTRIES[source].icon,
      onSelect: () => {
        dispatchSurface({ type: 'pick', target: 'away' });
        openSource(source);
      },
    }))
  );

  /** Opens the GIF picker: the keyboard-sized panel on a phone, the dialog on a desktop. */
  function openGif() {
    if (isMobileViewport) {
      dispatchSurface({ type: 'pick', target: 'gif' });
      // The panel takes the keyboard's place: the field gives the keyboard up, the panel its room.
      mentionComposer?.getEditorElement()?.blur();
    } else {
      showGifPicker = true;
    }
  }

  /** A GIF was tapped: it is sent at once, with its declared size, and the panel closes. */
  function sendGif(gif: GifResult) {
    Log.d('ChatComposer', `gif sent (${gif.full.width}x${gif.full.height})`);
    // The size of the rendition SENT (`full`), never the tile's preview: a reader draws that file.
    onSendGif?.(withGifSize(gif.full.url, gif.full.width, gif.full.height));
    dispatchSurface({ type: 'sent' });
  }

  const addMenuItems = $derived.by((): GlassMenuItem[] => {
    const items: GlassMenuItem[] = attachmentsLocked ? [] : [...attachMenuItems];
    // ONE camera entry (owner, 2026-11-01): the CanaReels TAB entry of WP-REELS-MENU is gone from this
    // list; the tab stays in the navigation, and "Ouvrir la camera" above is the conversation's way in.
    if (onSendGif) {
      items.push({
        id: 'gif',
        label: m.chat_send_gif_label(),
        icon: ImagePlay,
        onSelect: openGif,
      });
    }
    if (onCreatePoll && !attachmentsLocked) {
      const create = onCreatePoll;
      items.push({
        id: 'poll',
        label: m.chat_create_poll_label(),
        icon: ChartColumn,
        onSelect: () => {
          dispatchSurface({ type: 'pick', target: 'away' });
          create();
        },
      });
    }
    return items;
  });

  /** The web menu's own reports (outside tap, Escape, its button), fed to the machine. */
  function onMenuOpenChange(open: boolean, reason: 'toggle' | 'outside' | 'escape' | 'pick') {
    if (reason === 'pick') return; // the entry's own `onSelect` dispatches the pick
    if (reason === 'toggle') dispatchSurface({ type: 'menuToggle' });
    else if (!open) dispatchSurface({ type: 'dismiss', reason });
  }
  let showEmojiPicker = $state(false);
  /** Anchor for the emoji popover, and the boundary `clickOutside` closes it against. */
  let emojiButtonEl = $state<HTMLElement | null>(null);
  let previewUrls = $state<Record<string, string>>({});
  /** Index into imageEntries of the currently open lightbox, or null when closed. */
  let lightboxIndex = $state<number | null>(null);

  /** Ordered list of pending image entries that have a preview URL, for lightbox navigation. */
  const imageEntries = $derived(
    pendingFiles
      .map((entry, index) => ({ entry, index, key: fileKey(entry.file, index) }))
      .filter(({ entry, key }) => isImageFile(entry.file) && !!previewUrls[key])
  );

  function openLightbox(key: string) {
    const idx = imageEntries.findIndex((e) => e.key === key);
    if (idx !== -1) lightboxIndex = idx;
  }

  function downloadLightboxImage() {
    if (lightboxIndex === null) return;
    const entry = imageEntries[lightboxIndex];
    if (!entry) return;
    const url = previewUrls[entry.key];
    if (!url) return;
    void downloadDecryptedFile(url, entry.entry.file.name);
  }
  const hasMediaRecorder =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia;
  /** The phone apps' composer: one glass "+" and no fold (see `addMenuItems`). */
  const appChrome = $derived(isMobileViewport && glassChrome);
  /** True as soon as the user has typed something: used to free up composer width. */
  const isComposing = $derived(messageText.trim().length > 0);

  /**
   * The user asked for the controls back WHILE a message is being written.
   *
   * Kept separate from `isComposing` rather than folded into it, because the two answer different
   * questions - "is there text" and "did someone ask to see the buttons".
   *
   * **THE REQUEST LASTS UNTIL THE NEXT KEYSTROKE, NOT UNTIL THE MESSAGE IS SENT** (user,
   * 2026-09-09: *"Taper sur le clavier doit TOUJOURS replier joindre, GIF, micro, pas juste au
   * premier caractere"*). The first draft held it for the whole message, on the reasoning that
   * forgetting it per keystroke would lose an explicit request. On a phone that reasoning is
   * backwards: the group is 4 x 52px of a ~358px row, so once it is open the field is back to a
   * third of the bar and stays there for every character after it - which is the crowding the fold
   * exists to remove, restored permanently by one tap. Reaching a button is two taps either way
   * (chevron, then button) and neither involves typing, so clearing the flag on text costs the
   * user nothing and keeps the room.
   */
  let controlsForcedOpen = $state(false);

  /**
   * THE EDGE CONTROLS FOLD AWAY ONCE TYPING STARTS (user, 2026-09-08, citing the reference:
   * *"les icones sur les bords disparaissent quand tu commences a taper pour laisser toute la
   * place"*).
   *
   * Three of the four already did this and the paperclip did not, which is the shape that reads as
   * an oversight rather than a rule. In a community channel the group is paperclip + poll + GIF +
   * voice - 4 x 52px of a ~358px row on a phone - so folding it is most of the width back.
   *
   * It is a FOLD and not a removal: a chevron takes the group's place, and pressing it brings every
   * button back for as long as this message lasts. Hiding a control with no way to reach it would
   * mean clearing a half-written message to attach a file.
   */
  const controlsCollapsed = $derived(isComposing && !controlsForcedOpen);

  /**
   * The other way the request ends: the message goes away without a text CHANGE event.
   *
   * Still load-bearing beside the reset in `handleMessageChange`. The chevron only exists while
   * there is text, so a forced-open flag can outlive its message exactly once - press chevron,
   * attach a file (no keystroke), send - and the parent clears `messageText` as a prop rather than
   * through the editor's `onchange`.
   */
  $effect(() => {
    if (!isComposing && controlsForcedOpen) controlsForcedOpen = false;
  });

  /**
   * A RECORDING TAKES THE WHOLE ROW, so the row has to know one is happening.
   *
   * The user asked for the reference's shape (2026-09-09): *"ca couvre toute la barre de saisie en
   * faisant disparaitre le reste"*. This is that, done by not rendering the other children rather
   * than by covering them - an overlay would have been a stacking context to get wrong, and the
   * user has an open complaint about panels ending up under banners.
   */
  let isVoiceActive = $state(false);

  const isVoiceRecordingSupported = $derived(
    // Show on mobile/coarse-pointer devices AND on Tauri desktop where MediaRecorder is available.
    // Hidden on regular desktop Web browsers to keep the composer uncluttered.
    // Also hidden once the user starts typing so the text area gets the extra width
    // (fewer line wraps → the field grows vertically far less aggressively).
    hasMediaRecorder && (isMobileViewport || isTauriRuntime()) && !controlsCollapsed
  );

  const isEditing = $derived(editingText !== null);

  /** The attachments, GIF, poll and microphone give way while a message is edited or recorded. */
  const actionsHidden = $derived(isVoiceActive || isEditing);

  // SAVE NEEDS A CHANGE: an empty text would erase the message and an identical one says nothing -
  // except on a caption, which an empty text removes while the media stays.
  const isSendDisabled = $derived(
    isEditing
      ? (!messageText.trim() && !editingAllowsEmpty) ||
          messageText.trim() === (editingText ?? '').trim()
      : !messageText.trim() && pendingFiles.length === 0
  );

  // ── Typing signal (throttled) ──────────────────────────────────────────────
  // Emit `start` at most once per 3s while typing, and `stop` after 4s of
  // inactivity (or on send/blur/unmount), so the gateway broadcast stays cheap.
  let typingActive = false;
  let lastTypingSentAt = 0;
  let typingIdleTimer: ReturnType<typeof setTimeout> | null = null;

  function stopTyping() {
    if (typingIdleTimer) {
      clearTimeout(typingIdleTimer);
      typingIdleTimer = null;
    }
    if (typingActive) {
      typingActive = false;
      onTyping?.(false);
    }
  }

  function pingTyping() {
    const now = Date.now();
    if (!typingActive || now - lastTypingSentAt > 3000) {
      typingActive = true;
      lastTypingSentAt = now;
      onTyping?.(true);
    }
    if (typingIdleTimer) clearTimeout(typingIdleTimer);
    typingIdleTimer = setTimeout(stopTyping, 4000);
  }

  function handleMessageChange(value: string) {
    onMessageChange(value);
    // The preview of the draft's first link is fetched now, while the person types, so the send finds it ready.
    notifyComposeText(value, appendLog);
    // Typing re-folds the edge controls, every time - see `controlsForcedOpen`. This is the single
    // funnel for a text change (`MentionComposerInput` fires it only when the text really moved,
    // and never mid-IME-composition), so it is the one place the rule has to hold.
    controlsForcedOpen = false;
    if (value.trim().length > 0) pingTyping();
    else stopTyping();
  }

  /**
   * Splices `emoji` into `messageText` at the caret, through the same funnel a keystroke uses
   * (`handleMessageChange`), then restores focus and the caret just past what was inserted.
   *
   * `MentionComposerInput.value` is a controlled prop: the component's own effect re-renders its
   * contenteditable DOM once `messageText` changes, but it does not know where the caret should
   * land afterwards - only the caller does, since only the caller knows what was inserted and
   * where. `tick()` waits for that re-render before `setSelectionRange` places it.
   *
   * Shift held is the "I'm picking several" gesture: the panel stays open and nothing is added
   * after the emoji, so consecutive picks sit next to each other rather than a space apart. Either
   * way the editor is refocused - a mouse pick should not leave the caret stranded in the panel.
   */
  async function insertEmoji(emoji: string, shiftKey: boolean) {
    const inserted = shiftKey ? emoji : `${emoji} `;
    const range = mentionComposer?.getSelectionRange() ?? {
      start: messageText.length,
      end: messageText.length,
    };
    const next = messageText.slice(0, range.start) + inserted + messageText.slice(range.end);
    handleMessageChange(next);
    await tick();
    const caret = range.start + inserted.length;
    mentionComposer?.setSelectionRange(caret);
    mentionComposer?.focusEditor();
    if (!shiftKey) showEmojiPicker = false;
  }

  onDestroy(stopTyping);

  function toReplyPreview(value: string): string {
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (normalized.length <= 96) return normalized;
    return `${normalized.slice(0, 93)}…`;
  }

  /**
   * The message being answered was deleted for everyone while composing: the strip shows the same
   * placeholder as a thread quote (`isQuoteParentDeleted`), never the stale snapshot.
   */
  const replyParentDeleted = $derived(
    isQuoteParentDeleted(conversationId, replyingTo?.id, undefined)
  );
  $effect(() => {
    if (conversationId && replyingTo?.id) {
      void resolveDeletedQuoteParents(conversationId, [replyingTo.id]);
    }
  });

  let replyPreviewText = $derived.by(() => {
    if (!replyingTo || !replyingTo.content) return '';
    try {
      return toReplyPreview(getPreviewText(parseEnvelope(replyingTo.content)));
    } catch {
      return '';
    }
  });

  /** Set when the message being answered is a GIF: the strip shows the picture, not its address. */
  const replyGifUrl = $derived.by(() => {
    if (!replyingTo?.content) return null;
    const env = parseEnvelope(replyingTo.content);
    return env.kind === 'text' ? gifPreviewUrl(env.text) : null;
  });

  let replySenderDisplayName = $state('');

  $effect(() => {
    if (!replyingTo?.senderId) {
      replySenderDisplayName = '';
      return;
    }

    const senderId = replyingTo.senderId;
    const scope = nicknameScope ?? undefined;
    replySenderDisplayName = getUserDisplayNameSync(senderId, senderId, scope);
    resolveUserDisplayName(senderId).then((resolved) => {
      if (resolved && replyingTo?.senderId === senderId) {
        // Through the scope again: the resolved profile name must not cover a nickname.
        replySenderDisplayName = getUserDisplayNameSync(senderId, resolved, scope);
      }
    });
  });

  /**
   * The ONE send path, for Enter and for the button. An edit is saved by the parent, which puts the
   * draft back as the field's text - so the editor is NOT cleared here, or the clear would reach the
   * parent after the draft and wipe it.
   */
  function submit() {
    mentionComposer?.commitComposition();
    stopTyping();
    if (isEditing) {
      onConfirmEdit?.();
      return;
    }
    onSend();
    mentionComposer?.clearEditor();
    dispatchSurface({ type: 'sent' });
  }

  function handleComposerKeydown(e: KeyboardEvent) {
    // Guard: !e.isComposing prevents this from firing while the IME is selecting a suggestion.
    if (e.key === 'Enter' && !e.isComposing) {
      // On a phone, plain Enter is the same key as Shift+Enter on a keyboard - a newline, never a
      // send - because there is no separate "hold Shift" gesture to reach for (user, 2026-09-16).
      const isNewline = e.shiftKey || isMobileViewport;
      e.preventDefault();
      if (isNewline) {
        // NEVER LEFT TO THE BROWSER'S OWN DEFAULT HANDLING - see `insertNewlineAtCursor`'s
        // docblock: an unprevented plain Enter splits the editor into a new block that the
        // serializer reads back with the line break silently dropped. `Shift+Enter` happens to
        // insert a `<br>` that round-trips instead, but that is an accident of ONE key
        // combination's browser default, not a guarantee - so both go through the same explicit
        // insertion rather than one relying on the other's luck.
        mentionComposer?.insertNewlineAtCursor();
      } else if (!isSendDisabled) {
        submit();
        tick().then(() => mentionComposer?.focusEditor());
      }
    }
    if (e.key === 'Escape') {
      if (isEditing) onCancelEdit?.();
      else if (replyingTo) onCancelReply?.();
    }
  }

  function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    if (files.length > 0 && takeFiles) {
      takeFiles(files);
      input.value = '';
    }
  }

  function fileKey(file: File, index: number): string {
    return `${file.name}-${file.size}-${file.lastModified}-${index}`;
  }

  function isImageFile(file: File): boolean {
    return file.type.startsWith('image/');
  }

  function isPdfFile(file: File): boolean {
    return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  }

  /**
   * Whether an attachment is something to LISTEN to rather than a file to name.
   *
   * The MIME type and not the name: the recorder writes `vocal_<timestamp>`, and a predicate
   * matching that string would be a distinction carried in prose - it would miss an audio file the
   * reader picked from disk, which deserves the same player for the same reason.
   */
  function isAudioFile(file: File): boolean {
    return file.type.startsWith('audio/');
  }

  function handleVoiceRecording(audioBlob: Blob, loudness: MediaLoudness | null) {
    if (!onSendVoiceNote) return;

    const mimeType = audioBlob.type || 'audio/webm';
    const extension = mimeType.includes('mp4')
      ? 'm4a'
      : mimeType.includes('ogg')
        ? 'ogg'
        : mimeType.includes('wav')
          ? 'wav'
          : 'webm';

    const audioFile = new File([audioBlob], `vocal_${Date.now()}.${extension}`, {
      type: mimeType,
    });

    onSendVoiceNote(audioFile, loudness);
  }

  $effect(() => {
    const composer = mentionComposer;
    void messageText;
    tick().then(() => {
      const el = composer?.getEditorElement();
      if (!el) return;
      /*
       * THE COLLAPSED HEIGHT BELONGS TO THE CSS, NOT TO THIS EFFECT. Clearing the inline height
       * first lets `min-height` decide what one empty line is, and the grown height is only written
       * when the content genuinely needs more than that.
       *
       * It used to write a literal `44px` as both the reset and the floor. That number was the
       * field's height under its ORIGINAL padding, and an inline style beats every stylesheet - so
       * when the padding moved to the measured 8px the box stayed pinned at 44 while `min-height`
       * computed a correct 36, and the placeholder (absolutely positioned, padded from the top) sat
       * 4px above the centre line. A hardcoded pixel height in script cannot be kept in agreement
       * with a token in CSS; not writing one is the only form that can.
       */
      el.style.height = '';
      const oneLine = el.getBoundingClientRect().height;
      const needed = Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX);
      if (needed > oneLine) el.style.height = `${needed}px`;
    });
  });

  $effect(() => {
    isMobileViewport = isNarrowChatLayout();
    return onViewportChange(NARROW_CHAT_QUERY, (narrow) => {
      isMobileViewport = narrow;
    });
  });

  $effect(() => {
    if (replyingTo && !isEditing) {
      mentionComposer?.focusEditor();
    }
  });

  // ENTERING AN EDIT puts the caret at the END of the loaded text. The parent loads the message into
  // `messageText` and the input re-renders its DOM from it in its own effect, so focusing at once
  // lands on the empty field (caret far left); `tick()` waits for that render. Keyed on the boolean
  // `isEditing`, a $derived, so it runs once per edit and not once per text change.
  $effect(() => {
    if (!isEditing) return;
    void tick().then(() => {
      const end = untrack(() => messageText.length);
      Log.d('ChatComposer', `edit entered, caret to ${end}`);
      mentionComposer?.focusEditor();
      mentionComposer?.setSelectionRange(end);
    });
  });

  /** The Android file chooser's copy of a large pick is drawn below as one line. */
  onMount(() => {
    watchNativePickCopy();
  });

  /** The emoji picker's first screen is fetched once the composer has painted and the thread is idle, so opening it (here or on a reaction) paints at once. */
  onMount(() => {
    whenIdleAfterPaint(() => {
      void warmEmojiPicker(emojiPickerDataSource(), getPreferredSkinTone(), getRecentEmojis());
    });
  });

  /** Publishes composer stack height for message list padding (--chat-composer-height). */
  onMount(() => {
    const footer = composerFooter;
    if (!footer || typeof document === 'undefined') return;
    return publishComposerHeight(footer);
  });

  $effect(() => {
    const files = pendingFiles;
    untrack(() => {
      const previous = previewUrls;
      const next: Record<string, string> = {};

      files.forEach((entry, index) => {
        const file = entry.file;
        const key = fileKey(file, index);
        if (!isImageFile(file) && !isPdfFile(file) && !isAudioFile(file)) return;
        next[key] = previous[key] ?? URL.createObjectURL(file);
      });

      for (const [key, url] of Object.entries(previous)) {
        if (!next[key]) URL.revokeObjectURL(url);
      }

      previewUrls = next;
    });
  });
</script>

<!--
  The tile shown for an attachment with no usable preview - a non-image, non-PDF file, or a PDF whose
  first page has not rendered (yet, or at all). Declared once and rendered from both branches: it is
  the PdfThumbnail fallback as well as the plain default, and the two drifting apart is exactly how
  one of them ends up looking like a different product.

  IT DOES NOT WRITE THE NAME, and that is the point. The caption strip below the tile always does,
  so this drew it a second time: two boxes 62px wide and 19px apart, overlapping by 7px, one
  wrapping to two lines and the other hiding 70 characters behind an ellipsis. Measured on the
  Mi 9T, 2026-09-09. One name, one place.
-->
{#snippet filePlaceholder()}
  <div
    class="text-text-muted flex h-full w-full flex-col items-center justify-center gap-1.5 bg-black/5 px-2 dark:bg-white/5"
  >
    <FileText size={20} strokeWidth={1.5} />
  </div>
{/snippet}

<!-- Footer Container. It RIDES the keyboard (`data-keyboard-ride="box"`, keyboardRide.ts): on the
     Android overlay the band around it never moves, the footer does (`bottom:
     var(--keyboard-layout-inset-bottom)`), so the footer is the piece whose edge a ride measures. On
     iOS the footer moves with its band, so the reading is the same there. -->
<footer
  data-keyboard-ride="box"
  class={['chat-composer-footer', { 'has-keyboard-panel': surfaceReservesPanel(surface) }]}
  data-keyboard-leaf
  bind:this={composerFooter}
  {@attach fromAction(keyboardMediaTarget, () => ({
    // A message being edited keeps its text only: the keyboard's GIF is refused with a toast.
    surface: isEditing ? 'chat-edit' : 'chat',
    accept: (file) => {
      if (isEditing || !takeFiles) return false;
      takeFiles([file]);
      // Locked: the refusal has its own toast, which the dispatcher must not replace.
      return attachmentsLocked ? 'said' : true;
    },
  }))}
>
  {@render notice?.()}

  <!-- Edit banner: the message being edited, which the field below holds the new text of. -->
  {#if isEditing}
    <div transition:slide={{ duration: 200, axis: 'y' }} class="pointer-events-auto">
      <div
        class="bg-cn-surface relative mx-3 mb-3 flex items-center justify-between overflow-hidden rounded-2xl border border-black/5 p-3 shadow-lg sm:mx-4 md:mx-6 md:p-4 dark:border-white/10"
      >
        <div
          class="bg-accent absolute top-0 bottom-0 left-0 w-1.5 shadow-[0_0_12px_color-mix(in_srgb,var(--accent)_60%,transparent)]"
        ></div>
        <div class="min-w-0 flex-1 pl-1.5">
          <div class="text-accent-text mb-0.5 flex items-center gap-1.5 text-xs font-bold">
            <span class="truncate">{m.chat_editing_message_label()}</span>
          </div>
          <div class="text-text-muted truncate text-xs leading-snug font-medium">
            <EmojiText text={editingText ?? ''} />
          </div>
        </div>
        {#if onCancelEdit}
          <Button
            variant="bare"
            onclick={onCancelEdit}
            class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon ml-2 rounded-full bg-black/5 transition-all outline-none hover:bg-black/10 focus-visible:ring-2 active:scale-95 dark:bg-white/5 dark:hover:bg-white/10"
            aria-label={m.chat_cancel_edit_label()}
          >
            <X size={16} strokeWidth={2.5} />
          </Button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Reply preview strip. -->
  {#if replyingTo}
    <div transition:slide={{ duration: 200, axis: 'y' }} class="pointer-events-auto">
      <div
        class="bg-cn-surface relative mx-3 mb-3 flex items-center justify-between overflow-hidden rounded-2xl border border-black/5 p-3 shadow-lg sm:mx-4 md:mx-6 md:p-4 dark:border-white/10"
      >
        <div
          class="bg-accent absolute top-0 bottom-0 left-0 w-1.5 shadow-[0_0_12px_color-mix(in_srgb,var(--accent)_60%,transparent)]"
        ></div>
        <div class="min-w-0 flex-1 pl-1.5">
          <div class="text-accent-text mb-0.5 flex items-center gap-1.5 text-xs font-bold">
            <span class="truncate">
              {m.chat_reply_to_message({
                replySenderDisplayName: replySenderDisplayName || m.user_unknown_label(),
              })}
            </span>
          </div>
          {#if replyParentDeleted}
            <div
              class="text-text-muted truncate text-xs leading-snug font-medium italic"
              data-testid="reply-strip-deleted"
            >
              {m.msg_quote_deleted()}
            </div>
          {:else if replyGifUrl}
            <ReplyGifThumb
              url={replyGifUrl}
              class="text-text-muted text-xs"
              cornerClass="rounded-lg"
            />
          {:else}
            <div class="text-text-muted truncate text-xs leading-snug font-medium">
              <EmojiText text={replyPreviewText} />
            </div>
          {/if}
        </div>
        {#if onCancelReply}
          <Button
            variant="bare"
            onclick={onCancelReply}
            class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon ml-2 rounded-full bg-black/5 transition-all outline-none hover:bg-black/10 focus-visible:ring-2 active:scale-95 dark:bg-white/5 dark:hover:bg-white/10"
            aria-label={m.chat_cancel_reply_label()}
          >
            <X size={16} strokeWidth={2.5} />
          </Button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- THE PHONE APPS: the side inset of the glass header's pieces (`--chat-side-inset`, owner,
       2026-12-09), so the "+" and Send line up with back and the menu. Elsewhere 4px: the controls'
       own 40px boxes are the margin, as on Messenger. -->
  <div
    class="pointer-events-auto flex flex-col gap-2 {appChrome
      ? 'px-(--chat-side-inset)'
      : 'px-1'} sm:px-4 md:px-6"
  >
    <NativePickProgress />
    <!-- A picked video being re-encoded on the device, before it joins the strip below. -->
    {#if videoPreparation && videoPreparation.fraction !== null}
      <VideoPreparationProgress
        fraction={videoPreparation.fraction}
        oncancel={() => videoPreparation.cancel()}
      />
    {/if}
    <!-- A picked file being copied by the Android app before the page can read it. -->
    {#if pickCopy.reading !== null}
      <p
        class="bg-cn-bg text-cn-dark mb-2 rounded-lg px-3 py-2 text-sm font-semibold"
        aria-live="polite"
        data-testid="pick-copy-progress"
      >
        {pickCopy.reading.percent === null
          ? m.chat_media_reading()
          : m.chat_media_reading_percent({ percent: pickCopy.reading.percent })}
      </p>
    {/if}
    <!-- Pending file attachments. -->
    {#if pendingFiles.length > 0}
      <!--
        IT NEEDS ITS OWN SURFACE, AND IT STILL DOES NOW THAT THE FOOTER HAS ONE.
        `.chat-composer-footer` is `position: absolute` over the message list; it was
        `background: transparent` until 2026-09-18, so this strip drew file tiles and their captions
        straight onto the conversation and read as two layers of text superimposed (reported
        2026-09-09). The footer now paints the thread's own ground (`--chat-thread-ground`), which
        ends that superimposition - but a strip flush with the ground is not a strip, and these tiles
        need to read as a thing being composed rather than as part of the thread. The reply preview
        a few lines above solves exactly that and is copied rather than re-invented: one filled,
        rounded, shadowed panel, inset from the same gutters.

        AND IT IS CAPPED. `flex-wrap` with no ceiling grows a row per two or three files and pushes
        the input bar off the top of a phone, with nothing to scroll - the one part of a composer
        that must never become unreachable. The cap is expressed in `rem` rather than in rows so a
        tall tile and a short one give the same maximum.
      -->
      <div transition:slide={{ duration: 200, axis: 'y' }} class="w-full px-2 sm:px-0">
        <div
          class="bg-cn-surface rounded-2xl border border-black/5 p-3 shadow-lg md:p-4 dark:border-white/10"
        >
          <div class="text-text-muted text-2xs mb-2 px-1 font-bold">
            {m.chat_pending_files_count({ pendingFiles: pendingFiles.length })}
          </div>
          {#if onTogglePhotoHd && pendingFiles.some((entry) => entry.source)}
            <Button
              variant={photoHd ? 'primary' : 'soft'}
              class="mb-2 min-h-11"
              aria-describedby="photo-hd-hint"
              data-testid="photo-hd-toggle"
              role="switch"
              aria-checked={photoHd}
              onclick={() => onTogglePhotoHd(!photoHd)}
            >
              <Sparkles size={12} strokeWidth={2.5} />
              {m.chat_photo_hd_label()}
            </Button>
            <span id="photo-hd-hint" class="sr-only">{m.chat_photo_hd_hint()}</span>
          {/if}
          <!--
          THE ROW'S PADDING IS THE OVERHANG'S ROOM. A scroll container (`overflow-y-auto` forces
          `overflow-x` to clip too) cuts whatever leaves its padding box, and the recording tile's
          remove cross sits half outside the tile (`-top-1.5 -right-1.5`), so it was sliced at the
          top. `pt-2 pr-2` exceeds that 6px overhang; tiles that keep their cross inside are unaffected.
        -->
          <div class="flex max-h-52 flex-wrap gap-3 overflow-y-auto overscroll-contain pt-2 pr-2">
            {#each pendingFiles as entry, index (`${entry.file.name}-${index}`)}
              {const file = $derived(entry.file)}
              {const key = $derived(fileKey(file, index))}
              {const thumbAspect = $derived(
                entry.width && entry.height
                  ? mediaAspectStyle(entry.width, entry.height)
                  : 'aspect-ratio: 1'
              )}
              {const hasThumb = $derived(
                (isImageFile(file) || isPdfFile(file)) && !!previewUrls[key]
              )}
              {const poster = $derived(hasThumb ? null : placeholderDataUrl(entry.placeholder))}
              <!--
              A RECORDING IS NOT A FILE TILE. An 80px square with a document glyph and a generated
              `vocal_<timestamp>` name tells the reader nothing they can act on: they cannot see how
              long it is and cannot hear it before sending. `VoiceMessagePlayer` already answers both
              and is what the message will look like once sent, so the composer shows the same thing
              rather than a second, worse one - and the name is dropped, being a timestamp nobody
              reads. It wants width (`min-w-[200px]`), so it is a sibling of the tile, not inside it.

              THE BRANCH IS CHOSEN ON THE FILE, NOT ON THE URL BEING READY. Gating it on
              `previewUrls[key]` sent the first render down the tile branch, because the object URL
              is created by an effect that runs after it - so a recording appeared for one frame as
              a document glyph captioned `vocal_<timestamp>` and then became a player, with the
              tile's 200ms outro still on screen underneath. A fallback is a signal, never a path:
              the player waits for its own source instead.
            -->
              {#if isAudioFile(file)}
                <div
                  transition:scale={{ duration: 200, start: 0.9 }}
                  class="group/file relative w-full max-w-sm"
                >
                  {#if previewUrls[key]}
                    <VoiceMessagePlayer src={previewUrls[key]} />
                  {/if}
                  {#if onRemovePendingFile}
                    <MediaThumbRemoveButton
                      class="absolute -top-1.5 -right-1.5"
                      label={m.chat_remove_file_label()}
                      title={m.common_remove_label()}
                      onclick={() => onRemovePendingFile(index)}
                    />
                  {/if}
                </div>
              {:else}
                <div
                  transition:scale={{ duration: 200, start: 0.9 }}
                  class="group/file bg-cn-surface relative w-20 overflow-hidden rounded-3xl border border-black/5 shadow-md sm:w-24 dark:border-white/10 {hasThumb
                    ? ''
                    : 'flex min-h-20 flex-col'}"
                  style={hasThumb ? `${thumbAspect}; max-height: 6rem;` : undefined}
                >
                  {#if !hasThumb}
                    <!--
                    A TILE WITHOUT A THUMBNAIL (a video just prepared, a document) GIVES THE CROSS, THE
                    GLYPH AND THE NAME EACH THEIR OWN ROW. The thumbnail tile stacks them on one picture
                    with absolute positions; on a wide video's 80 x 44 box those three landed on top of
                    one another. Here they are in flow, so the tile grows to hold them whatever the
                    name's length (it truncates in its own row). The video's own placeholder, when the
                    entry carries one, is the backdrop.
                    -->
                    {#if poster}
                      <img
                        src={poster}
                        alt=""
                        aria-hidden="true"
                        class="pointer-events-none absolute inset-0 h-full w-full object-cover"
                      />
                      <div class="pointer-events-none absolute inset-0 bg-black/35"></div>
                    {/if}
                    <div class="relative flex justify-end p-1.5">
                      {#if onRemovePendingFile}
                        <MediaThumbRemoveButton
                          class="relative"
                          label={m.chat_remove_file_label()}
                          title={m.common_remove_label()}
                          onclick={() => onRemovePendingFile(index)}
                        />
                      {:else}
                        <span class="h-6"></span>
                      {/if}
                    </div>
                    <div
                      class="relative flex flex-1 items-center justify-center {poster
                        ? 'text-white'
                        : 'text-text-muted'}"
                    >
                      <FileText size={20} strokeWidth={1.5} />
                    </div>
                    <div
                      class="text-2xs relative min-w-0 truncate px-2 pt-1 pb-1.5 font-medium {poster
                        ? 'text-white drop-shadow-md'
                        : 'text-text-main'}"
                      title={file.name}
                    >
                      {file.name}
                    </div>
                  {:else if isImageFile(file) && previewUrls[key]}
                    <Button
                      variant="bare"
                      type="button"
                      class="block h-full w-full cursor-zoom-in border-0 p-0"
                      aria-label={m.chat_enlarge_preview_label()}
                      onclick={(e) => {
                        e.stopPropagation();
                        openLightbox(key);
                      }}
                      onpointerdown={(e) => e.stopPropagation()}
                    >
                      <img
                        src={previewUrls[key]}
                        alt={file.name}
                        class="h-full w-full object-cover"
                      />
                    </Button>
                  {:else if isPdfFile(file) && previewUrls[key]}
                    <!--
                  RASTERISED BY pdf.js, never embedded. This was an `<embed type="application/pdf">`
                  handing the blob to the browser's native plugin, which the site's own CSP forbids
                  (`object-src 'none'`) - so it was blocked for every user, on every browser, and the
                  preview it was supposed to draw was an empty white box. It is the one place that
                  was never migrated to the canvas path every other PDF surface uses.
                -->
                    <PdfThumbnail
                      url={previewUrls[key]}
                      maxWidth={160}
                      imgClass="w-full h-full object-cover object-top"
                    >
                      {#snippet fallback()}
                        {@render filePlaceholder()}
                      {/snippet}
                    </PdfThumbnail>
                  {/if}

                  <!-- Gradient overlay and file name. -->
                  {#if hasThumb}
                    <div
                      class="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2 pt-4 pb-1.5"
                    >
                      <div
                        class="text-2xs sm:text-2xs truncate font-medium text-white drop-shadow-md"
                        title={file.name}
                      >
                        {file.name}
                      </div>
                    </div>
                  {/if}

                  <!-- Remove button. -->
                  {#if hasThumb && onRemovePendingFile}
                    <MediaThumbRemoveButton
                      class="absolute top-1.5 right-1.5 focus-visible:opacity-100 sm:opacity-0 sm:group-hover/file:opacity-100"
                      label={m.chat_remove_file_label()}
                      title={m.common_remove_label()}
                      onclick={() => onRemovePendingFile(index)}
                    />
                  {/if}
                </div>
              {/if}
            {/each}
          </div>
        </div>
      </div>
    {/if}

    {#if attachmentsLocked}
      <p class="text-text-muted px-2 text-xs" role="note" data-attach-locked-hint>
        {m.chat_attach_available_soon()}
      </p>
    {/if}

    <!-- Main input bar. -->
    <div
      role="group"
      aria-label={m.chat_composer_group_label()}
      class="chat-composer-panel {isDragOver ? 'is-dragover' : ''}"
      {@attach fromAction(composerDropZone, () => ({
        onFiles: takeFiles,
        refuseFiles: refuseDrop,
        onActiveChange: (v) => (isDragOver = v),
        disabled: isMobileViewport,
      }))}
    >
      <!-- Drag-and-drop badge overlay. -->
      {#if isDragOver}
        <div
          transition:fade={{ duration: 150 }}
          class="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 -translate-y-16"
        >
          <span
            class="text-on-accent bg-accent shadow-accent/20 flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-bold whitespace-nowrap shadow-xl"
          >
            <CloudUpload size={18} strokeWidth={2.5} />
            {m.chat_drag_files_badge()}
          </span>
        </div>
      {/if}

      <!-- The chevron that brings the folded group back. Takes the group's place, never adds to it. -->
      {#if !appChrome && controlsCollapsed && !actionsHidden}
        <div class="shrink-0">
          <Button
            variant="bare"
            type="button"
            onclick={() => (controlsForcedOpen = true)}
            title={m.chat_show_composer_actions_title()}
            aria-label={m.chat_show_composer_actions_title()}
            aria-expanded="false"
            class="ui-icon-button chat-composer-icon-button chat-composer-chevron"
          >
            <ChevronRight size={20} strokeWidth={2.5} />
          </Button>
        </div>
      {/if}

      <!-- The phone apps' "+": every action, growing out of one glass button (see `addMenuItems`). -->
      {#if appChrome && !actionsHidden}
        <!-- On iOS a native glass "+" is drawn at this box (`nativeGlassPiece`). -->
        <span
          class="inline-flex shrink-0"
          {@attach fromAction(nativeGlassPiece, () => ({
            id: 'chat-add',
            label: m.chat_composer_add_label(),
            icon: Plus,
            items: addMenuItems,
          }))}
        >
          <GlassMenuButton
            icon={Plus}
            label={m.chat_composer_add_label()}
            items={addMenuItems}
            open={surface === 'menu'}
            onOpenChange={onMenuOpenChange}
            keepsFocus={menuPressKeepsFocus(keyboardOpen)}
          />
        </span>
      {/if}

      <!-- The website's paperclip. An Android browser gets Canari's menu (`attachMenuItems`); an iOS
           browser gets NO menu of ours - its one input opens WebKit's own sheet (library, camera,
           files), which IS the menu there, so there is never a second one (`attachSources.ts`). The
           input sits INSIDE the label so the sheet anchors to the paperclip and the tap is the
           input's own. A desktop gets the file dialog directly, below. -->
      {#if attachmentsLocked && !appChrome && !controlsCollapsed && !actionsHidden}
        <div class="shrink-0">
          <Button
            variant="bare"
            disabled
            title={m.chat_attach_available_soon()}
            aria-label={m.chat_attach_file_label()}
            class="ui-icon-button chat-composer-icon-button is-disabled"
            data-attach-locked="files"
          >
            <Paperclip size={20} strokeWidth={2} />
          </Button>
        </div>
      {/if}
      {#if
        !attachmentsLocked && !appChrome && isMobileViewport && !controlsCollapsed && !actionsHidden
      }
        {#if attachSources.length > 0}
          <GlassMenuButton
            variant="plain"
            icon={Paperclip}
            label={m.chat_attach_file_label()}
            items={attachMenuItems}
            open={surface === 'menu'}
            onOpenChange={onMenuOpenChange}
            keepsFocus={menuPressKeepsFocus(keyboardOpen)}
          />
        {:else}
          <label class="ui-icon-button chat-composer-icon-button relative shrink-0 cursor-pointer">
            <Paperclip size={20} strokeWidth={2} />
            <input
              type="file"
              multiple
              accept={ALL_FILES_ACCEPT}
              aria-label={m.chat_attach_file_label()}
              class="sr-only"
              onchange={handleFileChange}
            />
          </label>
        {/if}
      {/if}
      {#if !attachmentsLocked && !isMobileViewport && !controlsCollapsed && !actionsHidden}
        <div class="shrink-0">
          <Button
            variant="bare"
            onclick={() => openSource('files')}
            title={m.chat_attach_file_title()}
            aria-label={m.chat_attach_file_label()}
            class="ui-icon-button chat-composer-icon-button"
          >
            <Paperclip size={20} strokeWidth={2} />
          </Button>
        </div>
      {/if}

      <!-- Poll button (communities only: parent provides onCreatePoll). -->
      {#if !appChrome && onCreatePoll && !controlsCollapsed && !actionsHidden}
        <div class="shrink-0">
          <Button
            variant="bare"
            type="button"
            onclick={() => onCreatePoll()}
            disabled={attachmentsLocked}
            title={m.chat_create_poll_label()}
            aria-label={m.chat_create_poll_label()}
            class="ui-icon-button chat-composer-icon-button"
          >
            <ChartColumn size={20} strokeWidth={2} />
          </Button>
        </div>
      {/if}

      <!-- GIF button. Whether the estate has a provider key is the server's to say: the grid shows it. -->
      {#if !appChrome && onSendGif && !controlsCollapsed && !actionsHidden}
        <div class="shrink-0">
          <Button
            variant="bare"
            type="button"
            onclick={openGif}
            title={m.chat_send_gif_label()}
            aria-label={m.chat_send_gif_label()}
            class="ui-icon-button chat-composer-icon-button text-2xs font-bold tracking-tight"
          >
            GIF
          </Button>
        </div>
      {/if}

      <!-- Voice recorder (mobile and the desktop shell). Its own root owns its width, so there is
           no wrapper here: `shrink-0` while idle, `flex-1` once it has taken the row. The second
           half of the condition keeps it mounted through a recording that outlives the microphone
           button's own visibility rule. -->
      {#if attachmentsLocked && isVoiceRecordingSupported && !isEditing}
        <Button
          variant="bare"
          disabled
          title={m.chat_attach_available_soon()}
          aria-label={m.chat_record_voice_message_label()}
          class="ui-icon-button chat-composer-icon-button is-disabled shrink-0"
          data-attach-locked="voice"
        >
          <Mic size={20} strokeWidth={2} />
        </Button>
      {:else if (isVoiceRecordingSupported && !isEditing) || isVoiceActive}
        <VoiceRecorder
          onRecordingComplete={handleVoiceRecording}
          onActiveChange={(active) => (isVoiceActive = active)}
        />
      {/if}

      <!-- One input per picker the menu can open (`pickerInputs`); `files` always. -->
      {#each
        (attachSources.includes('files')
          ? attachSources
          : [...attachSources, 'files' as const]
        ).filter((s) => !opensInAppCamera(s)) as source (source)
      }
        <input
          bind:this={pickerInputs[source]}
          type="file"
          multiple
          accept={acceptFor(source as 'library' | 'files')}
          data-attach-source={source}
          class="hidden"
          onchange={handleFileChange}
        />
      {/each}

      {#if cameraOpen}
        <LazyOverlay name="camera" load={loadCameraOverlay} onClose={() => (cameraOpen = false)}>
          {#snippet children(Camera)}
            <Camera
              destination="chat"
              chatFilms={chatReelAllowed(!reelMessages)}
              chatTarget={chatReelAllowed(!reelMessages) ? cameraTarget : null}
              oncapture={onCameraCapture}
              onclose={() => (cameraOpen = false)}
            />
          {/snippet}
        </LazyOverlay>
      {/if}

      <!-- Auto-expanding text field. Absent during a recording: see `isVoiceActive`. -->
      {#if !isVoiceActive}
        <MentionComposerInput
          bind:this={mentionComposer}
          value={messageText}
          {mentionRoster}
          {mentionEveryone}
          mentionScope={conversationId}
          onchange={handleMessageChange}
          class="min-w-0 flex-1"
          editorClass="chat-composer-textarea"
          placeholder={isEditing ? m.msg_edit_placeholder() : m.chat_message_placeholder()}
          minHeight={COMPOSER_MIN_HEIGHT}
          onfocus={() => {
            onFocusChange?.(true);
            dispatchSurface({ type: 'textFocused' });
          }}
          onblur={() => {
            onFocusChange?.(false);
            stopTyping();
            dispatchSurface({ type: 'textBlurred' });
          }}
          onkeydown={handleComposerKeydown}
          onmedia={takeFiles}
          refuseMedia={refuseDrop}
        />

        <!-- Emoji picker button - desktop only: a phone keyboard already has its own emoji panel,
             and a coarse-pointer device is read the same way (see `isMobileViewport`). At the
             right end of the text field rather than with the other controls, and NEVER behind
             `controlsCollapsed`: an emoji is something a member reaches for mid-message, unlike
             attaching a file or opening a poll. `shrink-0` matters here specifically - this is the
             one icon button that sits beside a `flex-1` element that is actively growing. -->
        {#if !isMobileViewport}
          <div
            class="shrink-0"
            bind:this={emojiButtonEl}
            {@attach fromAction(clickOutside, () => ({
              enabled: showEmojiPicker,
              callback: () => (showEmojiPicker = false),
            }))}
          >
            <Button
              variant="bare"
              type="button"
              onclick={() => (showEmojiPicker = !showEmojiPicker)}
              title={m.chat_emoji_picker_label()}
              aria-label={m.chat_emoji_picker_label()}
              class="ui-icon-button chat-composer-icon-button chat-composer-emoji-button"
            >
              <SmilePlus size={20} strokeWidth={2} />
            </Button>

            <!--
              Rendered HERE, inside the same element `clickOutside` is bound to, even though
              `{@attach fromAction(portal)}` moves its actual panel to `document.body`: `containsThroughPortals`
              recognises a portalled node as "inside" its ORIGIN parent - where it was written
              before the move - not wherever it happens to sit in the template. Rendering the
              picker as a distant sibling (e.g. beside `GifPickerModal`, further down this file)
              would give it an origin outside this div, and every click on the picker's own
              contents - its search box, its category tabs, an emoji - would then read as
              "outside" and close the panel a frame before `onSelect` could act on it.
            -->
            <ComposerEmojiPicker
              open={showEmojiPicker}
              anchor={emojiButtonEl}
              onSelect={(emoji, shiftKey) => void insertEmoji(emoji, shiftKey)}
            />
          </div>
        {/if}

        <!-- Dynamic send button. -->
        <div class="shrink-0">
          <Button
            variant="bare"
            onmousedown={(e) => e.preventDefault()}
            onclick={submit}
            disabled={isSendDisabled}
            aria-label={isEditing ? m.common_save_button() : m.chat_send_message_label()}
            class="ui-icon-button chat-composer-send-button {isSendDisabled ? 'is-disabled' : ''}"
          >
            {#if isEditing}
              <Check size={18} strokeWidth={2.75} />
            {:else}
              <!-- Slight icon offset for optical centering. -->
              <Send size={18} strokeWidth={2.5} class={isSendDisabled ? '' : 'mt-0.5 ml-0.5'} />
            {/if}
          </Button>
        </div>
      {/if}
    </div>
  </div>

  <!-- The GIF panel, in the keyboard's place: last in the footer, so the composer sits on it. -->
  {#if surfaceReservesPanel(surface)}
    <ComposerGifPanel
      active={surface === 'gif'}
      spacerPx={panelSpacer}
      contentPx={panelHeight}
      fullscreen={gifFullscreen && surface === 'gif'}
      onClose={() => dispatchSurface({ type: 'dismiss', reason: 'close' })}
      onPick={sendGif}
      onSearchFocusChange={(focused) => {
        gifSearchFocused = focused;
        if (focused) gifFullscreen = true;
      }}
      onKeyboard={() => mentionComposer?.focusEditor()}
    />
  {/if}
</footer>

{#if lightboxIndex !== null && imageEntries[lightboxIndex]}
  {const currentEntry = $derived(imageEntries[lightboxIndex])}
  <MediaLightbox
    open={true}
    onClose={() => (lightboxIndex = null)}
    title={currentEntry.entry.file.name}
    info={{ fileName: currentEntry.entry.file.name, sizeBytes: currentEntry.entry.file.size }}
    onDownload={downloadLightboxImage}
    showPrev={lightboxIndex > 0}
    showNext={lightboxIndex < imageEntries.length - 1}
    onPrev={() => (lightboxIndex = (lightboxIndex ?? 1) - 1)}
    onNext={() => (lightboxIndex = (lightboxIndex ?? 0) + 1)}
    dotCount={imageEntries.length > 1 ? imageEntries.length : 0}
    dotIndex={lightboxIndex}
    onDotSelect={(i) => (lightboxIndex = i)}
  >
    <img
      src={previewUrls[currentEntry.key]}
      alt={currentEntry.entry.file.name}
      class="max-h-full max-w-full object-contain select-none"
    />
  </MediaLightbox>
{/if}

{#if onSendGif}
  <GifPickerModal open={showGifPicker} onClose={() => (showGifPicker = false)} onSelect={sendGif} />
{/if}
