<script lang="ts">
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
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { displayNameOf } from '$lib/mail/mailFormat';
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
    MAIL_FONTS,
    mailFontStack,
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
  } from '$lib/mail/mailTypes';
  import { formatFileSize } from '$lib/utils/fileSize';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { proveDraftParts, type CarriedPart } from '$lib/mail/mailDraftParts';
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
    api: Pick<MailApi, 'saveDraft' | 'upload' | 'directory' | 'message'>;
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
  const base: OutgoingMessage = { ...initial, text: initialSplit.body };
  /** The mailbox's account: where the typeface choice is kept (none while no client is open). */
  const accountId = currentMailClient()?.userId ?? null;
  let draft = $state<OutgoingMessage>({
    ...base,
    // svelte-ignore state_referenced_locally
    // A resumed draft keeps the typeface it was written in (`draftMessage`), whatever the account picked since.
    font: initial.font ?? (accountId ? readMailFont(accountId) : 'default'),
  });
  /** The quoted original (text, `> ` lines), shown below the field and joined to it on send. */
  let quote = $state(initialSplit.quote);
  let quoteOpen = $state(false);
  let bodyEl = $state<HTMLTextAreaElement | null>(null);
  // svelte-ignore state_referenced_locally
  let showCopies = $state(initial.cc.length > 0 || initial.bcc.length > 0);
  // Raw: the entries are compared by identity when an upload ends (a proxied one never equals its source).
  let uploading = $state.raw<{ name: string; size: number }[]>([]);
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
        selected: option.value === (draft.font ?? 'default'),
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

  // --- What the server draft already holds of the attachments ---
  /** A part of the saved draft; `source` is the upload it is PROVEN to be (null: not one the reader can remove). */
  type HeldPart = { part: string; filename: string; source: string | null };
  /**
   * The parts of the draft the server holds, once a save carried attachments: from then on the message
   * names them by the stable {@link OWN_DRAFT} marker (a re-save keeps them, it never re-sends their
   * uploads) and `savedUploads` marks the chips they stand for. `null` before any such save, and again
   * whenever the mapping is not proven ({@link unverified}).
   */
  let held: HeldPart[] | null = null;
  const savedUploads = new SvelteSet<string>();
  /** Uploads whose part cannot be told from another of the same name: removing one is unprovable. */
  const ambiguousUploads = new SvelteSet<string>();
  /** What the last save was asked to hold, kept so the mapping can be proven again by a later read-back. */
  let carried: CarriedPart[] = [];
  /** The carried list of the save now in flight (taken when it starts, before anything can change). */
  let carriedByTheSave: CarriedPart[] = [];
  /**
   * True while the parts of the server draft are NOT proven (read-back failed, a name did not match, a file
   * of an ambiguous name was removed). Part ids are renumbered by every save and no id is ours per part, so
   * nothing is guessed: no save, no close and no send until a read-back proves the mapping again.
   */
  let unverified = false;
  /** Why the last {@link soundOutgoing} returned null, as the toast says it. */
  let refusal = m.mail_attachments_unverified();
  /** A rebuilt message was just built: the save that carries it is sound by construction. */
  let rebuilt = false;
  /** The save now in flight carries a rebuilt message (taken from {@link rebuilt} when it starts). */
  let savingRebuilt = false;
  /** The last landed save carried a rebuilt message: its parts are exactly the chips, whatever their names. */
  let carriedConstructed = false;
  /**
   * The draft's parts are held as ONE unmapped set: every part the read-back lists is kept by `mp`, and
   * `unmappedSaved` lists the chips they stand for. No part is tied to a chip, so a save that changes no
   * chip keeps them all, and an added file is just a new upload id; removing a chip needs a rebuild
   * ({@link forceRebuild}). An upload id is NEVER sent twice: the server consumes it.
   */
  let unmapped = false;
  let unmappedSaved: string[] = [];
  /** A chip was removed while {@link unmapped}: only a rebuild can say what the draft holds now. */
  let forceRebuild = false;
  /**
   * The bytes of every file attached in THIS session, by upload id, released with the composer. They are the
   * one source an unverified draft can be rebuilt from: part ids of the server draft are not stable, the
   * files the reader chose are.
   */
  const sources = new SvelteMap<string, FileToUpload>();
  /** The id a chip was first uploaded under: stable across a re-upload, so a rebuild changes no fingerprint. */
  const origins = new SvelteMap<string, string>();
  onDestroy(() => {
    sources.clear();
    origins.clear();
  });

  /** The attachments of the message as the server must receive them now (see {@link held}). */
  function carriedByTheDraft(snapshot: Pick<OutgoingMessage, 'attachments'>) {
    if (!held) return {};
    return {
      attachments: snapshot.attachments.filter((a) => !savedUploads.has(a.uploadId)),
      forwardedParts: held.map((h) => ({ messageId: OWN_DRAFT, part: h.part })),
    };
  }

  /** What a message about to be saved asks the server to hold, as the composer knows it. */
  function carriedOf(message: OutgoingMessage): CarriedPart[] {
    return [
      ...message.attachments.map((a) => ({ name: a.filename, source: a.uploadId })),
      ...message.forwardedParts.map((p) => {
        const known = p.messageId === OWN_DRAFT ? held?.find((h) => h.part === p.part) : undefined;
        return { name: known?.filename ?? null, source: known?.source ?? null };
      }),
    ];
  }

  /** Drops every belief about the server draft's parts; the next proof decides again. */
  function markUnverified(reason: string) {
    Log.w(
      'MAIL-UI',
      `the draft's attachments are unverified (${reason}) - nothing is saved or sent until read back`
    );
    unverified = true;
    held = null;
    savedUploads.clear();
    ambiguousUploads.clear();
  }

  /**
   * Reads the saved draft back and proves which part is which chip (`proveDraftParts`: names and counts
   * only, never a guess). A part whose upload the reader removed since is dropped. A read-back that fails,
   * or does not prove, leaves the draft SAVED but its attachments {@link unverified}.
   */
  async function proveSavedParts(): Promise<void> {
    if (!carried.length) {
      Log.d('MAIL-UI', 'the saved draft holds no attachment');
      unverified = false;
      if (held) held = [];
      return;
    }
    Log.d('MAIL-UI', 'reading the saved draft back for its attachment parts');
    let stored: Awaited<ReturnType<typeof api.message>>;
    try {
      stored = await api.message(draft.draftId!);
    } catch (err) {
      markUnverified(`read-back failed: ${classifyMailFailure(err).kind}`);
      return;
    }
    const present = new Set(draft.attachments.map((a) => a.uploadId));
    const proof = unmapped
      ? null
      : proveDraftParts(carried, stored.attachments, (id) => present.has(id));
    if (proof === null || (!proof.ok && carriedConstructed)) {
      // Either already unmapped, or a message built from upload ids only whose names Zimbra changed:
      // every part of the read-back is the draft's, kept by `mp`; which chip is which is not claimed.
      const known = proof === null ? unmappedSaved : [];
      const sent = carried.filter((c) => c.source !== null).map((c) => c.source!);
      unmappedSaved = [...new Set([...known, ...sent])].filter((id) => present.has(id));
      unmapped = true;
      unverified = false;
      held = stored.attachments.map((p) => ({ part: p.part, filename: p.filename, source: null }));
      savedUploads.clear();
      ambiguousUploads.clear();
      for (const id of unmappedSaved) {
        savedUploads.add(id);
        ambiguousUploads.add(id);
      }
      Log.i(
        'MAIL-UI',
        `holding the ${held.length} part(s) of the saved draft as an unmapped set (${unmappedSaved.length} file(s))`
      );
      return;
    }
    if (!proof.ok) {
      markUnverified(proof.reason);
      return;
    }
    unverified = false;
    held = proof.proven.parts.filter((p) => p.source === null || present.has(p.source));
    savedUploads.clear();
    for (const c of carried)
      if (c.source !== null && present.has(c.source)) savedUploads.add(c.source);
    ambiguousUploads.clear();
    for (const id of proof.proven.ambiguous) ambiguousUploads.add(id);
  }

  /** After a save: it now carries `carriedByTheSave`; proves the mapping of the draft it became. */
  async function holdSavedParts(): Promise<void> {
    carried = carriedByTheSave;
    carriedConstructed = savingRebuilt;
    savingRebuilt = false;
    await proveSavedParts();
  }

  /**
   * The message to save or send now, with attachments that are SOUND, or null when they cannot be made so.
   * Unproven attachments are first read back again; if that does not prove them either, the draft's
   * attachments are REBUILT from their sources: every file of this session is uploaded afresh and the
   * message carries upload ids only, no part id, so nothing depends on how Zimbra numbered a part. Only a
   * part kept from a draft opened earlier (`OWN_DRAFT`, no source here) cannot be rebuilt: that is the
   * one case refused. A re-upload that fails throws, as any upload does.
   */
  async function soundOutgoing(): Promise<OutgoingMessage | null> {
    refusal = m.mail_attachments_unverified();
    rebuilt = false;
    if (unverified && !forceRebuild) {
      Log.d('MAIL-UI', 'the attachments are unverified: reading the draft back again');
      await proveSavedParts();
    }
    if (!unverified) return outgoing();
    if (draft.forwardedParts.some((p) => p.messageId === OWN_DRAFT)) {
      Log.w('MAIL-UI', 'unverified attachments of an opened draft cannot be rebuilt: refused');
      return null;
    }
    const chips = [...draft.attachments];
    const missing = chips.filter((a) => !sources.has(a.uploadId));
    if (missing.length) {
      Log.w('MAIL-UI', `${missing.length} attachment(s) have no source of this session: refused`);
      refusal = m.mail_attachments_unverified();
      return null;
    }
    Log.i(
      'MAIL-UI',
      `rebuilding ${chips.length} attachment(s) from their sources (the saved draft's parts are unproven)`
    );
    // Every fresh copy first, then ONE synchronous commit: a failure on the second file leaves the first
    // one's source and chip exactly as they were.
    const fresh = new SvelteMap<string, UploadedAttachment>();
    try {
      for (const chip of chips)
        fresh.set(chip.uploadId, await api.upload(sources.get(chip.uploadId)!));
    } catch (err) {
      Log.w(
        'MAIL-UI',
        `the rebuild failed after ${fresh.size} of ${chips.length} upload(s), nothing committed (${classifyMailFailure(err).kind})`
      );
      refusal = m.mail_attachments_rebuild_failed();
      return null;
    }
    // A per-id swap over the CURRENT list: a chip removed meanwhile stays removed, one added meanwhile stays.
    draft.attachments = draft.attachments.flatMap((chip) => {
      const swapped = fresh.get(chip.uploadId);
      if (!swapped) return [chip];
      const source = sources.get(chip.uploadId);
      const origin = origins.get(chip.uploadId) ?? chip.uploadId;
      sources.delete(chip.uploadId);
      origins.delete(chip.uploadId);
      if (source) sources.set(swapped.uploadId, source);
      origins.set(swapped.uploadId, origin);
      return [swapped];
    });
    held = null;
    unmapped = false;
    unmappedSaved = [];
    forceRebuild = false;
    rebuilt = true;
    savedUploads.clear();
    ambiguousUploads.clear();
    return outgoing();
  }

  // --- The server copy, saved after a pause in typing (`mailDraftAutosave.ts`, owner 2026-12-16) ---
  /** The last autosave's outcome, shown as one discreet line; null before the first one. */
  let autosaveState = $state<DraftAutosaveState>(null);
  const autosave = new DraftAutosave({
    snapshot: () => (dirty && !sending && !closing ? outgoing() : null),
    save: (message) => {
      carriedByTheSave = carriedOf(message);
      savingRebuilt = rebuilt;
      rebuilt = false;
      return api.saveDraft(message);
    },
    prepare: (message) => (unverified ? soundOutgoing() : Promise.resolve(message)),
    attachedKey: () =>
      `${draft.attachments.map((a) => origins.get(a.uploadId) ?? a.uploadId).join()}|${draft.forwardedParts.map((p) => p.messageId).join()}`,
    onSaved: async (id) => {
      await adoptSavedId(id);
      await holdSavedParts();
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
      quote,
      unreachable,
    ];
    if (dirty && localChecked && !localSettled) autosave.notify();
  });

  async function attach(event: Event & { currentTarget: HTMLInputElement }) {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    if (sending || closing) {
      Log.w('MAIL-UI', 'attach ignored: the message is being sent or saved');
      return;
    }
    Log.d('MAIL-UI', `attach ${files.length} file(s)`);
    for (const file of files) {
      const pending = { name: file.name, size: file.size };
      uploading = [...uploading, pending];
      try {
        const source: FileToUpload = {
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          bytes: new Uint8Array(await file.arrayBuffer()),
        };
        const uploaded: UploadedAttachment = await api.upload(source);
        sources.set(uploaded.uploadId, source);
        origins.set(uploaded.uploadId, uploaded.uploadId);
        draft.attachments = [...draft.attachments, uploaded];
      } catch (err) {
        const kind = classifyMailFailure(err).kind;
        Log.w('MAIL-UI', `an attachment did not upload (${kind})`);
        showToast(mailErrorText(kind));
      } finally {
        uploading = uploading.filter((u) => u !== pending);
      }
    }
  }

  function removeAttachment(uploadId: string) {
    if (sending || closing) {
      Log.w('MAIL-UI', 'remove ignored: the message is being sent or saved');
      return;
    }
    sources.delete(uploadId);
    origins.delete(uploadId);
    if (unmapped && unmappedSaved.includes(uploadId)) {
      forceRebuild = true;
      markUnverified('a removed file is in a draft whose parts are not mapped to files');
    } else if (ambiguousUploads.has(uploadId)) {
      markUnverified('a removed file shares its name with another');
    } else if (savedUploads.delete(uploadId) && held) {
      const at = held.findIndex((h) => h.source === uploadId);
      if (at >= 0) held.splice(at, 1);
    }
    draft.attachments = draft.attachments.filter((a) => a.uploadId !== uploadId);
  }

  /** Drops a part kept from the draft that was opened: the way out of an unverified one. */
  function removeKeptPart(part: string) {
    if (sending || closing) return;
    Log.i('MAIL-UI', `the reader removed the kept part ${part} of the opened draft`);
    draft.forwardedParts = draft.forwardedParts.filter(
      (p) => !(p.messageId === OWN_DRAFT && p.part === part)
    );
    if (held) held = held.filter((h) => !(h.source === null && h.part === part));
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
      ...carriedByTheDraft(snapshot),
      ...composeSent(snapshot.text, quote, kindOfQuote, font),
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
      const message = unverified ? await soundOutgoing() : outgoing();
      if (!message) {
        Log.w('MAIL-UI', 'send refused: the attachments of the opened draft are not verified');
        showToast(refusal);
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
        const message = unverified ? await soundOutgoing() : built;
        if (!message) {
          Log.w('MAIL-UI', 'close refused: the attachments of the opened draft are not verified');
          showToast(refusal);
          closing = false;
          return;
        }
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

<div class="bg-cn-surface flex h-full min-h-0 flex-col" data-mail-compose>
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
          {@const Icon = button.icon}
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
          {#if previewing}<Pencil size={18} aria-hidden="true" />{:else}<Eye
              size={18}
              aria-hidden="true"
            />{/if}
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
          style:font-family={mailFontStack(draft.font)}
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
            <li
              class="border-cn-border flex items-center gap-2 rounded-lg border py-1.5 pr-1 pl-3 text-sm"
            >
              <span class="text-text-main text-fade max-w-48 font-bold"
                >{attachment.filename ?? sources.get(attachment.uploadId)?.filename ?? ''}</span
              >
              <span class="text-text-muted text-xs">{formatFileSize(attachment.size)}</span>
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
          {#each uploading as pending (pending)}
            <li
              class="border-cn-border text-text-muted flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm"
              role="status"
            >
              <span class="text-fade max-w-48 font-bold">{pending.name}</span>
              <span class="text-xs">{m.mail_compose_uploading()}</span>
            </li>
          {/each}
          {#each draft.forwardedParts.filter((p) => p.messageId === OWN_DRAFT) as kept (kept.part)}
            <li
              class="border-cn-border flex items-center gap-2 rounded-lg border py-1.5 pr-1 pl-3 text-sm"
              data-mail-kept-part
            >
              <span class="text-text-main text-fade max-w-48 font-bold"
                >{m.mail_compose_kept_part({ part: kept.part })}</span
              >
              <Button
                variant="ghost"
                size="compact"
                icon
                aria-label={m.mail_compose_remove_kept_part({ part: kept.part })}
                onclick={() => removeKeptPart(kept.part)}
              >
                <X size={16} />
              </Button>
            </li>
          {/each}
          {#if draft.forwardedParts.some((p) => p.messageId !== OWN_DRAFT)}
            <li class="text-text-muted px-1 py-1.5 text-sm">
              {m.mail_compose_forwarded_parts({
                count: draft.forwardedParts.filter((p) => p.messageId !== OWN_DRAFT).length,
              })}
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
