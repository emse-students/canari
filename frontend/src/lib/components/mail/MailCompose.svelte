<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * WRITING A MAIL (mockup "Nouveau message"): a new one, a reply, a reply to all, a forward - each
   * opened from `mailCompose.ts`'s prefilled message.
   *
   * The field holds ONLY what the reader writes. A reply's or a forward's quoted original sits below it,
   * collapsed behind a "..." toggle, and is joined to the text on send and on save exactly as
   * `mailCompose.ts` built it (`> ` lines): the text half is unchanged. The body is MARKDOWN (`mailMarkdown.ts`): the text half is the
   * source as typed, and an HTML half (rendered, with the quote in Gmail's block and the chosen typeface,
   * `composeSent`) is added ONLY when the reader formatted or picked a font - else the mail is plain text
   * only, as before. An HTML half built when the composer opened would no longer say what the text says. A file is
   * uploaded as it is attached (`MailApi.upload`) and sent by its upload id. "Envoyer" sends ONCE -
   * the message carries its own `suid`, so a second press or a resend cannot send it twice - and goes
   * through the outbox (`mailOutbox.svelte.ts`): with the password remembered, a send the network
   * stopped is kept sealed on the device and leaves later, and the composer closes saying so. Closing a
   * composer with something written saves it as a draft (`SaveDraft`) instead of losing it.
   *
   * WHAT IS TYPED IS ALSO KEPT ON THE DEVICE, sealed (`mailLocalDraft.ts`, owner 2026-11-30: whatever
   * can be done offline must be doable offline): a lost network, a failed send or an app kill leaves
   * the text, and the next open of the same composer puts it back. The copy is erased the moment the
   * server holds the message (sent, or saved as a draft).
   */
  import {
    Bold,
    ChevronDown,
    Code,
    Download,
    Ellipsis,
    Eye,
    Italic,
    Link as LinkIcon,
    List,
    Paperclip,
    Pencil,
    Quote,
    Send,
    Type,
    X,
  } from '@lucide/svelte';
  import DropOverlay from '$lib/components/shared/DropOverlay.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { attachmentViewKind, displayNameOf } from '$lib/mail/mailFormat';
  import { getInitials } from '$lib/utils/avatar';
  import MailRecipientField from './MailRecipientField.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { FileToUpload, MailApi } from '$lib/mail/mailApi';
  import {
    bodyWithoutQuote,
    composeDirty,
    composeSent,
    joinQuote,
    emptyMessage,
    quoteForDisplay,
    splitQuote,
  } from '$lib/mail/mailCompose';
  import { classifyMailFailure, type MailErrorKind } from '$lib/mail/mailErrors';
  import { mailErrorText, mailSendQueuedText } from '$lib/mail/mailErrorText';
  import type { SendOutcome } from '$lib/mail/mailOutbox.svelte';
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import MenuList from '$lib/components/ui/MenuList.svelte';
  import { OverflowMenuState } from '$lib/components/ui/overflowMenuState.svelte';
  import type { MenuListSection } from '$lib/components/ui/menuList';
  import { currentMailClient } from '$lib/mail/mailClient.svelte';
  import {
    asMailFont,
    DEFAULT_MAIL_FONT,
    MAIL_FONTS,
    mailEditorFontStack,
    mailFontPicked,
    readMailFont,
    writeMailFont,
  } from '$lib/mail/mailFont';
  import { applyMailFormat, type MailFormat } from '$lib/mail/mailFormatBar';
  import { renderMailMarkdown } from '$lib/mail/mailMarkdown';
  import { OWN_DRAFT } from '$lib/mail/mailTypes';
  import type {
    MailAddress,
    MailFont,
    OutgoingMessage,
    UploadedAttachment,
    AttachmentRef,
  } from '$lib/mail/mailTypes';
  import { formatFileSize } from '$lib/utils/fileSize';
  import MailAttachmentViewer from './MailAttachmentViewer.svelte';
  import MailChipThumb from './MailChipThumb.svelte';
  import { AttachmentViewer, attachmentBlob } from '$lib/mail/mailAttachmentView.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import { Log } from '$lib/utils/Log';
  import { onDestroy, onMount, tick } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { DraftAutosave, type DraftAutosaveState } from '$lib/mail/mailDraftAutosave';
  import {
    localDraftOf,
    mailDraftSlot,
    RESUMED_KIND,
    keptCopyIsCurrent,
    moveKeptCopy,
    type MailDraftStore,
    type MailLocalDraft,
  } from '$lib/mail/mailLocalDraft';

  interface Props {
    api: Pick<MailApi, 'saveDraft' | 'upload' | 'directory' | 'message' | 'download'>;
    /**
     * Sends the message through the outbox (`MailOutbox.send`): `sent`, `queued` while owed, or
     * `uncertain` (held by the outbox, which shows it); a refusal throws and keeps the composer open.
     */
    send: (message: OutgoingMessage) => Promise<SendOutcome>;
    /** The message the composer opens with. */
    initial: OutgoingMessage;
    /**
     * The kept mails of this mailbox (sealed, `mailLocalDraft.ts`); none: nothing is kept. Already
     * bound to the account, its key and the mailbox - the composer never sees the key.
     */
    drafts?: MailDraftStore | null;
    /** How the composer was opened (`new`, `reply`, `reply_all`, `forward`): part of its draft's slot. */
    kind?: string;
    /**
     * Keeps the device copy even for a PREFILLED new message: a refused send taken back from the
     * outbox is the reader's own text, not a `mailto:` link.
     */
    keep?: boolean;
    /**
     * A composer opened on a draft of the server (`kind` `draft`): the date of that draft. The device copy
     * records it, and a copy based on another date is older than the server's draft and is not restored.
     */
    basedDate?: number | null;
    /**
     * The files of the draft being reopened (`kind` `draft`): each is downloaded once when the composer
     * opens and becomes a chip with its bytes, so every file can be removed and sent again.
     */
    keptFiles?: AttachmentRef[];
    /** The server holds the message now (sent, owed by the outbox, or saved as a draft). */
    onSettled?: () => void;
    /** The account's address, the From of what is sent. It is NOT shown while it is the only one. */
    from: string;
    /**
     * Every identity the account can send as. With none or one (today: always), the composer has no
     * "De" row at all (owner, 2026-12-10); with more, the row returns as chips drawn like the
     * recipients, and a pick is reported through `onFromChange`.
     */
    senders?: MailAddress[];
    /** The identity picked in the "De" chips (only reachable with more than one). */
    onFromChange?: (address: string) => void;
    /** The composer's title ("Nouveau message", "Répondre", "Transférer"). */
    title: string;
    onClose: () => void;
    /**
     * The message left the composer. An `undoable` outcome is announced by the screen (its "Annuler"
     * needs the outbox and the composer's host); every other outcome is announced here.
     */
    onSent: (outcome: SendOutcome) => void;
    /** The mailbox is known unreachable (shown from the device copy): no directory lookups. */
    unreachable?: boolean;
  }

  let {
    api,
    send: sendMessage,
    initial,
    drafts = null,
    kind = 'new',
    keep = false,
    basedDate = null,
    keptFiles = [],
    from,
    senders = [],
    onFromChange,
    title,
    unreachable = false,
    onClose,
    onSent,
    onSettled,
  }: Props = $props();

  // The composer works on its own copy; `initial` is only where it starts.
  // svelte-ignore state_referenced_locally
  const initialSplit = splitQuote(initial);
  /** What the composer opened with, as the reader sees it: the quote is not in the field. */
  // svelte-ignore state_referenced_locally
  /**
   * The files of a reopened draft, as chips from the very read that opened it: no download. Their bytes
   * are fetched only when a rebuild needs them ({@link soundOutgoing}); until then the saved parts are kept.
   */
  // svelte-ignore state_referenced_locally
  const keptChips: UploadedAttachment[] = keptFiles.map((ref) => ({
    uploadId: `kept:${ref.part}`,
    filename: ref.filename,
    contentType: ref.contentType,
    size: ref.size,
  }));
  // svelte-ignore state_referenced_locally
  const base: OutgoingMessage = {
    ...initial,
    text: initialSplit.body,
    attachments: [...initial.attachments, ...keptChips],
  };
  /** The mailbox's account: where the typeface choice is kept (none while no client is open). */
  const accountId = currentMailClient()?.userId ?? null;
  let draft = $state<OutgoingMessage>({
    ...base,
    // svelte-ignore state_referenced_locally
    // A resumed draft keeps the typeface it was written in (`draftMessage`), whatever the account picked since.
    font: initial.font ?? (accountId ? readMailFont(accountId) : DEFAULT_MAIL_FONT),
  });
  /** Whether the reader chose a font: an untouched default sends none (`mailFont.ts`). */
  // svelte-ignore state_referenced_locally
  let fontPicked = $state(
    // A resumed draft was written with a typeface (or none): it is sent as it was read.
    initial.font !== undefined || (accountId ? mailFontPicked(accountId) : false)
  );
  /** The quoted original (text, `> ` lines), shown below the field and joined to it on send. */
  let quote = $state(initialSplit.quote);
  let quoteOpen = $state(false);
  let bodyEl = $state<HTMLTextAreaElement | null>(null);
  // svelte-ignore state_referenced_locally
  let showCopies = $state(initial.cc.length > 0 || initial.bcc.length > 0);
  /**
   * The uploads in flight, keyed by `id`: a `$state` array hands its items back as PROXIES, so an
   * identity test against the object that was pushed never matches (the chip of a failed or a
   * finished upload would stay forever, and "Envoyer" disabled with it).
   */
  let uploading = $state<{ id: number; name: string; size: number; sent: number }[]>([]);
  let nextUploadId = 0;
  /**
   * One controller per upload in flight: cancelling aborts the request itself (the connection it
   * rides is closed, the rest of a large file is never sent), and closing the composer aborts all.
   * An entry lives exactly as long as its upload, so none can leak.
   */
  const uploadAborts = new SvelteMap<number, AbortController>();
  /** Set when the composer is gone: the files still queued are not started. */
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    if (uploadAborts.size > 0)
      Log.d('MAIL-UI', `composer closed: ${uploadAborts.size} upload(s) aborted`);
    for (const abort of uploadAborts.values()) abort.abort();
  });
  let sending = $state(false);
  /** A close is saving the draft: another close waits on it instead of saving a second one. */
  let closing = false;
  let failure = $state<MailErrorKind | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);

  const recipientCount = $derived(draft.to.length + draft.cc.length + draft.bcc.length);
  const dirty = $derived(composeDirty(draft, base));
  const quoteView = $derived(
    quote ? quoteForDisplay(quote, initial.origin?.kind === 'forward' ? 'forward' : 'reply') : null
  );

  /** The formatting bar's buttons, in order (`mailFormatBar.ts` makes each edit). */
  const FORMAT_BUTTONS: { kind: MailFormat; icon: typeof Bold; label: () => string }[] = [
    { kind: 'bold', icon: Bold, label: () => m.mail_compose_format_bold() },
    { kind: 'italic', icon: Italic, label: () => m.mail_compose_format_italic() },
    { kind: 'list', icon: List, label: () => m.mail_compose_format_list() },
    { kind: 'link', icon: LinkIcon, label: () => m.mail_compose_format_link() },
    { kind: 'quote', icon: Quote, label: () => m.mail_compose_format_quote() },
    { kind: 'code', icon: Code, label: () => m.mail_compose_format_code() },
  ];
  const FONT_LABELS: Record<MailFont, () => string> = {
    default: () => m.mail_compose_font_default(),
    canari: () => m.mail_compose_font_canari(),
    sans: () => m.mail_compose_font_sans(),
    serif: () => m.mail_compose_font_serif(),
    mono: () => m.mail_compose_font_mono(),
  };
  const fontOptions = $derived(MAIL_FONTS.map((value) => ({ value, label: FONT_LABELS[value]() })));
  /** The typeface menu of the format bar: one icon button, the options in the app's own popover. */
  const fontMenu = new OverflowMenuState();
  const fontSections = $derived<MenuListSection[]>([
    {
      items: fontOptions.map((option) => ({
        key: option.value,
        label: option.label,
        selected: option.value === (draft.font ?? DEFAULT_MAIL_FONT),
      })),
    },
  ]);
  /** Shows Cc and Cci and puts the caret in Cc: the chevron that was tapped is gone, focus must not fall to the body. */
  async function openCopies(): Promise<void> {
    Log.d('MAIL-UI', 'copy fields opened');
    showCopies = true;
    await tick();
    document.getElementById('mail-cc')?.focus();
  }
  function pickFont(value: string): void {
    fontMenu.close();
    chooseFont(value);
  }
  /** Showing the typed markdown as it will be sent, instead of the field. */
  let previewing = $state(false);
  const previewHtml = $derived(previewing ? renderMailMarkdown(draft.text) : '');

  /**
   * The preview draws live anchors of the typed markdown, and a click on one would navigate the
   * webview away from the composer (and the unsent mail). Nothing in a preview is followed.
   */
  function blockPreviewNavigation(event: MouseEvent): void {
    if (!(event.target as Element | null)?.closest('a')) return;
    Log.d('MAIL-COMPOSE', 'a click on a link of the preview was not followed');
    event.preventDefault();
  }

  /** Attaches {@link blockPreviewNavigation} to the preview (a listener, so no a11y role is faked). */
  function followNoLink(el: HTMLElement): () => void {
    el.addEventListener('click', blockPreviewNavigation);
    return () => el.removeEventListener('click', blockPreviewNavigation);
  }

  /** The identity the "De" chips show as picked; the account's own address until one is chosen. */
  // svelte-ignore state_referenced_locally
  let chosenFrom = $state(from);
  function chooseFrom(address: string): void {
    Log.d('MAIL-COMPOSE', 'sending identity picked in the De chips');
    chosenFrom = address;
    onFromChange?.(address);
  }

  /** Applies a formatting button to the selection of the body field, then restores the selection. */
  function format(kind: MailFormat): void {
    const field = bodyEl;
    if (!field) return;
    Log.d('MAIL-UI', `composer format applied: ${kind}`);
    const edit = applyMailFormat(draft.text, field.selectionStart, field.selectionEnd, kind);
    draft.text = edit.text;
    void tick().then(() => {
      field.focus();
      field.setSelectionRange(edit.start, edit.end);
    });
  }

  /** Chooses the typeface of this message and keeps the choice for the account on this device. */
  function chooseFont(value: string): void {
    const font = asMailFont(value) ?? 'default';
    Log.d('MAIL-UI', `composer typeface chosen: ${font}`);
    draft.font = font;
    fontPicked = true;
    if (accountId) writeMailFont(accountId, font);
  }

  /** The field grows with its text: the dialog scrolls as ONE surface, never the field alone. */
  $effect(() => {
    void draft.text;
    const el = bodyEl;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // A resize, a rotation or a font that loads re-wraps the text: measure again when the WIDTH changes.
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      Log.d('MAIL-UI', 'composer body re-measured after a width change');
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  // --- The device copy of what is typed (sealed, `mailLocalDraft.ts`) ---
  /**
   * Whether this composer owns a slot of the kept mails. A reply or a forward does (its slot names its
   * kind and the mail it answers); a NEW message does when it opened blank. A `mailto:` link opens a
   * new message PREFILLED: it neither restores nor overwrites the blank composer's kept draft.
   */
  // svelte-ignore state_referenced_locally
  const keepable =
    !!drafts && (keep || initial.origin !== null || !composeDirty(initial, emptyMessage()));
  // svelte-ignore state_referenced_locally
  let localSlot = mailDraftSlot(kind, initial);
  /** The server draft's date the copy is based on; `null` once this composer saved the draft itself. */
  // svelte-ignore state_referenced_locally
  let copyBase: number | null = basedDate;
  /** The open has looked for a kept copy: before that nothing is written, nothing is cleared. */
  let localChecked = $state(false);
  /** The server holds the message (sent, or saved as a draft): the device copy is over. */
  let localSettled = false;

  onMount(() => {
    void (async () => {
      if (keepable) {
        const kept = await drafts!.load(localSlot);
        // A resumed draft opens already holding the server's text: the kept copy is NEWER (it is cleared
        // once the server saves), so it wins there too - unless the server's draft moved on since
        // (another device saved it): then the copy is the OLDER text and the server's stays, said aloud.
        const resumed = kind === RESUMED_KIND;
        if (
          kept &&
          resumed &&
          !keptCopyIsCurrent(kept, { draftId: draft.draftId, date: basedDate })
        ) {
          Log.w(
            'MAIL-UI',
            'the kept copy is based on an older server draft - the server text is opened, the copy dropped'
          );
          drafts!.clear(localSlot);
          showToast(m.mail_draft_server_newer(), 'info');
        } else if (kept && (resumed || !composeDirty(draft, base))) {
          Log.d('MAIL-UI', 'composer restored from the copy kept on this device');
          const split = bodyWithoutQuote(kept.text, quote);
          Log.d('MAIL-UI', `kept copy restored, quote ${split.quote ? 'kept' : 'dropped'}`);
          quote = split.quote;
          draft = { ...draft, ...kept, text: split.body, html: null };
          showCopies = showCopies || kept.cc.length > 0 || kept.bcc.length > 0;
          showToast(m.mail_local_draft_restored(), 'info');
        }
      }
      localChecked = true;
    })();
  });

  /**
   * The device copy's writes, ONE QUEUE, in order. A write carries the slot and the base it was typed
   * under (captured when it is queued, never read when it runs), and the move of {@link adoptSavedId} is
   * an item of the same queue: it runs after every write already queued for the old slot and before every
   * one queued for the new, so no write lands on a slot the move already cleared and none carries the old
   * base into the new slot.
   */
  type LocalOp =
    | { kind: 'write'; slot: string; value: MailLocalDraft }
    | { kind: 'move'; from: string; to: string; savedId: string; done: () => void };
  let localQueue: LocalOp[] = [];
  let localRunning = false;

  /** Seals the latest typed text; consecutive writes to one slot coalesce into the newest. */
  function keepOnDevice(next: MailLocalDraft): void {
    const last = localQueue[localQueue.length - 1];
    if (last?.kind === 'write' && last.slot === localSlot) last.value = next;
    else localQueue.push({ kind: 'write', slot: localSlot, value: next });
    void runLocalQueue();
  }

  async function runLocalQueue(): Promise<void> {
    if (localRunning) return;
    localRunning = true;
    try {
      while (localQueue.length) {
        const op = localQueue.shift()!;
        try {
          if (localSettled) Log.d('MAIL-UI', 'the device copy is settled - a queued op is dropped');
          else if (op.kind === 'write') await drafts!.save(op.slot, op.value);
          else {
            await moveKeptCopy(drafts!, op.from, op.to, { draftId: op.savedId, basedDate: null });
          }
        } catch (err) {
          Log.w('MAIL-UI', `the device copy could not be written (${String(err)})`);
        } finally {
          if (op.kind === 'move') op.done();
        }
      }
    } finally {
      localRunning = false;
    }
  }

  /**
   * THE CONTRACT OF A SAVE THAT REPLACES THE DRAFT (every `SaveDraft` returns a NEW id; the idle autosave
   * calls this after each one): the new id becomes `draftId`, so the next save replaces IT, and a resumed
   * draft's device copy moves to the slot of that id, so a kill after the save still finds it where the
   * Drafts folder will point. The move is queued behind the writes of the old slot and resolves once it
   * ran. Parts held by reference are renamed by the caller ({@link holdSavedParts}).
   */
  export async function adoptSavedId(saved: string): Promise<void> {
    Log.d('MAIL-UI', 'the draft was replaced by the server under a new id');
    draft.draftId = saved;
    copyBase = null;
    if (!keepable || localSettled) return;
    const next = mailDraftSlot(kind, { origin: initial.origin, draftId: saved });
    if (next === localSlot) return;
    const from = localSlot;
    localSlot = next;
    await new Promise<void>((done) => {
      localQueue.push({ kind: 'move', from, to: next, savedId: saved, done });
      void runLocalQueue();
    });
  }

  /** Forgets the device copy, and the text still waiting to be written; wins over a write in flight. */
  function forgetLocalCopy(): void {
    localQueue = localQueue.filter((op) => op.kind === 'move');
    drafts?.clear(localSlot);
  }

  /** The server holds the message: the device copy goes, and nothing writes it again. */
  function settleLocalCopy(why: string): void {
    localSettled = true;
    autosave.stop();
    forgetLocalCopy();
    Log.d('MAIL-UI', `the device copy of the mail is over (${why})`);
    onSettled?.();
  }

  $effect(() => {
    // Tracks every typed field: the snapshot reads them all.
    const typed = dirty ? localDraftOf(typedMessage()) : null;
    if (!keepable || !localChecked || localSettled) return;
    if (typed) void keepOnDevice(kind === RESUMED_KIND ? { ...typed, basedDate: copyBase } : typed);
    else forgetLocalCopy();
  });

  // --- The attachments of the server draft: no part is ever tied to a chip ---
  /**
   * The bytes of EVERY chip, by upload id, released with the composer: a file attached here, or a file of a
   * reopened draft fetched before its first replacement. A save never needs to know which part of the server
   * draft is which chip: it keeps ALL the parts, or it sends every chip again from these bytes.
   */
  const sources = new SvelteMap<string, FileToUpload>();
  /** Upload ids already named in a message: the server consumes one, so it is never named twice. */
  const spent = new SvelteSet<string>();
  /**
   * What the server draft holds, written ONLY from a successful read-back of the save that carried exactly
   * `chipIds`; anything else (a failed read-back, a save in flight, a failed save) sets it null, and the
   * next save then sends every chip again.
   */
  // Opening the draft IS a trustworthy read of it: its parts and chips seed the record.
  // svelte-ignore state_referenced_locally
  let saved: {
    draftId: string;
    partIds: string[];
    chipIds: string[];
    forwarded: number;
  } | null =
    initial.draftId && keptFiles.length
      ? {
          draftId: initial.draftId,
          partIds: keptFiles.map((r) => r.part),
          chipIds: keptChips.map((c) => c.uploadId),
          forwarded: initial.forwardedParts.length,
        }
      : null;
  /** The chips the message now being saved carries (what {@link saved} becomes if its read-back works). */
  let carriedChips: string[] = [];
  /** How many parts that message holds (files plus forwarded parts): a read-back must show as many. */
  let carriedParts = 0;
  /** How many forwarded references that message was built from: removing one makes {@link saved} stale. */
  let carriedForwarded = 0;
  /** The reopened draft's files by chip id: their bytes are downloaded only when a rebuild needs them. */
  const keptRefs = new SvelteMap<string, AttachmentRef>();
  // svelte-ignore state_referenced_locally
  keptFiles.forEach((ref, i) => {
    keptRefs.set(keptChips[i].uploadId, ref);
    // Spent from the start: a file of the server draft is only ever sent again from its bytes.
    spent.add(keptChips[i].uploadId);
  });
  onDestroy(() => {
    sources.clear();
    spent.clear();
  });

  /**
   * The message to save or send now, or null when its files could not be sent. ONE rule, no mapping:
   * - the chips are those the last read-back saw, and none was removed: every part of the saved draft is
   *   kept by `mp` (the part ids of that read-back), and only the files added since travel as upload ids;
   * - otherwise (a removal, or no trustworthy read-back) every chip is sent again as an upload id, no
   *   `mp` part at all.
   * An upload id is used once: a chip whose id was already named in a message is uploaded afresh from
   * its bytes. `replacing` is a SAVE: it replaces the opened draft under a new id, so the reopened
   * files' bytes are fetched first (once, while their original coordinates still exist) and never again;
   * a send keeps the draft and fetches only what a rebuild needs. Nothing is committed to the composer: a
   * failed fetch or upload leaves everything as it was and the next change tries again.
   */
  async function soundOutgoing(
    message: OutgoingMessage,
    replacing = true
  ): Promise<OutgoingMessage | null> {
    const chips = message.attachments;
    const known = saved;
    const reuse =
      known !== null &&
      known.draftId === draft.draftId &&
      // A forwarded attachment removed since the save is still a part of the saved draft: rebuild.
      known.forwarded === message.forwardedParts.length &&
      known.chipIds.every((id) => chips.some((c) => c.uploadId === id));
    const toSend = reuse ? chips.filter((c) => !known.chipIds.includes(c.uploadId)) : chips;
    if (reuse) {
      Log.d(
        'MAIL-UI',
        `keeping the ${known.partIds.length} saved part(s), ${toSend.length} new file(s)`
      );
    } else {
      const reason =
        known === null
          ? 'no verified read-back of the last save'
          : 'a file or a forwarded attachment was removed';
      Log.i('MAIL-UI', `sending all ${chips.length} file(s) again (${reason})`);
    }
    try {
      const needed = replacing ? chips : toSend;
      for (const chip of needed) {
        if (keptRefs.has(chip.uploadId) && !sources.has(chip.uploadId)) {
          await fetchKept(chip.uploadId);
        }
      }
      // Every kept file still wanted has its bytes now: the original coordinates are never used again.
      if (replacing) keptRefs.clear();
    } catch (err) {
      Log.w(
        'MAIL-UI',
        `the files of the reopened draft could not be fetched, nothing saved (${classifyMailFailure(err).kind})`
      );
      return null;
    }
    // The bytes are taken now: a chip removed while the uploads run cannot take them away.
    const bytes = new Map(toSend.map((c) => [c.uploadId, sources.get(c.uploadId)]));
    const ready: UploadedAttachment[] = [];
    const sentIds: string[] = [];
    try {
      for (const chip of toSend) {
        if (!spent.has(chip.uploadId)) {
          ready.push(chip);
          sentIds.push(chip.uploadId);
          continue;
        }
        const source = bytes.get(chip.uploadId);
        if (!source) {
          if (!draft.attachments.some((a) => a.uploadId === chip.uploadId)) {
            // Removed meanwhile: it is simply not sent, and the next save sees the removal.
            Log.d('MAIL-UI', 'a file removed while the files were sent again is left out');
            continue;
          }
          throw new Error('no bytes kept for a file already sent');
        }
        ready.push(await api.upload(source));
        sentIds.push(chip.uploadId);
      }
    } catch (err) {
      Log.w(
        'MAIL-UI',
        `the files could not be sent again, nothing committed (${classifyMailFailure(err).kind})`
      );
      return null;
    }
    for (const id of sentIds) spent.add(id);
    const forwardedParts = reuse
      ? known.partIds.map((part) => ({ messageId: OWN_DRAFT, part }))
      : message.forwardedParts;
    carriedChips = reuse ? [...known.chipIds, ...sentIds] : sentIds;
    carriedParts = forwardedParts.length + sentIds.length;
    carriedForwarded = message.forwardedParts.length;
    return { ...message, attachments: ready, forwardedParts };
  }

  /** The bytes of a file of the reopened draft, from where the draft still is (see {@link soundOutgoing}). */
  function fetchKept(uploadId: string): Promise<void> {
    // ONE download per chip, shared by an open and by a save's rebuild.
    const running = keptFetches.get(uploadId);
    if (running) return running;
    const ref = keptRefs.get(uploadId);
    if (!ref) return Promise.resolve();
    Log.d('MAIL-UI', 'downloading a file of the reopened draft (open or first replacement)');
    const run = (async () => {
      const bytes = await api.download({ messageId: ref.messageId, part: ref.part });
      // A chip removed while the download ran must not get its bytes back.
      if (!keptRefs.has(uploadId)) {
        Log.d('MAIL-UI', 'a file removed while it was fetched: its bytes are dropped');
        return;
      }
      sources.set(uploadId, { filename: ref.filename, contentType: ref.contentType, bytes });
    })().finally(() => keptFetches.delete(uploadId));
    keptFetches.set(uploadId, run);
    return run;
  }
  /** The downloads of reopened files in flight, by chip id. */
  const keptFetches = new SvelteMap<string, Promise<void>>();

  /**
   * After a save: reads the draft back and records its parts, or records that it could not (a rebuild).
   * A read-back whose part count is not what the save carried is not trusted either.
   */
  async function readBackSaved(): Promise<void> {
    saved = null;
    const draftId = draft.draftId;
    if (!draftId) return;
    try {
      const stored = await api.message(draftId);
      if (stored.attachments.length !== carriedParts) {
        Log.w(
          'MAIL-UI',
          `the saved draft holds ${stored.attachments.length} part(s), the save carried ${carriedParts}: untrusted, the next save sends every file again`
        );
        return;
      }
      saved = {
        draftId,
        partIds: stored.attachments.map((a) => a.part),
        chipIds: carriedChips,
        forwarded: carriedForwarded,
      };
    } catch (err) {
      Log.w(
        'MAIL-UI',
        `the saved draft could not be read back (${classifyMailFailure(err).kind}): the next save sends every file again`
      );
    }
  }

  // --- The server copy, saved after a pause in typing (`mailDraftAutosave.ts`, owner 2026-12-16) ---
  /** The last autosave's outcome, shown as one discreet line; null before the first one. */
  let autosaveState = $state<DraftAutosaveState>(null);
  const autosave = new DraftAutosave({
    snapshot: () => (dirty && !sending && !closing ? outgoing() : null),
    save: (message) => {
      // Until its read-back lands, the server draft is not known: a failed save leaves it unknown too.
      saved = null;
      return api.saveDraft(message);
    },
    prepare: (message) => soundOutgoing(message),
    attachedKey: () =>
      `${draft.attachments.map((a) => a.uploadId).join()}|${draft.forwardedParts.map((p) => p.messageId).join()}`,
    onSaved: async (id) => {
      await adoptSavedId(id);
      await readBackSaved();
    },
    onState: (state) => (autosaveState = state),
    reachable: () => !unreachable && navigator.onLine !== false,
  });
  onDestroy(() => autosave.stop());

  $effect(() => {
    // Reads (never serialises) each field the reader edits, so a keystroke costs a few reads; the
    // draft id is not one (an answer, not an edit). The mailbox coming back retries a refused save,
    // and the full fingerprint is computed once per idle pause, in `DraftAutosave`.
    void [
      draft.to.map((a) => a.address).join(),
      draft.cc.map((a) => a.address).join(),
      draft.bcc.map((a) => a.address).join(),
      draft.subject,
      draft.text,
      draft.font,
      draft.attachments.map((a) => a.uploadId).join(),
      draft.forwardedParts.length,
      quote,
      unreachable,
    ];
    if (dirty && localChecked && !localSettled) autosave.notify();
  });

  /** The picker's choice: the same upload as a drop, then the input is emptied so the same file can be picked again. */
  async function attach(event: Event & { currentTarget: HTMLInputElement }) {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    await attachFiles(files);
  }

  /** True while a file is dragged over the composer; draws the drop overlay. */
  let dropActive = $state(false);

  /** Uploads each file and keeps it as an attachment: ONE path for the picker and a drop. */
  async function attachFiles(files: File[]) {
    if (sending || closing) {
      Log.w('MAIL-UI', 'attach ignored: the message is being sent or saved');
      showToast(m.mail_attach_busy());
      return;
    }
    Log.d('MAIL-UI', `attach ${files.length} file(s)`);
    const run = attachAll(files);
    inflight.add(run);
    try {
      await run;
    } finally {
      inflight.delete(run);
    }
  }

  /** The attaches in flight: a close waits for them, so an upload that lands is never lost. */
  const inflight = new SvelteSet<Promise<void>>();
  async function settleUploads(): Promise<void> {
    while (inflight.size) await Promise.allSettled(inflight);
  }

  async function attachAll(files: File[]): Promise<void> {
    for (const file of files) {
      if (destroyed) {
        Log.d('MAIL-UI', 'composer closed: the remaining files are not uploaded');
        return;
      }
      if (sending || closing) {
        Log.w('MAIL-UI', 'attach stopped: the message is being sent or saved');
        showToast(m.mail_attach_busy());
        return;
      }
      const pending = { id: nextUploadId++, name: file.name, size: file.size, sent: 0 };
      const abort = new AbortController();
      uploadAborts.set(pending.id, abort);
      uploading = [...uploading, pending];
      try {
        // The file itself, never its bytes: the upload reads it a slice at a time, so memory stays
        // bounded whatever its size, and the same file feeds a rebuild without being held twice.
        const source: FileToUpload = {
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          bytes: file,
        };
        const uploaded: UploadedAttachment = await api.upload(source, abort.signal, (sent) =>
          reportSent(pending.id, sent)
        );
        if (abort.signal.aborted) {
          Log.d('MAIL-UI', 'an upload the reader cancelled answered - dropped');
        } else {
          sources.set(uploaded.uploadId, source);
          draft.attachments = [...draft.attachments, uploaded];
        }
      } catch (err) {
        if (abort.signal.aborted) {
          Log.d('MAIL-UI', 'an upload the reader cancelled ended - nothing attached, nothing said');
        } else {
          const kind = classifyMailFailure(err).kind;
          Log.w('MAIL-UI', `an attachment did not upload (${kind})`);
          showToast(m.mail_attach_failed({ name: file.name, reason: mailErrorText(kind) }));
        }
      } finally {
        uploadAborts.delete(pending.id);
        if (!destroyed) uploading = uploading.filter((u) => u.id !== pending.id);
      }
    }
  }

  /** How much of an upload has really left, in whole percent (0 before the first slice has gone). */
  function uploadPercent(pending: { size: number; sent: number }): number {
    return pending.size > 0 ? Math.min(100, Math.floor((pending.sent / pending.size) * 100)) : 0;
  }

  /** The bytes of upload `id` that really left, as the connection counted them after each slice. */
  function reportSent(id: number, sent: number) {
    if (destroyed) return;
    uploading = uploading.map((u) => (u.id === id ? { ...u, sent } : u));
  }

  /**
   * The reader cancels an upload in flight: its chip goes at once and the request is aborted (the
   * connection it rides is closed when it is alone on it); an answer that still comes is dropped.
   */
  function cancelUpload(id: number) {
    Log.d('MAIL-UI', 'cancel an upload in flight');
    uploadAborts.get(id)?.abort();
    uploading = uploading.filter((u) => u.id !== id);
  }

  /** The forwarded attachments are carried by reference: dropping them is dropping the reference. */
  function removeForwardedParts() {
    Log.d('MAIL-UI', `remove ${draft.forwardedParts.length} forwarded attachment(s)`);
    draft.forwardedParts = [];
  }

  // --- Opening and saving an attachment of the message being written (or of a reopened draft) ---
  /** The viewer and the save path of the reader (`mailAttachmentView.svelte.ts`): the same ones, not a copy. */
  const attachmentViewer = new AttachmentViewer();
  onDestroy(() => attachmentViewer.close());

  /**
   * The bytes of a chip as a typed blob: from the file attached here, or - for a file of a reopened
   * draft nobody has fetched yet - downloaded now from the draft that still holds it (the same fetch
   * the first replacing save would make, kept for it). A failure is told and logged, never thrown.
   */
  async function chipBlob(attachment: UploadedAttachment): Promise<Blob | null> {
    const id = attachment.uploadId;
    if (!sources.has(id) && keptRefs.has(id)) {
      try {
        await fetchKept(id);
      } catch (err) {
        const kind = classifyMailFailure(err).kind;
        Log.w('MAIL-UI', `a file of the reopened draft could not be fetched to open (${kind})`);
        showToast(
          m.mail_attach_failed({ name: attachment.filename ?? '', reason: mailErrorText(kind) })
        );
        return null;
      }
    }
    const source = sources.get(id);
    if (!source) {
      Log.w(
        'MAIL-UI',
        'ERROR: an attachment chip has no bytes to open (neither attached here nor kept)'
      );
      showToast(mailErrorText('internal'));
      return null;
    }
    return attachmentBlob(source.bytes, source.contentType);
  }

  /** The name a chip shows (the server's, else the one it was attached under). */
  function chipName(attachment: UploadedAttachment): string {
    return attachment.filename ?? sources.get(attachment.uploadId)?.filename ?? '';
  }

  async function openChip(attachment: UploadedAttachment) {
    Log.i('MAIL-UI', 'open an attachment of the message being written');
    const blob = await chipBlob(attachment);
    if (!blob) return;
    await attachmentViewer.open(blob, chipName(attachment), attachment.contentType);
  }

  async function saveChip(attachment: UploadedAttachment) {
    Log.i('MAIL-UI', 'save an attachment of the message being written');
    const blob = await chipBlob(attachment);
    if (!blob) return;
    await attachmentViewer.save(blob, chipName(attachment));
  }

  function removeAttachment(uploadId: string) {
    if (sending || closing) {
      Log.w('MAIL-UI', 'remove ignored: the message is being sent or saved');
      return;
    }
    sources.delete(uploadId);
    keptRefs.delete(uploadId);
    draft.attachments = draft.attachments.filter((a) => a.uploadId !== uploadId);
  }

  /**
   * The message as it is sent or saved: the text joined to the quote, plus an HTML half ONLY when the
   * reader formatted or chose a typeface (`composeSent`); otherwise plain text, `html: null`.
   */
  function outgoing(): OutgoingMessage {
    const { font, ...snapshot } = $state.snapshot(draft);
    const kindOfQuote = initial.origin?.kind === 'forward' ? 'forward' : 'reply';
    return {
      ...snapshot,
      ...composeSent(snapshot.text, quote, kindOfQuote, fontPicked ? font : undefined),
    };
  }

  /**
   * The typed fields with the text joined to the quote and NO html half: what the device copy tracks on
   * every keystroke, so the markdown is rendered at send or save only, never per key.
   */
  function typedMessage(): OutgoingMessage {
    const { font: _font, ...snapshot } = $state.snapshot(draft);
    return { ...snapshot, text: joinQuote(snapshot.text, quote), html: null };
  }

  async function send() {
    if (sending || recipientCount === 0 || uploading.length) return;
    Log.d('MAIL-UI', `send (${recipientCount} recipient(s), ${draft.attachments.length} file(s))`);
    sending = true;
    failure = null;
    // An autosave in flight must land first: the send carries its draft id, so the sent mail removes it.
    autosave.cancel();
    await autosave.whenIdle();
    try {
      const message = await soundOutgoing(outgoing(), false);
      if (!message) {
        Log.w('MAIL-UI', 'send refused: the files could not be sent again');
        showToast(m.mail_attachments_rebuild_failed());
        return;
      }
      const outcome = await sendMessage(message);
      // Owed or held: the outbox holds it sealed now, so the composer's own copy is over as well.
      settleLocalCopy(outcome.kind === 'sent' ? 'sent' : `${outcome.kind} in the outbox`);
      if (outcome.kind === 'undoable') Log.d('MAIL-UI', 'the send is inside its undo window');
      else if (outcome.kind === 'sent') showToast(m.mail_sent(), 'info');
      else if (outcome.kind === 'queued') showToast(mailSendQueuedText(outcome.cause), 'info');
      else showToast(m.mail_outbox_uncertain_toast());
      onSent(outcome);
    } catch (err) {
      failure = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `send failed (${failure})`);
    } finally {
      sending = false;
    }
  }

  /**
   * Closes the composer, saving what the reader wrote as a draft first. EVERY way out goes through
   * this - the X, and the overlay's scrim, Escape and system Back (the screen calls it) - so no
   * close loses the text.
   */
  export async function close() {
    // A second Escape or Back while the draft is being saved is the same close, not a second draft.
    if (closing) {
      Log.d('MAIL-UI', 'composer already closing - the second close is the first');
      return;
    }
    // A file still uploading lands first, so closing never loses it.
    await settleUploads();
    if (closing) return;
    if (!dirty || sending) {
      onClose();
      return;
    }
    closing = true;
    // An autosave in flight lands first (and carries its draft id), so a close replaces it, never doubles it.
    autosave.cancel();
    await autosave.whenIdle();
    Log.d('MAIL-UI', 'composer closed with content - saved as a draft');
    try {
      const built = outgoing();
      if (autosave.isSaved(built)) {
        Log.d('MAIL-UI', 'the autosave already holds this content');
      } else {
        const message = await soundOutgoing(built);
        if (!message) {
          Log.w('MAIL-UI', 'close refused: the files could not be sent again');
          showToast(m.mail_attachments_rebuild_failed());
          closing = false;
          return;
        }
        // As the autosave does: a lost answer must not leave a record of a draft that was replaced.
        saved = null;
        await adoptSavedId(await api.saveDraft(message));
      }
      settleLocalCopy('saved as a draft');
      showToast(m.mail_draft_saved(), 'info');
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the draft was not saved (${kind})`);
      showToast(mailErrorText(kind));
      // Still open: the reader may close it again, which tries the save again.
      closing = false;
      return;
    }
    onClose();
  }
</script>

<div
  class="bg-cn-surface relative flex h-full min-h-0 flex-col"
  data-mail-compose
  {@attach fromAction(composerDropZone, () => ({
    onFiles: (files) => void attachFiles(files),
    onActiveChange: (v) => (dropActive = v),
  }))}
>
  {#if dropActive}
    <DropOverlay label={m.mail_compose_drop_overlay()} />
  {/if}
  <input
    bind:this={fileInput}
    type="file"
    multiple
    class="hidden"
    onchange={attach}
    data-mail-attach-input
  />
  <header class="flex items-center gap-1 px-2 py-2">
    <Button variant="ghost" icon aria-label={m.mail_compose_close()} onclick={() => void close()}>
      <X size={22} />
    </Button>
    <h1 class="font-display text-text-main min-w-0 flex-1 px-1 text-lg font-semibold break-words">
      {title}
    </h1>
    <Button
      variant="ghost"
      icon
      aria-label={m.mail_compose_attach()}
      onclick={() => fileInput?.click()}
    >
      <Paperclip size={22} />
    </Button>
    <!-- Icon-only like Gmail's top bar, drawn as the comment composer's send (decided 2026-12-14). -->
    <!-- `bare` carries no colour of its own, so the accent below is the only one (the ghost variant is grey). -->
    <Button
      variant="bare"
      onclick={() => void send()}
      disabled={recipientCount === 0 || uploading.length > 0 || sending}
      aria-label={m.mail_compose_send()}
      class="ui-icon-button text-accent-text hover:bg-accent/10 hover:text-accent-text rounded-full transition-all active:scale-95"
      data-mail-send
    >
      <Send size={22} aria-hidden="true" />
    </Button>
  </header>

  {#if autosaveState}
    <p class="text-text-muted px-4 pb-1 text-xs" role="status" data-mail-autosave={autosaveState}>
      {autosaveState === 'saved'
        ? m.mail_draft_saved()
        : autosaveState === 'blocked'
          ? m.mail_draft_attachments_blocked()
          : m.mail_draft_not_saved()}
    </p>
  {/if}
  <div class="min-h-0 flex-1 overflow-y-auto">
    <div class="flex min-h-full flex-col">
      {#if senders.length > 1}
        <div
          class="border-cn-border flex min-h-12 flex-wrap items-center gap-1.5 border-b px-4 py-1 text-sm"
          role="group"
          aria-label={m.mail_compose_from()}
          data-mail-from
        >
          <span class="text-text-muted w-10 shrink-0 font-semibold">{m.mail_compose_from()}</span>
          {#each senders as sender (sender.address)}
            <Button
              variant="bare"
              class="text-text-main flex items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5 text-sm font-semibold {sender.address ===
              chosenFrom
                ? 'bg-cn-surface-alt'
                : 'opacity-60'}"
              aria-pressed={sender.address === chosenFrom}
              data-mail-chip
              onclick={() => chooseFrom(sender.address)}
            >
              <AvatarPlaceholder
                seed={sender.address}
                initials={getInitials(displayNameOf(sender))}
                class="text-2xs h-6 w-6 rounded-full"
              />
              <span class="max-w-48 truncate" title={sender.address}>{displayNameOf(sender)}</span>
            </Button>
          {/each}
        </div>
      {/if}
      <MailRecipientField
        label={m.mail_compose_to()}
        id="mail-to"
        bind:recipients={draft.to}
        {api}
        {unreachable}
      >
        {#snippet trailing()}
          {#if !showCopies}
            <Button
              variant="ghost"
              size="compact"
              icon
              aria-label={m.mail_compose_copies()}
              title={m.mail_compose_copies()}
              data-mail-copies-toggle
              onclick={openCopies}
            >
              <ChevronDown size={20} aria-hidden="true" />
            </Button>
          {/if}
        {/snippet}
      </MailRecipientField>
      {#if showCopies}
        <MailRecipientField
          label={m.mail_compose_cc()}
          id="mail-cc"
          bind:recipients={draft.cc}
          {api}
          {unreachable}
        />
        <MailRecipientField
          label={m.mail_compose_bcc()}
          id="mail-bcc"
          bind:recipients={draft.bcc}
          {api}
          {unreachable}
        />
      {/if}
      <div class="border-cn-border flex min-h-12 items-center border-b px-4 py-1">
        <Input
          id="mail-subject"
          bind:value={draft.subject}
          placeholder={m.mail_compose_subject()}
          aria-label={m.mail_compose_subject()}
          quiet
        />
      </div>
      <div
        class="border-cn-border flex flex-nowrap items-center gap-1 border-b px-3 py-0.5"
        role="toolbar"
        aria-label={m.mail_compose_format_bar()}
        data-mail-format-bar
      >
        {#each FORMAT_BUTTONS as button (button.kind)}
          {const Icon = $derived(button.icon)}
          <Button
            variant="ghost"
            size="compact"
            icon
            aria-label={button.label()}
            disabled={previewing}
            onclick={() => format(button.kind)}
          >
            <Icon size={18} aria-hidden="true" />
          </Button>
        {/each}
        <Button
          variant="ghost"
          size="compact"
          icon
          aria-label={previewing ? m.mail_compose_preview_hide() : m.mail_compose_preview_show()}
          aria-pressed={previewing}
          onclick={() => (previewing = !previewing)}
        >
          {#if previewing}
            <Pencil size={18} aria-hidden="true" />
          {:else}
            <Eye size={18} aria-hidden="true" />
          {/if}
        </Button>
        <span
          bind:this={fontMenu.anchor}
          class="ms-auto inline-flex shrink-0"
          data-mail-font-anchor
        >
          <Button
            variant="ghost"
            size="compact"
            icon
            aria-label={m.mail_compose_font()}
            title={m.mail_compose_font()}
            aria-haspopup="menu"
            aria-expanded={fontMenu.open}
            data-mail-font-button
            onclick={() => fontMenu.toggle()}
          >
            <Type size={18} aria-hidden="true" />
          </Button>
        </span>
      </div>
      <FloatingSurface
        open={fontMenu.open}
        asSheet={fontMenu.asSheet}
        anchor={fontMenu.anchor}
        label={m.mail_compose_font()}
        popoverWidth="content"
        onClose={(refocus) => fontMenu.close(refocus)}
      >
        <div class="min-w-52" data-mail-font-menu>
          <MenuList sections={fontSections} label={m.mail_compose_font()} onSelect={pickFont} />
        </div>
      </FloatingSurface>
      {#if previewing}
        <div
          class="text-text-main min-h-40 w-full shrink-0 px-4 py-3 text-base break-words"
          style:font-family={mailEditorFontStack(draft.font)}
          data-mail-preview
          {@attach followNoLink}
        >
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- the sent html itself, rebuilt from an allowlist by renderMailMarkdown, never the raw text -->
          {@html previewHtml}
        </div>
      {:else}
        <textarea
          bind:this={bodyEl}
          bind:value={draft.text}
          aria-label={m.mail_compose_body()}
          placeholder={m.mail_compose_body_placeholder()}
          data-mail-body
          style:font-family={mailEditorFontStack(draft.font)}
          class="text-text-main placeholder:text-text-muted block min-h-40 w-full shrink-0 resize-none overflow-hidden bg-transparent px-4 py-3 text-base outline-none"
        ></textarea>
      {/if}

      {#if quoteView}
        <div class="px-4 pb-3" data-mail-quote>
          <Button
            variant="bare"
            class="bg-cn-surface-alt text-text-muted hover:text-text-main relative flex h-6 items-center justify-center rounded-full px-3 before:absolute before:-inset-x-2 before:-inset-y-3 before:content-['']"
            title={quoteOpen ? m.mail_compose_quote_hide() : m.mail_compose_quote_show()}
            aria-label={quoteOpen ? m.mail_compose_quote_hide() : m.mail_compose_quote_show()}
            aria-expanded={quoteOpen}
            data-mail-quote-toggle
            onclick={() => {
              quoteOpen = !quoteOpen;
              Log.d('MAIL-UI', `quoted message ${quoteOpen ? 'shown' : 'hidden'}`);
            }}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </Button>
          {#if quoteOpen}
            <div
              class="border-cn-border text-text-muted mt-1 border-l-2 pl-3 text-sm"
              data-mail-quote-body
            >
              <p class="break-words whitespace-pre-line">{quoteView.head}</p>
              <p class="mt-2 break-words whitespace-pre-wrap">{quoteView.body}</p>
            </div>
          {/if}
        </div>
      {/if}

      {#if draft.attachments.length || uploading.length || draft.forwardedParts.length}
        <ul class="flex flex-wrap gap-2 px-4 pb-3">
          {#each draft.attachments as attachment (attachment.uploadId)}
            {const openable = $derived(
              attachmentViewKind(attachment.contentType, chipName(attachment)) !== null
            )}
            <li
              class="border-cn-border flex items-center gap-2 rounded-lg border py-1.5 pr-1 pl-3 text-sm"
            >
              <Button
                variant="bare"
                class="flex min-w-0 items-center gap-2 text-left"
                onclick={() => void (openable ? openChip(attachment) : saveChip(attachment))}
                aria-label={
                  openable
                    ? m.mail_attachment_open({ name: chipName(attachment) })
                    : m.mail_attachment_download({ name: chipName(attachment) })
                }
                data-mail-chip={openable ? 'open' : 'save'}
              >
                <MailChipThumb
                  bytes={sources.get(attachment.uploadId)?.bytes}
                  contentType={attachment.contentType}
                  size={attachment.size}
                />
                <span class="text-text-main text-fade max-w-48 font-bold">
                  {chipName(attachment)}
                </span>
                <span class="text-text-muted text-xs">{formatFileSize(attachment.size)}</span>
              </Button>
              {#if openable}
                <Button
                  variant="ghost"
                  size="compact"
                  icon
                  aria-label={m.mail_attachment_download({ name: chipName(attachment) })}
                  onclick={() => void saveChip(attachment)}
                  data-mail-chip="save"
                >
                  <Download size={16} />
                </Button>
              {/if}
              <Button
                variant="ghost"
                size="compact"
                icon
                aria-label={m.mail_compose_remove_attachment({
                  name: attachment.filename ?? sources.get(attachment.uploadId)?.filename ?? '',
                })}
                onclick={() => removeAttachment(attachment.uploadId)}
              >
                <X size={16} />
              </Button>
            </li>
          {/each}
          {#each uploading as pending (pending.id)}
            <li
              class="border-cn-border text-text-muted flex items-center gap-2 rounded-lg border py-1.5 pr-1 pl-3 text-sm"
              role="status"
              data-mail-uploading
            >
              <span class="text-fade max-w-48 font-bold">{pending.name}</span>
              <span class="text-xs" aria-live="polite">
                {m.mail_compose_uploading_progress({ percent: uploadPercent(pending) })}
              </span>
              <div
                class="bg-cn-border h-1.5 w-16 overflow-hidden rounded-full"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={uploadPercent(pending)}
                data-mail-upload-progress
              >
                <div
                  class="bg-accent h-full rounded-full"
                  style:width="{uploadPercent(pending)}%"
                ></div>
              </div>
              <Button
                variant="ghost"
                size="compact"
                icon
                aria-label={m.mail_compose_cancel_upload({ name: pending.name })}
                onclick={() => cancelUpload(pending.id)}
              >
                <X size={16} />
              </Button>
            </li>
          {/each}
          {#if draft.forwardedParts.length}
            <li class="text-text-muted flex items-center gap-2 py-1.5 pr-1 pl-1 text-sm">
              {m.mail_compose_forwarded_parts({ count: draft.forwardedParts.length })}
              <Button
                variant="ghost"
                size="compact"
                icon
                aria-label={m.mail_compose_remove_forwarded()}
                onclick={removeForwardedParts}
              >
                <X size={16} />
              </Button>
            </li>
          {/if}
        </ul>
      {/if}

      {#if failure}
        <p class="text-red-err px-4 pb-3 text-sm" role="alert">{mailErrorText(failure)}</p>
      {/if}
      <!-- The free height below the content: a press there puts the caret in the field. -->
      <div
        class="min-h-8 flex-1"
        role="presentation"
        aria-hidden="true"
        onclick={() => bodyEl?.focus()}
      ></div>
    </div>
  </div>
</div>

{#if attachmentViewer.viewing}
  <MailAttachmentViewer
    url={attachmentViewer.viewing.url}
    fileName={attachmentViewer.viewing.fileName}
    kind={attachmentViewer.viewing.kind}
    onClose={attachmentViewer.close}
  />
{/if}
