<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  /**
   * THE LIVE CHAT, DRAWN (WP-L6): the lines over the bottom of the video and, for a viewer who may
   * write, the composer under them. Presentational - every decision is `LiveChatSession`
   * (`$lib/live/liveChat.ts`); this file draws its lines and calls back.
   *
   * Plain text only (C15): a line is a text node with its emoji drawn as Noto SVG (`EmojiText`),
   * never markup, never a link. The list is a `log` live region, so a screen reader reads new lines
   * politely. `canModerate` (the broadcaster, or staff) adds a hide button to every line not one's
   * own (C14); `report` (a viewer) adds a flag to every line not one's own; hiding one's own line is the same route, offered too.
   */
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { ArrowDown, EyeOff, Flag, RotateCcw, SendHorizontal, Trash2 } from '@lucide/svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import { isAtBottom, onLinesAdded } from '$lib/live/chatScroll';
  import { getUserDisplayNameSync, resolveUserDisplayName } from '$lib/utils/users/displayName';
  import type { LiveChatLine, LiveChatSendFailure } from '$lib/live/liveChat';
  import { LIVE_CHAT_V1_MAX_CHARS } from '$lib/live/liveChatCrypto';
  import { m } from '$lib/paraglide/messages';
  import MentionComposerInput from '$lib/components/shared/MentionComposerInput.svelte';
  import LiveChatLineText from './LiveChatLineText.svelte';
  import { liveAudienceFilter, liveMentionRoster, mentionsViewer } from '$lib/live/liveMention';
  import { currentUserId } from '$lib/stores/userState.svelte';

  interface Props {
    lines: readonly LiveChatLine[];
    /** Whether the composer is shown: the key is held and the account known. */
    canWrite: boolean;
    /** The server's longest message, or null before the limits arrived (the v1 bound applies). */
    maxChars: number | null;
    /** The chat is kept with the replay (the server's switch): the fixed notice is drawn under the composer. */
    replayChatKept?: boolean;
    /** The broadcaster or staff: every line gets a hide button. */
    canModerate?: boolean;
    /** The live's broadcaster: that account's lines carry the host badge. Absent: no badge. */
    hostId?: string | null;
    send(text: string): Promise<LiveChatSendFailure | null>;
    retry(clientId: string): void;
    discard(clientId: string): void;
    hide(messageId: string): void;
    /** Report one line of someone else's (a viewer's flag); absent where reporting is not offered. */
    report?(line: LiveChatLine): void;
    /**
     * Which of these accounts a mention in this live may reach (the server's audience). Absent: the
     * `@` picker suggests only the people the chat has shown.
     */
    audienceOf?(ids: string[]): Promise<string[]>;
  }

  let {
    lines,
    canWrite,
    maxChars,
    canModerate = false,
    replayChatKept = false,
    hostId = null,
    send,
    retry,
    discard,
    hide,
    report,
    audienceOf,
  }: Props = $props();

  let draft = $state('');
  let composerError = $state<string | null>(null);
  let list = $state<HTMLOListElement | null>(null);
  /** Authors whose name was asked for once - the cache is reactive and fills the lines itself. */
  const asked = new SvelteSet<string>();

  $effect(() => {
    const authors = lines.map((l) => l.authorId);
    untrack(() => {
      for (const id of authors) {
        if (asked.has(id)) continue;
        asked.add(id);
        resolveUserDisplayName(id).catch((e: unknown) => {
          console.warn(`[LIVE_CHAT] the name of ${id} could not be read (${String(e)})`);
        });
      }
    });
  });

  // THE SCROLL RULE (`chatScroll.ts`): follow the newest line only when already at the bottom;
  // while reading back, count what arrived and offer the "new messages" chip.
  let pinnedToEnd = true;
  let seenCount = 0;
  let unseen = $state(0);
  /** The line whose actions are open (a tap on a line), or null. */
  let openKey = $state<string | null>(null);

  /** `@` suggests, first, the people the chat has shown (owner, 2026-11-09). */
  // The composer's bound: the v1 format's until the limits arrive, so a line typed before them can
  // never be one no viewer would draw (review of #3783).
  const composerMax = $derived(maxChars ?? LIVE_CHAT_V1_MAX_CHARS);
  const mentionRoster = $derived(liveMentionRoster(lines, hostId));
  const audienceFilter = $derived(audienceOf ? liveAudienceFilter(audienceOf) : undefined);

  const lineKey = (l: LiveChatLine) => `${l.authorId}:${l.clientId}`;

  function scrollToEnd() {
    if (list) list.scrollTop = list.scrollHeight;
  }

  $effect(() => {
    // Messages only: an arrival line is ambient and never raises the "new messages" chip.
    const count = lines.filter((l) => !l.kind).length;
    untrack(() => {
      const next = onLinesAdded(pinnedToEnd, unseen, count - seenCount);
      seenCount = count;
      unseen = next.unseen;
      if (next.follow) scrollToEnd();
    });
  });

  function onScroll() {
    if (!list) return;
    pinnedToEnd = isAtBottom(list);
    if (pinnedToEnd) unseen = 0;
  }

  function jumpToNewest() {
    pinnedToEnd = true;
    unseen = 0;
    scrollToEnd();
  }

  /** A tap on a line opens or closes its actions; an action closes them. */
  function toggleActions(key: string) {
    openKey = openKey === key ? null : key;
  }

  /** The words for a failure - the ONE mapping, the panel's and the composer's. */
  function failureText(failure: LiveChatSendFailure): string {
    switch (failure) {
      case 'empty':
        return m.live_chat_failed_empty();
      case 'too-long':
        return m.live_chat_failed_too_long({ max: composerMax });
      case 'too-fast':
        return m.live_chat_failed_too_fast();
      case 'network':
        return m.live_chat_failed_network();
      case 'muted':
        return m.live_chat_failed_muted();
      case 'removed':
        return m.live_chat_failed_removed();
      case 'ended':
        return m.live_chat_failed_ended();
      case 'refused':
        return m.live_chat_failed_refused();
      case 'unreadable':
        return m.live_chat_failed_unreadable();
      case 'withheld':
        // Never drawn: a withheld send leaves no line, and the viewer mounts no panel while the
        // chat is withheld (the comments rule: nothing hinting at a hidden discussion).
        return m.live_chat_failed_refused();
    }
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    await sendDraft();
  }

  /** Enter sends, as the plain field it replaced did; a composing IME's Enter and Shift+Enter do not. */
  function onComposerKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (draft.trim() !== '') void sendDraft();
  }

  async function sendDraft() {
    const text = draft;
    composerError = null;
    // The reader's own line is always shown: sending is the one thing that returns to the bottom.
    pinnedToEnd = true;
    // The field empties at once: the line is drawn as pending, and a failure stays on THAT line.
    draft = '';
    const failure = await send(text);
    if (failure === 'empty' || failure === 'too-long') {
      draft = text;
      composerError = failureText(failure);
    }
  }

  /** The signed-in account, read at each draw: a line that mentions it is highlighted. */
  const viewerId = $derived(currentUserId());

  function nameOf(line: LiveChatLine): string {
    if (line.mine) return m.live_chat_you();
    return getUserDisplayNameSync(line.authorId) || m.live_chat_someone();
  }
</script>

<section
  class="pointer-events-auto relative flex max-h-[calc((100vh_-_var(--keyboard-occlusion-bottom,0px))_*_0.38)] w-full max-w-md flex-col gap-2"
  aria-label={m.live_chat_label()}
  data-live-chat
>
  <!-- NO BOX (owner, 2026-10-31, "like Instagram Live"): lines float over the video in white with a
       shadow, each with its author's avatar. The list scrolls, the newest at the bottom, fading out
       at its top edge. A line is tapped for its actions (report, hide, retry): that is where the
       old always-visible eye-off button went. -->
  <ol
    bind:this={list}
    onscroll={onScroll}
    class="live-chat-list flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain pt-6"
    role="log"
    aria-live="polite"
    aria-relevant="additions"
  >
    {#each lines as line (lineKey(line))}
      {#if line.kind === 'arrival'}
        <!-- "X a rejoint" (owner, 2026-11-07): a server observation, never tapped for actions. -->
        <li
          class="live-chat-line live-chat-arrival flex items-center gap-2 text-xs"
          data-live-chat-arrival
        >
          <span class="shrink-0" aria-hidden="true">
            <Avatar userId={line.authorId} size="xs" />
          </span>
          <span class="min-w-0 flex-1 break-words">
            <bdi class="font-semibold">{nameOf(line)}</bdi>
            {m.live_chat_arrival()}
          </span>
        </li>
      {:else if line.kind === 'arrivals-more'}
        <li class="live-chat-line live-chat-arrival ps-8 text-xs" data-live-chat-arrivals-more>
          {line.more === 1
            ? m.live_chat_arrivals_more_one()
            : m.live_chat_arrivals_more_other({ count: line.more ?? 0 })}
        </li>
      {:else}
        {const key = $derived(lineKey(line))}
        {const id = $derived(line.id)}
        {const canReport = $derived(
          !!report && !line.mine && id !== null && line.status !== 'failed'
        )}
        {const canHide = $derived(canModerate && id !== null && line.status !== 'failed')}
        {const hasActions = $derived(canReport || canHide)}
        {const mentioned = $derived(mentionsViewer(line.text, viewerId))}
        <li
          class={[
            'live-chat-line text-sm text-white',
            { 'live-chat-line-mentioned': mentioned, 'opacity-60': line.status === 'pending' },
          ]}
          data-live-chat-line={line.id ?? 'pending'}
          data-live-chat-status={line.status}
        >
          {#snippet body()}
            <span class="shrink-0" aria-hidden="true">
              <Avatar userId={line.authorId} size="xs" />
            </span>
            <span class="min-w-0 flex-1 break-words">
              <bdi class="font-bold">{nameOf(line)}</bdi>
              {#if hostId !== null && line.authorId === hostId.toLowerCase()}
                <span class="live-chat-host" data-live-chat-host>{m.live_chat_host()}</span>
              {/if}
              <!-- ONE run: a live chat line is one line (the composer is single-line), so line
                   breaks a modified client sealed collapse instead of stacking over the video
                   (review G7, 2026-11-17). -->
              <bdi class="whitespace-normal" dir="auto"><LiveChatLineText text={line.text} /></bdi>
              {#if line.status === 'pending'}
                <span class="sr-only">{m.live_chat_pending()}</span>
              {/if}
              {#if line.status === 'failed' && line.failure}
                <span
                  class="text-banner-notice mt-0.5 block text-xs"
                  data-live-chat-failure={line.failure}
                >
                  {failureText(line.failure)}
                </span>
              {/if}
            </span>
          {/snippet}

          {#if hasActions}
            <Button
              variant="bare"
              class="flex w-full items-start gap-2 rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-white"
              aria-expanded={openKey === key}
              aria-label={m.live_chat_line_actions({ name: nameOf(line) })}
              onclick={() => toggleActions(key)}
              data-live-chat-line-toggle
            >
              {@render body()}
            </Button>
            {#if openKey === key}
              <div class="mt-1 flex gap-2 ps-8" data-live-chat-actions>
                {#if canReport}
                  <Button
                    variant="bare"
                    class="live-chat-action"
                    aria-label={m.live_chat_report({ name: nameOf(line) })}
                    onclick={() => {
                      openKey = null;
                      report?.(line);
                    }}
                    data-live-chat-report
                  >
                    <Flag size={14} />
                    {m.live_chat_action_report()}
                  </Button>
                {/if}
                {#if canHide && id !== null}
                  <Button
                    variant="bare"
                    class="live-chat-action"
                    aria-label={m.live_chat_hide({ name: nameOf(line) })}
                    onclick={() => {
                      openKey = null;
                      hide(id);
                    }}
                    data-live-chat-hide
                  >
                    <EyeOff size={14} />
                    {m.live_chat_action_hide()}
                  </Button>
                {/if}
              </div>
            {/if}
          {:else}
            <div class="flex items-start gap-2">
              {@render body()}
              {#if line.status === 'failed'}
                {#if line.failure === 'too-fast' || line.failure === 'network'}
                  <Button
                    variant="bare"
                    class="ui-icon-button shrink-0 rounded-full outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white"
                    aria-label={m.live_chat_retry()}
                    title={m.live_chat_retry()}
                    onclick={() => retry(line.clientId)}
                    data-live-chat-retry
                  >
                    <RotateCcw size={18} />
                  </Button>
                {/if}
                <Button
                  variant="bare"
                  class="ui-icon-button shrink-0 rounded-full outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white"
                  aria-label={m.live_chat_discard()}
                  title={m.live_chat_discard()}
                  onclick={() => discard(line.clientId)}
                  data-live-chat-discard
                >
                  <Trash2 size={18} />
                </Button>
              {/if}
            </div>
          {/if}
        </li>
      {/if}
    {/each}
  </ol>

  {#if unseen > 0}
    <Button
      variant="bare"
      class="live-chat-glass absolute start-1/2 bottom-14 inline-flex min-h-9 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-white"
      onclick={jumpToNewest}
      data-live-chat-new
    >
      <ArrowDown size={14} strokeWidth={2.5} />
      {m.live_chat_new_messages()}
    </Button>
  {/if}

  {#if canWrite}
    <!-- Over a live the glass is ALWAYS light-on-dark, whatever the theme: dark text on a dark picture is unreadable (`.live-chat-glass` below, the glass of app.css on dark tokens). -->
    <form
      class="live-chat-glass flex min-h-11 items-center gap-1 rounded-full ps-4 pe-1"
      onsubmit={submit}
      data-live-chat-composer
    >
      <!-- One line, with the shared `@` picker (owner, 2026-11-09): the people the chat has shown
           first, then anyone the live's audience holds. The typed `@[id]` token is the text's. -->
      <div
        class="live-chat-field relative min-w-0 flex-1"
        role="group"
        aria-label={m.live_chat_input_label()}
        aria-describedby={composerError !== null ? 'live-chat-composer-error' : undefined}
        data-live-chat-input
      >
        <MentionComposerInput
          bind:value={draft}
          singleLine
          maxlength={composerMax}
          placeholder={m.live_chat_placeholder()}
          {mentionRoster}
          mentionAudienceFilter={audienceFilter}
          class="min-w-0"
          editorClass="py-2.5 text-sm text-white"
          minHeight="2.5rem"
          onkeydown={onComposerKeydown}
        />
      </div>
      <Button
        variant="bare"
        type="submit"
        class="ui-icon-button bg-accent text-on-accent shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-50"
        aria-label={m.live_chat_send()}
        title={m.live_chat_send()}
        disabled={draft.trim() === ''}
        data-live-chat-send
      >
        <SendHorizontal size={18} />
      </Button>
    </form>
    {#if replayChatKept}
      <p class="text-xs text-white/70" data-live-chat-replay-notice>
        {m.live_chat_replay_notice()}
      </p>
    {/if}
    {#if composerError !== null}
      <p id="live-chat-composer-error" class="text-banner-notice text-xs" role="alert">
        {composerError}
      </p>
    {/if}
  {/if}
</section>

<style>
  /* The oldest lines fade out at the top, over the video, rather than ending on a hard edge. */
  .live-chat-list {
    mask-image: linear-gradient(to bottom, transparent 0, var(--color-cn-scrim) 2.5rem);
  }
  /* White on a moving picture, Instagram-live style: medium weight (names stay bold) and a double
     shadow - a tight edge and a soft halo - keep a line legible on a bright frame. The dark
     gradient under the whole bottom block is the viewer's. */
  .live-chat-line {
    font-weight: 500;
    text-shadow:
      0 0.0625rem 0.125rem color-mix(in srgb, var(--color-cn-scrim) 90%, transparent),
      0 0 0.5rem color-mix(in srgb, var(--color-cn-scrim) 70%, transparent);
  }
  /* A line that mentions the viewer is lifted (owner, 2026-11-09): a tint and an edge, so it is found
     again when the chat scrolls - no motion, nothing that needs a reduced-motion rule. */
  .live-chat-line-mentioned {
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--color-cn-yellow) 18%, transparent);
    box-shadow: inset 0.1875rem 0 0 var(--color-cn-yellow);
    padding-inline-start: 0.375rem;
  }
  /* The picker's editor is a contenteditable: its placeholder is the field's, light on the glass. */
  .live-chat-field :global(.mention-composer-placeholder) {
    color: color-mix(in srgb, white 70%, transparent);
  }
  /* An arrival is quieter than a message: smaller (`text-xs` in markup) and a little dimmer. */
  .live-chat-arrival {
    color: color-mix(in srgb, white 80%, transparent);
    font-weight: 400;
  }
  /* The broadcaster's lines are marked: a small amber pill after the name. */
  .live-chat-host {
    display: inline-block;
    border-radius: 999px;
    background: var(--color-accent);
    color: var(--color-cn-ink);
    padding: 0 0.375rem;
    font-size: var(--text-xs);
    font-weight: 700;
    text-shadow: none;
    vertical-align: baseline;
  }
  /* The shared glass recipe (`.glass-chrome`: blur, saturate, a hairline edge) on DARK tokens, fixed
     for the live whatever the theme: the picture behind is the video, never the theme's surface. */
  :global(.live-chat-glass) {
    background: color-mix(in srgb, var(--color-cn-scrim) 45%, transparent);
    -webkit-backdrop-filter: blur(18px) saturate(180%);
    backdrop-filter: blur(18px) saturate(180%);
    border: 1px solid color-mix(in srgb, white 22%, transparent);
    color: white;
  }
  :global(.live-chat-action) {
    display: inline-flex;
    min-height: 2rem;
    align-items: center;
    gap: 0.25rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-cn-scrim) 55%, transparent);
    padding: 0 0.75rem;
    font-size: var(--text-xs);
    font-weight: 600;
    text-shadow: none;
  }
</style>
