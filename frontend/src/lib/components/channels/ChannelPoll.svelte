<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import PostPolls from '$lib/components/posts/PostPolls.svelte';
  import type { Poll } from '$lib/posts/api';
  import { nextPollSelection, pollDeadlinePassed } from '$lib/posts/pollVote';
  import { pollDeadlineClock } from '$lib/posts/pollDeadline.svelte';
  import type { ChannelPollMeta, ChannelPollSpec } from '$lib/services/ChannelService';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';

  /**
   * Renders a community poll inline as a rich card by reusing the post poll
   * presentation ({@link PostPolls}). The poll's question/labels come from the
   * decrypted message (`spec`); the live tally comes from the server-side
   * {@link ChannelPollMeta}. The component owns the local selection and emits the
   * final choice through {@link Props.onVote} - the API call lives in the parent.
   */
  interface Props {
    /** Decrypted poll definition (question + option labels). */
    spec: ChannelPollSpec;
    /** Server-side poll state (votesByUser, deadline). */
    meta: ChannelPollMeta;
    /** Current user, used to highlight their selection. */
    currentUserId: string;
    /** Called with the full selection when the user votes (empty = retract). */
    onVote?: (optionIds: string[]) => void | Promise<void>;
    /** When true, shows a "close now" action (poll author or a channel moderator). */
    canClose?: boolean;
    /** Called when the user closes the poll early. */
    onClose?: () => void | Promise<void>;
  }

  let { spec, meta, currentUserId, onVote, canClose = false, onClose }: Props = $props();

  // Per-option voter lists derived from votesByUser, so PostPolls can show counts.
  const votersByOption = $derived.by(() => {
    const map: Record<string, string[]> = {};
    for (const opt of spec.options) map[opt.id] = [];
    for (const [uid, ids] of Object.entries(meta.votesByUser ?? {})) {
      for (const id of ids) (map[id] ??= []).push(uid);
    }
    return map;
  });

  const poll = $derived<Poll>({
    id: 'channel-poll',
    question: spec.question,
    options: spec.options.map((o) => ({
      id: o.id,
      label: o.label,
      votes: votersByOption[o.id] ?? [],
    })),
    multipleChoice: meta.multipleChoice,
    endsAt: meta.endsAt ?? undefined,
    votesByUser: meta.votesByUser ?? {},
  });

  // Writable derived: re-syncs from the server tally when it changes, but stays
  // reassignable so the user can toggle options before submitting.
  let selectedOptions = $derived<string[]>([...(meta.votesByUser?.[currentUserId] ?? [])]);

  // THE SERVER'S OWN STATEMENT, not a comparison against this clock. `endsAt` is an instant on the
  // server's clock; a poll closed *now* reaches us stamped with a time our clock has not caught up
  // to, so the comparison this used to make came out false and nothing ever re-ran it (COMM-15).
  //
  // AND THE DEADLINE ARRIVING WHILE THE CARD IS ON SCREEN IS THE CASE THAT STATEMENT CANNOT COVER:
  // `closed` is stamped when the poll is handed out and nothing re-reads it, so the vote form used
  // to stay live until the next redraw and a tap then earned a 403. The clock below is ONE-WAY - it
  // can only ADD closure to what the server said - and it is scheduled from the server's own
  // `endsAt`, so skew moves WHEN the form closes by a few hundred milliseconds instead of leaving
  // it open for ever. See {@link pollDeadlineClock} for why that asymmetry is the whole argument.
  const deadlineClock = pollDeadlineClock(() => [{ endsAt: meta.endsAt }]);
  const isClosed = $derived(meta.closed || pollDeadlinePassed(meta.endsAt, deadlineClock.at));

  /**
   * Single-choice: toggle then submit immediately. Multiple-choice: just toggle;
   * the user submits via the "Voter" button (onSubmitVote).
   *
   * It no longer MIRRORS `PostCard` - both call `nextPollSelection`, which is the rule itself.
   * The two copies agreed as long as there were two branches; the day a cap added a third they
   * would have agreed only by coincidence.
   */
  function handleVoteClick(votedPoll: Poll, optionId: string) {
    if (isClosed) return;
    selectedOptions = nextPollSelection(selectedOptions, optionId, votedPoll);
    if (!votedPoll.multipleChoice) void onVote?.(selectedOptions);
  }

  function submitVote() {
    if (isClosed) return;
    void onVote?.(selectedOptions);
  }

  let closing = $state(false);
  /** True while the confirmation is on screen - a guard only, nothing renders from it. */
  let confirming = false;

  /**
   * Closes the poll early after a confirmation, guarding against double taps.
   *
   * THE APP'S OWN DIALOG, NEVER `window.confirm`: on Android the WebView draws the system's, with
   * the phone's English "CANCEL" / "OK" under this French sentence and none of the app's colours
   * (Mi 9T reading of `v1.2.6-alpha.1`). `confirming` is raised BEFORE the await so a second tap
   * while the dialog is up cannot open a second one; it is not `closing`, which would label the
   * button "sending" while nothing has been sent.
   */
  async function handleClose() {
    if (isClosed || closing || confirming) return;
    confirming = true;
    let confirmed: boolean;
    try {
      confirmed = await showConfirm(m.channel_poll_close_confirm(), {
        confirmLabel: m.channel_poll_close_button(),
        danger: true,
      });
    } finally {
      confirming = false;
    }
    if (!confirmed) {
      Log.d('ChannelPoll.handleClose', 'declined at the confirmation');
      return;
    }
    Log.d('ChannelPoll.handleClose', 'confirmed - closing the poll');
    closing = true;
    try {
      await onClose?.();
    } finally {
      closing = false;
    }
  }
</script>

<PostPolls
  polls={[poll]}
  {selectedOptions}
  onVoteClick={handleVoteClick}
  onSubmitVote={submitVote}
  isOver={() => isClosed}
  inset="px-5 py-4"
/>

{#if canClose && !isClosed}
  <Button
    variant="bare"
    onclick={handleClose}
    disabled={closing}
    class="text-text-muted mt-1.5 text-xs font-semibold underline underline-offset-2 hover:text-red-500 disabled:opacity-50"
  >
    {closing ? m.common_sending_label() : m.channel_poll_close_button()}
  </Button>
{/if}
