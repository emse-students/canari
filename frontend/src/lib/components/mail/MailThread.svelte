<script lang="ts">
  /**
   * A CONVERSATION OPENED (mockup "Lecture d'un fil", the desktop's third column).
   *
   * Loaded whole (`MailApi.conversation`) and laid out chronologically (`threadLayout`, owner, 2026-12-10):
   * the first message folded to a line, a "N messages" block for two or more read ones between, the last
   * message open at the bottom with every unread one, the view opening on the last. The account's own
   * answers (Sent) are part of it; what each message quotes sits behind a "..." toggle. An unread
   * conversation is marked read as it opens - one call, through the store, so the list and the
   * badge follow. Its read and flag state follow EVERY action the server applied to it, whoever
   * pressed it (`MailStore.onActed`), so the star and the bar always offer the opposite of what it
   * is. The HTML body is sandboxed (`MailHtmlFrame`, D9); a text body is text.
   */
  import { untrack } from 'svelte';
  import {
    ChevronDown,
    Download,
    Ellipsis,
    FileText,
    Forward,
    LoaderCircle,
    Reply,
    ReplyAll,
    Star,
    TriangleAlert,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MailSenderAvatar from './MailSenderAvatar.svelte';
  import MailActionBar from './MailActionBar.svelte';
  import MailHtmlFrame from './MailHtmlFrame.svelte';
  import MailReactionChips from './MailReactionChips.svelte';
  import MailReactionPicker from './MailReactionPicker.svelte';
  import { MAIL_REACTION_EMOJIS, reactionSuid, reactionTarget } from '$lib/mail/mailReactionSend';
  import { foldReactions, logFoldReport } from '$lib/mail/mailReaction';
  import MailStatePanel from './MailStatePanel.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { MailClient } from '$lib/mail/mailClient.svelte';
  import { classifyMailFailure, MailError } from '$lib/mail/mailErrors';
  import { conversationAfter } from '$lib/mail/mailStore.svelte';
  import { mailErrorRetryable, mailErrorText } from '$lib/mail/mailErrorText';
  import {
    attachmentViewKind,
    displayNameOf,
    foldRecipients,
    isSelf,
    mailFullDate,
    mailListDate,
  } from '$lib/mail/mailFormat';
  import { isInlineImagePart } from '$lib/mail/mailHtml';
  import { replyMessage } from '$lib/mail/mailCompose';
  import { unsubscribeOffer } from '$lib/mail/mailUnsubscribe';
  import { openExternal } from '$lib/utils/openExternal';
  import { splitQuotedHtml, splitQuotedText } from '$lib/mail/mailQuote';
  import {
    answersThread,
    initiallyExpanded,
    scrollTargetId,
    threadLayout,
    threadMessages,
  } from '$lib/mail/mailThread';
  import type {
    AttachmentRef,
    MailConversation,
    MailMessage,
    OutgoingMessage,
  } from '$lib/mail/mailTypes';
  import type { MailUiAction } from '$lib/mail/mailView';
  import { formatFileSize } from '$lib/utils/fileSize';
  import MailAttachmentViewer from './MailAttachmentViewer.svelte';
  import { AttachmentViewer, attachmentBlob } from '$lib/mail/mailAttachmentView.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  /** What a message quotes: its own part (html or text) and the quoted tail (text only). */
  interface MessageQuote {
    quoted: boolean;
    html: string;
    text: string;
    tail: string;
  }

  interface Props {
    client: MailClient;
    conversationId: string;
    /** The account's addresses ("moi"). */
    self: readonly string[];
    canArchive: boolean;
    /** Draws the back arrow (the narrow layout, where the thread replaces the list). */
    showBack: boolean;
    onBack: () => void;
    /** An action on this conversation (the screen applies it, then closes the thread if it left). */
    onAction: (action: MailUiAction, ids: string[]) => void;
    onMore: (ids: string[], flagged: boolean) => void;
    /** Reply, reply all, forward. */
    onCompose: (kind: 'reply' | 'reply_all' | 'forward', message: MailMessage) => void;
    /** A `mailto:` link of a mail was pressed: a new message, prefilled from it. */
    onComposeMessage: (initial: OutgoingMessage) => void;
    /** An emoji reaction to a message (sent to its sender only, through the undo window). */
    onReact: (message: MailMessage, emoji: string) => void;
  }

  let {
    client,
    conversationId,
    self,
    canArchive,
    showBack,
    onBack,
    onAction,
    onMore,
    onCompose,
    onComposeMessage,
    onReact,
  }: Props = $props();

  let conversation = $state<MailConversation | null>(null);
  let failure = $state<MailError | null>(null);
  let loading = $state(false);
  let expanded = $state<ReadonlySet<string>>(new Set());
  /** The folded middle block was opened. */
  let showMiddle = $state(false);
  /** The messages whose quoted history is shown. */
  let quotesOpen = $state<ReadonlySet<string>>(new Set());
  let scroller = $state<HTMLElement | null>(null);
  /** The messages whose whole recipients line is open (folded to "à A, B et N autres" otherwise). */
  let recipientsOpen = $state<ReadonlySet<string>>(new Set());

  function toggleRecipients(id: string) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a copy, assigned whole to the state
    const next = new Set(recipientsOpen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    recipientsOpen = next;
  }

  /** "Réessayer": on a new connection (`MailSession.restartConnection`), then the thread again. */
  async function retry(): Promise<void> {
    // Shown offline, a retry is the mailbox trying to open; online, a new connection.
    if (client.store.offline) await client.warmUp();
    else client.session.restartConnection('a retry after a failure');
    return load(conversationId);
  }

  /** Draws `opened`: the last message and the unread ones open, the rest folded. */
  function show(opened: MailConversation) {
    conversation = opened;
    // The fold is pure (it runs in a derived); what it kept and why is logged ONCE, here, per load.
    const openedFold = foldReactions(threadMessages(opened.messages));
    logFoldReport(openedFold.report);
    expanded = initiallyExpanded(openedFold.messages);
    showMiddle = false;
    quotesOpen = new Set();
  }

  /**
   * The copy kept on this device is drawn FIRST (`MailStore.keptThread`, decision 14), then the
   * server's answer replaces it and is kept in turn. Shown offline (no session), the copy is all there
   * is: no call is made, and a thread never kept says the mailbox is out of reach.
   */
  async function load(id: string) {
    Log.d('MAIL-UI', 'thread open');
    loading = true;
    failure = null;
    const generation = client.session.generation;
    const kept = await client.store.keptThread(id);
    if (id !== conversationId) return;
    if (kept && !conversation) {
      Log.d('MAIL-UI', 'thread drawn from the copy kept on this device');
      show(kept);
    }
    if (client.store.offline) {
      loading = false;
      if (!kept) failure = new MailError('transport', 'offline-not-kept');
      // Owed by the outbox: the thread turns read through `onActed`, like online.
      if (kept?.messages.some((msg) => msg.flags.unread)) void markRead(id);
      return;
    }
    try {
      const opened = await client.api.conversation(id);
      if (id !== conversationId) return;
      show(opened);
      client.store.keepThread(opened, generation);
      // The thread turns read through `onActed`, like any other action on it.
      if (opened.messages.some((msg) => msg.flags.unread)) await markRead(id);
    } catch (err) {
      if (id !== conversationId) return;
      failure = classifyMailFailure(err);
      Log.w('MAIL-UI', `the thread did not open (${failure.kind})`);
    } finally {
      if (id === conversationId) loading = false;
    }
  }

  /**
   * The server accepted a send that answers a message of THIS thread: the conversation is read again,
   * so the answer (Sent) draws without closing and reopening. The server's answer is the source, no
   * optimistic copy; a message already drawn stays folded or open as the reader left it, the new ones
   * open. A failure is logged and leaves the thread as drawn (the next open reads it anyway).
   */
  async function refreshAfterSend(id: string) {
    Log.d('MAIL-UI', 'a send answered this thread - it is read again');
    try {
      const opened = await client.api.conversation(id);
      if (id !== conversationId || !conversation) return;
      const known = new Set(conversation.messages.map((msg) => msg.id));
      const added = opened.messages.filter((msg) => !known.has(msg.id)).map((msg) => msg.id);
      const [wasOpen, middle, quotesWas] = [expanded, showMiddle, quotesOpen];
      // The same path as a load (fold report included); then what the reader had open stays open
      // and the new messages open.
      show(opened);
      expanded = new Set([...expanded, ...wasOpen, ...added]);
      showMiddle = middle;
      quotesOpen = quotesWas;
      // A re-read scrolls to the newest message (the reply): the once-per-thread marker is lifted.
      scrolledFor = null;
      client.store.keepThread(opened, client.session.generation);
    } catch (err) {
      Log.w(
        'MAIL-UI',
        `the thread was not read again after a send (${classifyMailFailure(err).kind})`
      );
    }
  }

  async function markRead(id: string) {
    try {
      await client.store.act('read', [id]);
    } catch (err) {
      Log.w('MAIL-UI', `the thread was not marked read (${classifyMailFailure(err).kind})`);
    }
  }

  $effect(() => {
    const id = conversationId;
    untrack(() => {
      conversation = null;
      void load(id);
    });
  });

  $effect(() =>
    client.outbox.onEvent((event) => {
      if (event.kind !== 'send_answered' || !conversation) return;
      if (!answersThread(conversation.messages, event.origin)) {
        Log.d('MAIL-UI', 'a send was answered, not of this thread - nothing read again');
        return;
      }
      void refreshAfterSend(conversation.id);
    })
  );

  $effect(() =>
    client.store.onActed((op, ids) => {
      if (!conversation || !ids.includes(conversation.id)) return;
      Log.d('MAIL-UI', `the open thread follows ${op}`);
      conversation = conversationAfter(conversation, op);
    })
  );

  /**
   * ONE grid for every message, folded or open (owner, 2026-12-14, Gmail's conversation view): the
   * same outer inset, this avatar at the same x, then the name column. Bodies and the quote pill
   * start at the inset, not under the name.
   */
  const AVATAR_CLASS = 'h-10 w-10 shrink-0 rounded-full text-sm';

  /** Oldest first, Sent included, Trash and Junk out, one copy per Message-ID. */
  const folded = $derived(foldReactions(threadMessages(conversation?.messages ?? [])));
  const messages = $derived(folded.messages);

  /** The sender's own "unsubscribe" (`List-Unsubscribe`): a prefilled mail to send, or its https page. */
  function unsubscribe(message: MailMessage) {
    const target = unsubscribeOffer(message);
    if (target === null) return;
    Log.d('MAIL-UI', `unsubscribe pressed (${target.kind})`);
    if (target.kind === 'mailto') onComposeMessage(target.message);
    else void openExternal(target.url, { siteHandoff: false });
  }

  /**
   * The R, A and F keys: reply, reply all or forward the LAST message, as the buttons in each message's
   * header do. Resolves `false` while the thread is not drawn yet (nothing to answer: logged).
   */
  export function composeNewest(kind: 'reply' | 'reply_all' | 'forward'): boolean {
    const newest = messages.at(-1);
    if (!newest) {
      Log.d('MAIL-UI', `${kind} key: the thread is not drawn yet - nothing to answer`);
      return false;
    }
    onCompose(kind, newest);
    return true;
  }
  /**
   * Whether "Reply all" differs from "Reply": decided by `replyMessage` itself (the ONE implementation,
   * which drops the account and its aliases), so it never disagrees with what the button then does.
   */
  function offersReplyAll(message: MailMessage): boolean {
    const account = { address: self[0] ?? '', aliases: self.slice(1) };
    return replyMessage(message, 'reply_all', account).cc.length > 0;
  }
  const anyUnread = $derived(messages.some((msg) => msg.flags.unread));
  const flagged = $derived(messages.some((msg) => msg.flags.flagged));
  const layout = $derived(threadLayout(messages, expanded, showMiddle));
  /** What each message quotes, found once per message. */
  const quotes = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- built whole inside a derived, never mutated after
    const found = new Map<string, MessageQuote>();
    for (const msg of messages) {
      if (msg.html !== null) {
        const split = splitQuotedHtml(msg.html);
        found.set(msg.id, { quoted: split.quoted, html: split.visible, text: '', tail: '' });
      } else {
        const split = splitQuotedText(msg.text ?? msg.fragment);
        found.set(msg.id, {
          quoted: split.quoted !== '',
          html: '',
          text: split.visible,
          tail: split.quoted,
        });
      }
    }
    return found;
  });

  function toggleQuote(id: string) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a copy, assigned whole to the state
    const next = new Set(quotesOpen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    quotesOpen = next;
    Log.d('MAIL-UI', `quoted history ${next.has(id) ? 'shown' : 'hidden'}`);
  }

  /** The thread id the view was last scrolled for: a plain marker, so an update never re-scrolls. */
  let scrolledFor: string | null = null;

  /** The view opens on the last message (its top), ONCE per thread id: markRead or a star must not jump it back. */
  $effect(() => {
    const target = scrollTargetId(messages);
    if (!target || !scroller || scrolledFor === conversationId) return;
    if (conversation?.id !== conversationId) return; // a stale thread kept while the next loads
    const el = scroller.querySelector(`[data-mail-message-id="${CSS.escape(target)}"]`);
    if (!el) return;
    scrolledFor = conversationId;
    Log.d('MAIL-UI', 'thread scrolled to the last message');
    el.scrollIntoView?.({ block: 'start' });
  });

  function toggleExpanded(id: string) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a copy, assigned whole to the state
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded = next;
  }

  /** The recipients line: whole when open, else the first names and a count of the others. */
  function recipientsLine(message: MailMessage, open: boolean): string {
    const names = [...message.to, ...message.cc].map((a) =>
      isSelf(a, self) ? m.mail_sender_me() : displayNameOf(a)
    );
    if (!names.length) return '';
    if (open) {
      const full = (list: MailMessage['to']) =>
        list
          .map((a) => (isSelf(a, self) ? m.mail_sender_me() : displayNameOf(a)) + ` <${a.address}>`)
          .join(', ');
      const lines: string[] = [m.mail_to_line({ names: full(message.to) })];
      if (message.cc.length) lines.push(`${m.mail_compose_cc()} : ${full(message.cc)}`);
      return lines.join('\n');
    }
    const folded = foldRecipients(names);
    return folded.others > 0
      ? m.mail_to_more({ names: folded.shown.join(', '), count: folded.others })
      : m.mail_to_line({ names: folded.shown.join(', ') });
  }

  /** Fetches an attachment's bytes as a typed blob; a failure is reported and logged, never thrown. */
  async function fetchAttachment(attachment: AttachmentRef): Promise<Blob | null> {
    try {
      const bytes = await client.api.download(attachment);
      return attachmentBlob(bytes, attachment.contentType);
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `attachment fetch failed (${kind})`);
      showToast(mailErrorText(kind));
      return null;
    }
  }

  /**
   * The emoji this account already reacted with on `message`, from the two durable facts: the outbox's
   * ledger of reactions the mailbox answered, and the account's own chip in the folded thread (a
   * reaction sent from another device, or before this one remembered). Never a timer, never the
   * pending pill.
   */
  function sentEmojis(message: MailMessage): string[] {
    const header = message.messageIdHeader?.trim();
    const ledger = header
      ? MAIL_REACTION_EMOJIS.filter((e) => client.outbox.reactionSent(reactionSuid(header, e)))
      : [];
    const chips = (folded.chips.get(message.id) ?? [])
      .filter((chip) => chip.emoji && chip.from.some((who) => isSelf(who, self)))
      .map((chip) => chip.emoji as string);
    return [...new Set([...ledger, ...chips])];
  }

  /** A pick on the picker: an emoji already sent is never sent again, whatever the picker showed. */
  function react(message: MailMessage, emoji: string) {
    if (sentEmojis(message).includes(emoji)) {
      Log.i('MAIL-UI', 'a reaction already sent was picked again - not sent');
      return;
    }
    onReact(message, emoji);
  }

  /** The viewer and the save path, shared with the composer (`mailAttachmentView.svelte.ts`). */
  const attachmentViewer = new AttachmentViewer();

  // Teardown only: a thread closed while a viewer is open must not leak its object URL.
  $effect(() => () => attachmentViewer.close());

  /** Saves one attachment through the one reporting path every download uses. */
  async function download(message: MailMessage, index: number) {
    const attachment = message.attachments[index];
    Log.i('MAIL-UI', 'attachment save started');
    const blob = await fetchAttachment(attachment);
    if (!blob) return;
    await attachmentViewer.save(blob, attachment.filename);
  }

  /** Opens an attachment in the viewer the app already has for its type, without saving it. */
  async function openAttachment(message: MailMessage, index: number) {
    const attachment = message.attachments[index];
    Log.i('MAIL-UI', 'attachment open started');
    const blob = await fetchAttachment(attachment);
    if (!blob) return;
    await attachmentViewer.open(blob, attachment.filename, attachment.contentType);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col" data-mail-thread>
  {#if showBack}
    <!-- The phone keeps a top app bar (back and actions): there is no room beside the subject. -->
    <MailActionBar
      mode="thread"
      {anyUnread}
      {canArchive}
      {showBack}
      {onBack}
      onAction={(action) => onAction(action, [conversationId])}
      onMore={() => onMore([conversationId], flagged)}
    />
  {/if}

  <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4" bind:this={scroller}>
    {#if failure && !conversation}
      <MailStatePanel
        Icon={TriangleAlert}
        tone="error"
        title={mailErrorText(failure.kind)}
        onRetry={mailErrorRetryable(failure.kind) ? () => void retry() : undefined}
        busy={loading}
      />
    {:else if !conversation}
      <div class="flex justify-center py-10" role="status">
        <LoaderCircle size={24} class="text-text-muted animate-spin" aria-hidden="true" />
        <span class="sr-only">{m.mail_loading()}</span>
      </div>
    {:else}
      <div class="flex items-start gap-2 py-3">
        <h1
          class="text-text-main flex-1 break-words {showBack
            ? 'font-display text-2xl font-semibold'
            : 'pt-2 text-xl font-bold'}"
        >
          {conversation.subject || m.mail_no_subject()}
        </h1>
        <Button
          variant="ghost"
          icon
          aria-label={flagged ? m.mail_action_unflag() : m.mail_action_flag()}
          aria-pressed={flagged}
          onclick={() => onAction(flagged ? 'unflag' : 'flag', [conversationId])}
        >
          <Star size={22} class={flagged ? 'text-accent-icon fill-current' : ''} />
        </Button>
        {#if !showBack}
          <!-- Wide: the actions sit in the subject's row, so no empty toolbar band tops the pane. -->
          <MailActionBar
            mode="thread"
            inline
            {anyUnread}
            {canArchive}
            showBack={false}
            {onBack}
            onAction={(action) => onAction(action, [conversationId])}
            onMore={() => onMore([conversationId], flagged)}
          />
        {/if}
      </div>

      <div class="divide-cn-border flex flex-col divide-y" data-mail-thread-list>
        {#each layout as item, i (item.kind === 'gap' ? `gap-${i}` : item.message.id)}
          {#if item.kind === 'gap'}
            <div class="py-3" data-mail-thread-gap-row>
              <Button
                variant="soft"
                size="compact"
                class="rounded-full"
                onclick={() => (showMiddle = true)}
                data-mail-thread-gap
              >
                {m.mail_thread_hidden_messages({ count: item.count })}
              </Button>
            </div>
          {:else}
            {const message = $derived(item.message)}
            {const quote = $derived(quotes.get(message.id))}
            {const quoteShown = $derived(quotesOpen.has(message.id))}
            {const sender = $derived(message.from)}
            {const senderName = $derived(
              sender
                ? isSelf(sender, self)
                  ? m.mail_sender_me()
                  : displayNameOf(sender)
                : m.mail_sender_unknown()
            )}
            {#if !expanded.has(message.id)}
              <Button
                variant="bare"
                class="flex w-full items-center gap-3 py-3 text-left"
                onclick={() => toggleExpanded(message.id)}
                data-mail-message-folded
              >
                <MailSenderAvatar
                  address={sender?.address ?? null}
                  name={senderName}
                  seed={message.id}
                  class={AVATAR_CLASS}
                />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="text-text-main text-fade text-sm font-bold">{senderName}</span>
                  <span class="text-text-muted text-fade text-sm">{message.fragment}</span>
                </span>
                <MailReactionChips chips={folded.chips.get(message.id) ?? []} {self} compact />
                <span class="text-text-muted shrink-0 text-xs">
                  {mailListDate(message.date, Date.now())}
                </span>
              </Button>
            {:else}
              <article
                class="flex flex-col gap-3 py-3"
                data-mail-message
                data-mail-message-id={message.id}
              >
                <div class="flex items-start gap-3">
                  <MailSenderAvatar
                    address={sender?.address ?? null}
                    name={senderName}
                    seed={message.id}
                    class={AVATAR_CLASS}
                  />
                  <div class="flex min-w-0 flex-1 flex-col">
                    <Button
                      variant="bare"
                      class="flex min-w-0 flex-col text-left"
                      onclick={() => toggleExpanded(message.id)}
                      aria-expanded="true"
                    >
                      <span class="flex items-baseline gap-2">
                        <span
                          class="text-text-main text-fade min-w-0 flex-1 text-base font-extrabold"
                        >
                          {senderName}
                        </span>
                        <span class="text-text-muted shrink-0 text-xs">
                          {mailFullDate(message.date)}
                        </span>
                      </span>
                      {#if sender}
                        <span class="text-text-muted text-fade text-xs">{sender.address}</span>
                      {/if}
                    </Button>
                    {#if recipientsLine(message, false)}
                      {const open = $derived(recipientsOpen.has(message.id))}
                      <Button
                        variant="bare"
                        class="text-text-muted flex min-w-0 items-start gap-1 text-left text-xs"
                        onclick={() => toggleRecipients(message.id)}
                        aria-expanded={open}
                        data-mail-recipients-toggle
                      >
                        <span class={open ? 'break-words whitespace-pre-line' : 'text-fade'}>
                          {recipientsLine(message, open)}
                        </span>
                        <ChevronDown
                          size={14}
                          class="mt-px shrink-0 {open ? 'rotate-180' : ''}"
                          aria-hidden="true"
                        />
                      </Button>
                    {/if}
                  </div>
                  <div class="flex shrink-0 items-center" data-mail-message-actions>
                    <Button
                      variant="ghost"
                      icon
                      aria-label={m.mail_reply()}
                      title={m.mail_reply()}
                      onclick={() => onCompose('reply', message)}
                    >
                      <Reply size={20} />
                    </Button>
                    {#if offersReplyAll(message)}
                      <Button
                        variant="ghost"
                        icon
                        aria-label={m.mail_reply_all()}
                        title={m.mail_reply_all()}
                        onclick={() => onCompose('reply_all', message)}
                      >
                        <ReplyAll size={20} />
                      </Button>
                    {/if}
                    <Button
                      variant="ghost"
                      icon
                      aria-label={m.mail_forward()}
                      title={m.mail_forward()}
                      onclick={() => onCompose('forward', message)}
                    >
                      <Forward size={20} />
                    </Button>
                    {#if reactionTarget(message, self).ok}
                      <MailReactionPicker
                        sent={sentEmojis(message)}
                        onPick={(emoji) => react(message, emoji)}
                      />
                    {/if}
                  </div>
                </div>

                {#if unsubscribeOffer(message) !== null}
                  <Button
                    variant="link"
                    class="self-start"
                    onclick={() => unsubscribe(message)}
                    data-mail-unsubscribe
                  >
                    {m.mail_unsubscribe()}
                  </Button>
                {/if}

                {#if message.html !== null}
                  <MailHtmlFrame
                    html={quote?.quoted && !quoteShown ? quote.html : message.html}
                    attachments={message.attachments}
                    api={client.api}
                    title={conversation.subject || m.mail_no_subject()}
                    onMailto={onComposeMessage}
                  />
                {:else}
                  <p class="text-text-main text-base break-words whitespace-pre-wrap">
                    {quote?.quoted ? quote.text : (message.text ?? message.fragment)}
                  </p>
                {/if}
                {#if quote?.quoted}
                  <div data-mail-quote>
                    <Button
                      variant="bare"
                      class="bg-cn-surface-alt text-text-muted hover:text-text-main flex h-6 items-center justify-center rounded-full px-3"
                      title={quoteShown ? m.mail_compose_quote_hide() : m.mail_compose_quote_show()}
                      aria-label={
                        quoteShown ? m.mail_compose_quote_hide() : m.mail_compose_quote_show()
                      }
                      aria-expanded={quoteShown}
                      data-mail-quote-toggle
                      onclick={() => toggleQuote(message.id)}
                    >
                      <Ellipsis size={16} aria-hidden="true" />
                    </Button>
                    {#if quoteShown && message.html === null}
                      <p
                        class="border-cn-border text-text-muted mt-1 border-l-2 pl-3 text-sm break-words whitespace-pre-wrap"
                        data-mail-quote-body
                      >
                        {quote.tail}
                      </p>
                    {/if}
                  </div>
                {/if}

                <MailReactionChips chips={folded.chips.get(message.id) ?? []} {self} />

                {#if message.attachments.some((a) => !isInlineImagePart(a))}
                  <ul class="flex flex-wrap gap-2">
                    {#each message.attachments as attachment, index (attachment.part)}
                      {#if !isInlineImagePart(attachment)}
                        {const openable = $derived(
                          attachmentViewKind(attachment.contentType, attachment.filename) !== null
                        )}
                        <li class="flex items-stretch gap-1">
                          <Button
                            variant="bare"
                            class="border-cn-border flex items-center gap-3 rounded-lg border py-2 pr-3 pl-2 text-left"
                            onclick={() =>
                              void (openable
                                ? openAttachment(message, index)
                                : download(message, index))
                            }
                            aria-label={
                              openable
                                ? m.mail_attachment_open({ name: attachment.filename })
                                : m.mail_attachment_download({ name: attachment.filename })
                            }
                            data-mail-attachment={openable ? 'open' : 'save'}
                          >
                            <span
                              class="bg-cn-surface-alt text-text-main flex h-9 w-9 items-center justify-center rounded-lg"
                              aria-hidden="true"
                            >
                              {#if openable}
                                <FileText size={18} />
                              {:else}
                                <Download size={18} />
                              {/if}
                            </span>
                            <span class="flex min-w-0 flex-col">
                              <span class="text-text-main text-fade max-w-48 text-sm font-bold">
                                {attachment.filename}
                              </span>
                              <span class="text-text-muted text-xs">
                                {formatFileSize(attachment.size)}
                              </span>
                            </span>
                          </Button>
                          {#if openable}
                            <Button
                              variant="bare"
                              class="border-cn-border text-text-main flex items-center rounded-lg border px-2"
                              onclick={() => void download(message, index)}
                              aria-label={m.mail_attachment_download({ name: attachment.filename })}
                              data-mail-attachment="save"
                            >
                              <Download size={18} />
                            </Button>
                          {/if}
                        </li>
                      {/if}
                    {/each}
                  </ul>
                {/if}
              </article>
            {/if}
          {/if}
        {/each}
      </div>
    {/if}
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
