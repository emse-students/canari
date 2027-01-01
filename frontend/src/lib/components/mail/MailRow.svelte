<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * ONE CONVERSATION OF THE LIST (mockups "Boîte de réception", "Sélection multiple").
   *
   * The avatar, the senders, the date, the subject, the fragment, the message count pill, the clip
   * and the star - bold while unread. A press opens it; a press on the avatar (a circle appears over it
   * on hover, desktop) selects it, and so does Ctrl/Cmd+click anywhere on the row; Shift+click selects
   * the range from the row last toggled. Once selecting, every press toggles. The swipe is the LIST's (`MailList` hears the touch once for every
   * row, `mailGestures.ts` decides); the row only paints the offset it is handed and the action
   * revealed under it.
   */
  import {
    Archive,
    Check,
    FolderInput,
    Inbox,
    Mail,
    MailOpen,
    Paperclip,
    Star,
    StarOff,
    Trash2,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MailRowFaces from './MailRowFaces.svelte';
  import { longPress } from '$lib/actions/longPress';
  import { m } from '$lib/paraglide/messages';
  import type { ConversationSummary } from '$lib/mail/mailTypes';
  import type { MailSwipeAction } from '$lib/mail/mailGestures';
  import {
    DEFAULT_MAIL_PREVIEW_LINES,
    type MailPreviewLines,
  } from '$lib/mail/mailListDensity.svelte';
  import {
    mailListDate,
    recipientFaces,
    recipientsLine,
    rowFaces,
    sendersLine,
  } from '$lib/mail/mailFormat';

  interface Props {
    conversation: ConversationSummary;
    /** The account's addresses, so its own name reads "moi". */
    self: readonly string[];
    /** The reference instant of the dates, taken once by the list. */
    now: number;
    /** How many lines the preview (subject, then the start of the body) may take: the member's setting. */
    previewLines?: MailPreviewLines;
    selected: boolean;
    /** A selection is under way: a press toggles instead of opening. */
    selecting: boolean;
    /** The conversation open beside the list (wide layout). */
    active: boolean;
    /**
     * The row is a DRAFT (the Drafts folder is listed): it names who it is addressed to, with a draft
     * marker, instead of a sender - and a press reopens it in the composer.
     */
    draft?: boolean;
    /** The swipe's drawn offset, in px (0 at rest). */
    offset: number;
    /** What letting go does now, when armed. */
    armed: MailSwipeAction | null;
    /** What the side the row is dragged toward does (the setting, in the folder listed): drawn under the row. */
    side: MailSwipeAction | null;
    onOpen: (id: string) => void;
    onToggle: (id: string) => void;
    /** Shift+click: the range from the row last toggled to this one (a plain toggle when omitted). */
    onRange?: (id: string) => void;
    /** The star: flips the flag through the screen's shared handler. */
    onFlag: (id: string) => void;
    /** The row's menu was asked (right click, long press, Menu key, Shift+F10). */
    onMenu: (id: string, anchor: HTMLElement) => void;
  }

  let {
    conversation,
    self,
    now,
    previewLines = DEFAULT_MAIL_PREVIEW_LINES,
    selected,
    selecting,
    active,
    draft = false,
    offset,
    armed,
    side,
    onOpen,
    onToggle,
    onRange = onToggle,
    onFlag,
    onMenu,
  }: Props = $props();

  /** The colour, icon and words under the row for `action`; the toggles read the row's own state. */
  function swipeLook(action: MailSwipeAction, isUnread: boolean, isFlagged: boolean) {
    const accent = 'bg-accent text-on-accent';
    switch (action) {
      case 'toggle_read':
        return isUnread
          ? { tone: accent, Icon: MailOpen, label: m.mail_action_read() }
          : { tone: accent, Icon: Mail, label: m.mail_action_unread() };
      case 'toggle_flag':
        return isFlagged
          ? { tone: 'bg-amber-warn text-white', Icon: StarOff, label: m.mail_action_unflag() }
          : { tone: 'bg-amber-warn text-white', Icon: Star, label: m.mail_action_flag() };
      case 'trash':
        return { tone: 'bg-red-solid text-white', Icon: Trash2, label: m.mail_action_trash() };
      case 'move':
        return { tone: 'bg-accent text-on-accent', Icon: FolderInput, label: m.mail_action_move() };
      case 'unarchive':
        return {
          tone: 'bg-green-solid text-white',
          Icon: Archive,
          label: m.mail_action_unarchive(),
        };
      case 'restore':
        return { tone: 'bg-green-solid text-white', Icon: Inbox, label: m.mail_action_restore() };
      default:
        return { tone: 'bg-green-solid text-white', Icon: Archive, label: m.mail_action_archive() };
    }
  }

  /** Literal class names, so Tailwind finds them: the clamp of each preview length. */
  const PREVIEW_CLAMP: Record<MailPreviewLines, string> = {
    1: 'text-fade',
    2: 'line-clamp-2',
    3: 'line-clamp-3',
  };

  const unread = $derived(conversation.unreadCount > 0 || conversation.flags.unread);
  const faces = $derived(
    draft ? recipientFaces(conversation.recipients ?? []) : rowFaces(conversation.senders, self)
  );
  const senders = $derived(
    draft ? recipientsLine(conversation.recipients ?? []) : sendersLine(conversation.senders, self)
  );
  const subject = $derived(conversation.subject || m.mail_no_subject());

  /** A press on the row: Ctrl/Cmd toggles, Shift selects a range, else it toggles while selecting, or opens. */
  function press(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey) onToggle(conversation.id);
    else if (event.shiftKey) onRange(conversation.id);
    else if (selecting) onToggle(conversation.id);
    else onOpen(conversation.id);
  }

  /** The avatar: Shift+click is the range, a plain click toggles. */
  function pressAvatar(event: MouseEvent) {
    if (event.shiftKey) onRange(conversation.id);
    else onToggle(conversation.id);
  }

  /** Shift+mousedown would select text across the rows: the range is the gesture, not the text. */
  function keepTextUnselected(event: MouseEvent) {
    if (event.shiftKey) event.preventDefault();
  }
</script>

<li
  class="group relative overflow-hidden"
  data-conversation-id={conversation.id}
  data-unread={unread ? '' : undefined}
>
  {#if offset !== 0 && side}
    {const look = $derived(swipeLook(side, unread, conversation.flags.flagged))}
    <div
      class="absolute inset-0 flex items-center px-5 text-sm font-extrabold {look.tone} {offset > 0
        ? 'justify-start'
        : 'justify-end'}"
      aria-hidden="true"
      data-swipe-action={side}
    >
      <span class="flex items-center gap-2 {armed ? '' : 'opacity-60'}">
        {#if offset > 0}
          <look.Icon size={20} />{look.label}
        {:else}
          {look.label}<look.Icon size={20} />
        {/if}
      </span>
    </div>
  {/if}
  <div
    class="relative flex min-h-18 items-center gap-3 px-3 {previewLines > 1
      ? 'py-2'
      : 'h-18'} {selected ? 'bg-accent/20' : active ? 'bg-cn-surface-alt' : 'bg-cn-surface'}"
    style={offset !== 0 ? `transform: translateX(${offset}px)` : undefined}
    {@attach fromAction(longPress, () => ({
      onHold: (anchor) => onMenu(conversation.id, anchor),
      onContextMenu: (anchor) => onMenu(conversation.id, anchor),
      pointerTypes: ['touch', 'pen'],
    }))}
  >
    <Button
      variant="bare"
      class="shrink-0 rounded-full"
      aria-label={selected ? m.mail_unselect() : m.mail_select()}
      aria-pressed={selected}
      onclick={pressAvatar}
      onmousedown={keepTextUnselected}
      data-mail-row-avatar
    >
      <!-- SELECTION SWAPS THE FACES FOR ONE CIRCLE (owner, 2026-12-10): empty and bordered while
           selectable, filled accent with a check once selected; no opacity on a photo, no check over a
           face. The circle is a single avatar's size, so a stack and a lone face line up alike. -->
      <span class="relative block h-14 w-14">
        <span
          class={selecting || selected ? 'hidden' : 'md:group-hover:hidden'}
          data-mail-row-faces-box
        >
          <MailRowFaces {faces} seed={conversation.id} />
        </span>
        <span
          class="h-14 w-14 items-center justify-center rounded-full border-2 {selecting || selected
            ? 'flex'
            : 'hidden md:group-hover:flex'} {selected
            ? 'bg-accent border-accent text-on-accent'
            : 'border-cn-border'}"
          data-mail-row-check
          data-selected={selected ? '' : undefined}
        >
          {#if selected}<Check size={28} strokeWidth={3} aria-hidden="true" />{/if}
        </span>
      </span>
    </Button>
    <Button
      variant="bare"
      class="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-left"
      onclick={press}
      onmousedown={keepTextUnselected}
      data-mail-row-open
    >
      <span class="flex items-baseline gap-2">
        <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span
            class="text-text-main text-fade min-w-0 text-sm {unread
              ? 'font-bold'
              : 'font-semibold'}"
            data-mail-row-senders
          >
            {senders}
          </span>
          {#if draft}
            <span class="text-red-err shrink-0 text-xs font-semibold" data-mail-row-draft>
              {m.mail_draft_label()}
            </span>
          {/if}
          <!-- THE THREAD COUNT: its own pill after the names, never part of the subject string
               (owner, 2026-12-10: "Re: Gala XYZ3" read as one subject). -->
          {#if conversation.messageCount > 1}
            <span
              class="bg-cn-surface-alt text-text-muted shrink-0 rounded-full px-1.5 text-xs font-semibold"
              aria-label={m.mail_thread_count({ count: conversation.messageCount })}
              data-mail-row-count
            >
              {conversation.messageCount}
            </span>
          {/if}
        </span>
        <span class="shrink-0 text-xs {unread ? 'text-accent-text font-bold' : 'text-text-muted'}">
          {mailListDate(conversation.date, now)}
        </span>
      </span>
      <!-- LINE 2, AS A DISCUSSIONS ROW'S PREVIEW: the subject (main colour, heavier than the
           fragment even when read) then " · " and the fragment (muted, regular), ONE line with one
           ellipsis. The count lives on line 1. -->
      <span class="flex items-center gap-1.5">
        <span
          class="{PREVIEW_CLAMP[previewLines]} min-w-0 flex-1 text-sm"
          data-mail-row-line2
          data-preview-lines={previewLines}
        >
          <span class="text-text-main {unread ? 'font-bold' : 'font-medium'}" data-mail-row-subject>
            {subject}
          </span>{#if conversation.fragment}
            <span class="text-text-muted font-normal" data-mail-row-fragment>
              &nbsp;·&nbsp;{conversation.fragment}
            </span>
          {/if}
        </span>
        {#if conversation.flags.attachment}
          <Paperclip
            size={15}
            class="text-text-muted shrink-0"
            aria-label={m.mail_has_attachment()}
          />
        {/if}
      </span>
      {#if unread}<span class="sr-only">{m.mail_unread()}</span>{/if}
    </Button>
    <!-- The star: always shown once flagged, else on hover or focus (desktop, as Gmail). -->
    <Button
      variant="bare"
      class="shrink-0 rounded-full p-1 {conversation.flags.flagged
        ? ''
        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:hidden'}"
      aria-label={conversation.flags.flagged ? m.mail_action_unflag() : m.mail_action_flag()}
      aria-pressed={conversation.flags.flagged}
      onclick={() => onFlag(conversation.id)}
      data-mail-row-flag
    >
      <Star
        size={18}
        class={conversation.flags.flagged ? 'text-accent-icon fill-current' : 'text-text-muted'}
        aria-hidden="true"
      />
    </Button>
  </div>
</li>
