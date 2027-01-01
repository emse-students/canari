<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { ChartBar, CircleCheck, Circle, SquareCheck, Square, Users } from '@lucide/svelte';
  import PollVotersSheet from './PollVotersSheet.svelte';
  import { capVoters, resolvePollVoters, type PollVoter } from '$lib/posts/pollVoters';
  import type { Poll } from '$lib/posts/api';
  import { pollSelectionIsFull } from '$lib/posts/pollVote';
  import { portal } from '$lib/actions/portal';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Polls attached to the post, or undefined when the post has none. */
    polls: Poll[] | undefined;
    /** Option IDs the current user has selected across all polls. */
    selectedOptions: string[];
    /**
     * Called when the user clicks a poll option. Single-choice: also submits immediately.
     *
     * It takes the POLL, not its id and one of its fields: `multipleChoice` was passed because it
     * was the only thing the handler needed, and `maxSelections` then had to be threaded through
     * as a second scalar. The poll is the thing being voted on.
     */
    onVoteClick: (poll: Poll, optionId: string) => void;
    /** Called when the user clicks the "Voter" button (multiple-choice polls only). */
    onSubmitVote: (pollId: string) => void;
    /**
     * WHETHER A POLL IS OVER, DECIDED BY THE CALLER - never by this component's clock.
     *
     * The answer depends on WHOSE clock, and only the caller knows whose: a channel poll's deadline
     * is an instant on the server's clock and the server states its own verdict, while a post's is
     * an author-chosen date hours or days out. Deriving it here compared a server instant to the
     * browser's own and lost by a few hundred milliseconds, permanently (COMM-15, 2026-08-25).
     */
    isOver: (poll: Poll) => boolean;
    /**
     * Whether this reader may vote at all, as the SERVER decided (`canVote`): a reader who sees the
     * post only through a nominative read grant reads the poll but is refused its vote. False
     * leaves the options read-only and drops the submit button.
     */
    canVote?: boolean;
    /**
     * The block's inset, which is its HOST's: in a post it closes the card zone, on the text's
     * 16 px and under the cards' own bottom gap (`px-4 pb-3`); in a channel bubble it is the whole
     * bubble and keeps its own frame on every side (`px-5 py-4`, `ChannelPoll`).
     */
    inset?: string;
  }

  let {
    polls,
    selectedOptions,
    onVoteClick,
    onSubmitVote,
    isOver,
    canVote = true,
    inset = 'px-4 pb-3',
  }: Props = $props();

  // Tooltip state
  let tooltipOptionId = $state<string | null>(null);
  /** Voters per option, carried WITH their id: two voters may share a display name, never an id. */
  let voterNames = $state<Record<string, PollVoter[]>>({});
  let tooltipPos = $state<{ top: number; right: number } | null>(null);
  /** The poll and option the full-list sheet is open on, or null. */
  let sheet = $state<{ pollId: string; optionId: string } | null>(null);

  /** Duplicate-voter lists already said, so a redraw does not say them again. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a record nothing draws
  const warnedDuplicateVoters = new Set<string>();

  function getVoteCount(votes: string[] | number | undefined): number {
    if (Array.isArray(votes)) return getVoterIds(votes).length;
    return (votes as number) || 0;
  }

  function getVoterIds(votes: string[] | number | undefined): string[] {
    if (!Array.isArray(votes)) return [];
    const ids = [...new Set(votes)];
    // A voter id stored twice is drawn and counted once: it is the identity of a row in the voter list.
    if (ids.length < votes.length) {
      const key = ids.filter((id) => votes.indexOf(id) !== votes.lastIndexOf(id)).join(',');
      if (!warnedDuplicateVoters.has(key)) {
        warnedDuplicateVoters.add(key);
        console.warn(
          `[POSTS] a poll option stores voter id(s) more than once (${key}) - each counted once`
        );
      }
    }
    return ids;
  }

  function getTotalVotes(poll: Poll): number {
    return poll.options.reduce((sum, opt) => sum + getVoteCount(opt.votes), 0);
  }

  function getPercentage(votes: string[] | number | undefined, total: number): number {
    if (total === 0) return 0;
    return Math.round((getVoteCount(votes) / total) * 100);
  }

  async function showVoterTooltip(
    optionId: string,
    votes: string[] | number | undefined,
    anchor?: HTMLElement
  ) {
    const ids = getVoterIds(votes);
    if (ids.length === 0) return;
    tooltipOptionId = optionId;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      tooltipPos = { top: rect.top, right: window.innerWidth - rect.right };
    }
    if (voterNames[optionId]) return;
    voterNames = { ...voterNames, [optionId]: await resolvePollVoters(ids) };
  }

  function hideTooltip() {
    tooltipOptionId = null;
    tooltipPos = null;
  }

  /**
   * The remaining time, for a poll the caller has said is NOT over.
   *
   * A non-positive remainder is this clock disagreeing with that statement, so it is clamped rather
   * than dressed up as "terminé" - that branch used to contradict the footer on the same card.
   */
  function pollCountdown(endsAt: string): string {
    const diff = Math.max(0, new Date(endsAt).getTime() - Date.now());
    const days = Math.floor(diff / 86400000);
    if (days > 0) return m.post_poll_days_remaining({ count: days });
    const hours = Math.floor(diff / 3600000);
    if (hours > 0) return m.post_poll_hours_remaining({ count: hours });
    const mins = Math.floor(diff / 60000);
    return m.post_poll_minutes_remaining({ count: mins });
  }

  function hasVoted(poll: Poll): boolean {
    // An anonymous poll cannot say WHICH option was chosen, only that this reader voted.
    return poll.voted === true || poll.options.some((opt) => selectedOptions.includes(opt.id));
  }

  /** An anonymous vote is final: once cast, the poll takes no more from this reader. */
  function locked(poll: Poll): boolean {
    return poll.anonymous === true && poll.voted === true;
  }

  /**
   * This reader's selection within ONE poll.
   *
   * `selectedOptions` is flat across the card's polls, so a cap read off its length would count
   * answers given to a different poll. See `PostCard.selectionIn`, which splits it the same way
   * for the write.
   */
  function selectionIn(poll: Poll): string[] {
    const ids = new Set(poll.options.map((o) => o.id));
    return selectedOptions.filter((id) => ids.has(id));
  }
</script>

<!-- The poll closes the card zone, just above the action bar (owner, 2026-11-15): it is the one
     attachment the reader acts on IN the post, so it sits where the hand already is. Same inset,
     corner and border as the cards (`AttachmentCard`); its voting body stays its own. -->
{#if polls && polls.length > 0}
  <div class="space-y-2 {inset}" data-post-polls>
    {#each polls as poll (poll.id)}
      {const totalVotes = $derived(getTotalVotes(poll))}
      {const over = $derived(isOver(poll))}
      {const full = $derived(pollSelectionIsFull(selectionIn(poll), poll))}

      <div class="bg-cn-surface rounded-2xl border border-black/5 p-4 dark:border-white/10">
        <!-- Poll header. -->
        <div class="mb-5 flex items-start gap-3">
          <div class="bg-accent/10 text-accent-text mt-0.5 shrink-0 rounded-xl p-2">
            <ChartBar size={18} strokeWidth={2.5} />
          </div>
          <div class="min-w-0 flex-1">
            <h4 class="text-text-main text-base leading-snug font-bold">
              <EmojiText text={poll.question} />
            </h4>
            <div class="mt-1.5 flex flex-wrap items-center gap-2">
              {#if poll.multipleChoice}
                <span class="text-text-muted text-2xs font-bold opacity-80">
                  {m.post_poll_multiple_choice_label()}
                </span>
                {#if poll.maxSelections}
                  <!-- A cap the voter cannot see is a button that stops working for no reason. -->
                  <span class="text-text-muted text-2xs font-bold opacity-80">
                    {m.post_poll_max_selections_badge({ count: poll.maxSelections })}
                  </span>
                {/if}
              {/if}
              {#if poll.endsAt}
                <span class="text-2xs text-accent-text font-bold opacity-90">
                  ⏱ {over ? m.post_poll_ended_label() : pollCountdown(poll.endsAt)}
                </span>
              {/if}
              {#if poll.anonymous}
                <span
                  class="text-text-muted text-2xs font-bold opacity-80"
                  title={m.post_poll_anonymous_final_hint()}
                >
                  {m.post_poll_anonymous_badge()}
                </span>
              {/if}
              {#if hasVoted(poll)}
                <span
                  class="text-2xs inline-flex items-center gap-1 font-bold text-emerald-600 dark:text-emerald-400"
                >
                  ✓ {m.post_poll_you_voted_label()}
                </span>
              {/if}
            </div>
          </div>
        </div>

        <!-- Poll options. -->
        <div class="space-y-2.5">
          {#each poll.options as option (option.id)}
            {const isSelected = $derived(selectedOptions.includes(option.id))}
            {const refuses = $derived(over || locked(poll) || !canVote || (full && !isSelected))}
            {const percentage = $derived(getPercentage(option.votes, totalVotes))}
            {const voteCount = $derived(getVoteCount(option.votes))}
            {const voterIds = $derived(getVoterIds(option.votes))}
            {const showInfo = $derived(!poll.anonymous && voterIds.length > 0)}

            <div class="relative">
              <Button
                variant="bare"
                class="group relative w-full overflow-hidden rounded-2xl border-2 p-4 {showInfo
                  ? 'pr-14'
                  : ''} focus-visible:ring-accent/30 text-left transition-all duration-300 outline-none focus-visible:ring-4 {isSelected
                  ? 'border-accent-icon bg-accent/5'
                  : 'bg-cn-surface hover:border-accent/40 border-black/5 hover:bg-black/5 dark:border-white/5 dark:hover:bg-black/60'} {refuses
                  ? 'cursor-default opacity-70 hover:border-black/5 hover:bg-transparent dark:hover:border-white/5 dark:hover:bg-transparent'
                  : ''}"
                onclick={() => onVoteClick(poll, option.id)}
                aria-pressed={isSelected}
                data-poll-option
                aria-disabled={refuses}
              >
                <!-- Visual vote progress bar in the background. -->
                {#if totalVotes > 0}
                  <div
                    class="absolute inset-y-0 left-0 z-0 bg-black/5 transition-all duration-1000 ease-out dark:bg-white/5 {isSelected
                      ? 'bg-accent/10'
                      : ''}"
                    style="width: {percentage}%;"
                  ></div>
                {/if}

                <!-- Option content. -->
                <div class="relative z-10 flex items-center justify-between gap-4">
                  <div class="flex min-w-0 flex-1 items-center gap-3">
                    <!-- Selection icon (single vs multiple choice). -->
                    <div
                      class="shrink-0 transition-colors {isSelected
                        ? 'text-accent-text'
                        : 'text-text-muted group-hover:text-accent-text'}"
                    >
                      {#if poll.multipleChoice}
                        {#if isSelected}
                          <SquareCheck size={20} strokeWidth={2.5} class="text-accent-text" />
                        {:else}
                          <Square
                            size={20}
                            strokeWidth={2}
                            class="opacity-40 transition-opacity group-hover:opacity-100"
                          />
                        {/if}
                      {:else if isSelected}
                        <CircleCheck size={20} strokeWidth={2.5} class="text-accent-text" />
                      {:else}
                        <Circle
                          size={20}
                          strokeWidth={2}
                          class="opacity-40 transition-opacity group-hover:opacity-100"
                        />
                      {/if}
                    </div>

                    <!--
                    Option label. It WRAPS rather than truncating: an option is an arbitrary
                    free-text answer (an association name, a date, a sentence), and on a phone the
                    icon plus the two counters leave it under 200px - which turned every entry of a
                    real poll into "Confedera...", unreadable and indistinguishable from its
                    neighbours (2026-09-23).
                  -->
                    <span class="text-text-main text-sm leading-snug font-bold wrap-break-word">
                      <EmojiText text={option.label} />
                    </span>
                  </div>

                  <!-- Compteurs (Pourcentage & Votes absolus) -->
                  <div class="flex shrink-0 items-center gap-2.5">
                    {#if totalVotes > 0}
                      <span class="text-text-muted min-w-[2.5rem] text-right text-xs font-bold">
                        {percentage}%
                      </span>
                    {/if}
                    <!-- The count is plain text now: the voter list is the info button's job, a
                       SIBLING of this vote button, so no press on it can ever vote. -->
                    <span
                      class="text-text-muted text-2xs rounded-lg bg-black/5 px-2 py-1 font-bold select-none dark:bg-white/10"
                    >
                      <span aria-hidden="true">{voteCount}</span>
                      <span class="sr-only">
                        {m.post_poll_vote_count_label({ count: voteCount })}
                      </span>
                    </span>
                  </div>
                </div>
              </Button>
              {#if showInfo}
                <!-- Hover (mouse only) previews the first names; a tap opens the full list. 44px
                   on a phone, and never inside the vote button. -->
                <Button
                  variant="bare"
                  class="text-text-muted hover:text-text-main ui-icon-button focus-visible:ring-accent/30 absolute top-1/2 right-1 -translate-y-1/2 rounded-full outline-none hover:bg-black/5 focus-visible:ring-4 dark:hover:bg-white/10"
                  aria-label={m.post_poll_voters_info_label({ option: option.label })}
                  aria-haspopup="dialog"
                  data-testid="poll-voters-info"
                  onpointerover={(e: PointerEvent) =>
                    e.pointerType === 'mouse' &&
                    showVoterTooltip(option.id, option.votes, e.currentTarget as HTMLElement)
                  }
                  onpointerout={(e: PointerEvent) => {
                    // Moving onto the icon inside the button is not leaving it.
                    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null))
                      hideTooltip();
                  }}
                  onclick={() => {
                    hideTooltip();
                    sheet = { pollId: poll.id, optionId: option.id };
                  }}
                >
                  <Users size={18} strokeWidth={2.25} />
                </Button>
              {/if}
            </div>
          {/each}
        </div>

        <!-- Poll footer (total votes + submit button for multi-choice). -->
        <div class="mt-5 flex items-center justify-between">
          <span class="text-text-muted text-xs font-semibold">
            {m.post_poll_total_votes_label({ count: totalVotes })}
          </span>
          {#if isOver(poll)}
            <span class="text-text-muted text-xs font-bold opacity-60">
              {m.post_poll_ended_full_label()}
            </span>
          {:else if locked(poll)}
            <span class="text-text-muted text-xs font-bold opacity-60">
              {m.post_poll_anonymous_locked()}
            </span>
          {:else if canVote && (poll.multipleChoice || poll.anonymous)}
            {#if full}
              <span class="text-text-muted text-xs font-bold opacity-70">
                {m.post_poll_selection_full_hint({ count: poll.maxSelections ?? 0 })}
              </span>
            {/if}
            <Button
              variant="bare"
              class="text-on-accent bg-accent shadow-accent/20 hover:bg-accent-hover hover:shadow-accent/30 focus-visible:ring-accent/50 rounded-xl px-5 py-2.5 text-sm font-bold shadow-md transition-all outline-none hover:shadow-lg focus-visible:ring-4 active:scale-95 active:shadow-md disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none disabled:hover:shadow-md disabled:active:scale-100"
              disabled={selectionIn(poll).length === 0}
              onclick={() => onSubmitVote(poll.id)}
            >
              {m.post_sondage_voter()}
            </Button>
          {/if}
        </div>
      </div>
    {/each}
  </div>
{/if}

<!-- Fixed-position tooltip portal - renders above overflow-hidden containers -->
{#if tooltipOptionId && tooltipPos}
  {const names = $derived(voterNames[tooltipOptionId])}
  <div
    {@attach fromAction(portal)}
    class="bg-cn-tooltip text-2xs pointer-events-none fixed z-(--z-tooltip) -mt-1.5 max-w-[16rem] min-w-[10rem] -translate-y-full overflow-hidden rounded-xl px-3 py-2 font-medium text-white shadow-xl"
    style="top: {tooltipPos.top}px; right: {tooltipPos.right}px; max-height: {Math.max(
      96,
      tooltipPos.top - 12
    )}px;"
    role="tooltip"
  >
    <p class="text-2xs mb-1 font-bold text-white/60">
      {m.post_poll_voters_label()}
    </p>
    {#if names}
      {const capped = $derived(capVoters(names))}
      <ul class="space-y-0.5">
        {#each capped.shown as voter (voter.id)}
          <li class="truncate">{voter.name}</li>
        {/each}
      </ul>
      {#if capped.extra > 0}
        <p class="mt-1 font-bold text-white/70">
          {m.post_poll_voters_more({ count: capped.extra })}
        </p>
      {/if}
    {:else}
      <p class="italic opacity-60">{m.common_loading_label()}</p>
    {/if}
  </div>
{/if}

{#if sheet}
  {const sheetPoll = $derived(polls?.find((p) => p.id === sheet!.pollId))}
  {#if sheetPoll}
    <PollVotersSheet
      options={sheetPoll.options.map((o) => ({
        id: o.id,
        label: o.label,
        voterIds: getVoterIds(o.votes),
      }))}
      initialOptionId={sheet.optionId}
      onClose={() => (sheet = null)}
    />
  {/if}
{/if}
