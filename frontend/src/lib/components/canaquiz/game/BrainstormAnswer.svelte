<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import {
    MAX_IDEAS,
    MAX_IDEA_LENGTH,
    MAX_VOTES,
    cleanIdeas,
    phoneStep,
    toggleVote,
  } from '$lib/canaquiz/brainstormView';
  import type { AnswerBody, GameState } from '$lib/canaquiz/gameTypes';

  /**
   * What a PLAYER does in the three steps of a brainstorm question: type up to five ideas (one send),
   * wait while the host sorts them, pick up to three groups to vote for (one send). The server holds
   * the step; this only draws the one the state names. docs/wiki/frontend/modules/canaquiz-pin-brainstorm.md.
   */
  interface Props {
    game: GameState;
    /** A send is in flight: the buttons ignore taps. */
    busy?: boolean;
    onAnswer: (answer: AnswerBody) => Promise<void> | void;
  }

  let { game, busy = false, onAnswer }: Props = $props();

  const step = $derived(phoneStep(game));
  let ideas = $state<string[]>(Array.from({ length: MAX_IDEAS }, () => ''));
  let picked = $state<number[]>([]);
  const choices = $derived(game.brainstorm?.choices ?? []);
  const myIdeas = $derived(game.brainstorm?.myIdeas ?? []);

  // A new question starts with empty boxes and no vote.
  $effect(() => {
    void game.index;
    ideas = Array.from({ length: MAX_IDEAS }, () => '');
    picked = [];
  });

  function sendIdeas(): void {
    const list = cleanIdeas(ideas);
    if (list.length === 0) {
      Log.d('CANAQUIZ', 'brainstorm: no idea typed, nothing sent');
      return;
    }
    if (busy) {
      Log.d('CANAQUIZ', 'brainstorm: ideas already being sent');
      return;
    }
    Log.d('CANAQUIZ', 'phone sends its brainstorm ideas');
    void onAnswer({ ideas: list });
  }

  function pick(groupId: number, mine: boolean): void {
    picked = toggleVote(picked, groupId, !mine);
  }

  function sendVotes(): void {
    if (picked.length === 0 || busy) {
      Log.d('CANAQUIZ', 'brainstorm: no vote picked or a send in flight, nothing sent');
      return;
    }
    Log.d('CANAQUIZ', 'phone sends its brainstorm votes');
    void onAnswer({ groups: picked });
  }
</script>

{#if step === 'collect'}
  <form
    class="bs"
    onsubmit={(e) => {
      e.preventDefault();
      sendIdeas();
    }}
  >
    <p class="lbl">{m.canaquiz_brainstorm_collect_label()}</p>
    {#each ideas as _idea, i (i)}
      <Input
        id="cq-idea-{i}"
        class="bs-idea"
        bind:value={ideas[i]}
        maxlength={MAX_IDEA_LENGTH}
        autocomplete="off"
        placeholder={m.canaquiz_brainstorm_idea_label({ n: i + 1 })}
        aria-label={m.canaquiz_brainstorm_idea_label({ n: i + 1 })}
      />
    {/each}
    <Button variant="bare" class="ph-btn big" type="submit" disabled={busy}>
      {m.canaquiz_brainstorm_send_ideas()}
    </Button>
    <small>{m.canaquiz_brainstorm_collect_limit()}</small>
  </form>
{:else if step === 'collected'}
  <div class="bs mid">
    <h2>{m.canaquiz_brainstorm_sent_title()}</h2>
    <ul class="mine">
      {#each myIdeas as idea, i (i)}<li>{idea}</li>{/each}
    </ul>
    <p class="hint">{m.canaquiz_brainstorm_sent_wait()}</p>
  </div>
{:else if step === 'group'}
  <div class="bs mid"><h2>{m.canaquiz_brainstorm_group_phone()}</h2></div>
{:else if step === 'vote'}
  <div class="bs">
    <p class="lbl">{m.canaquiz_brainstorm_vote_hint()}</p>
    <div class="votes" role="group" aria-label={m.canaquiz_brainstorm_vote_hint()}>
      {#each choices as c (c.groupId)}
        <Button
          variant="bare"
          class="bs-choice {picked.includes(c.groupId) ? 'on' : ''}"
          disabled={busy || (c.mine && !picked.includes(c.groupId))}
          aria-pressed={picked.includes(c.groupId)}
          data-group={c.groupId}
          onclick={() => pick(c.groupId, c.mine)}
        >
          <span class="tx">{c.text}</span>
          {#if c.mine}<small>{m.canaquiz_brainstorm_vote_mine()}</small>{/if}
        </Button>
      {/each}
    </div>
    <small class="count">
      {picked.length === 1
        ? m.canaquiz_brainstorm_vote_count_one({ max: MAX_VOTES })
        : m.canaquiz_brainstorm_vote_count({ n: picked.length, max: MAX_VOTES })}
    </small>
    <Button
      variant="bare"
      class="ph-btn big"
      disabled={busy || picked.length === 0}
      onclick={sendVotes}
    >
      {m.canaquiz_brainstorm_send_votes()}
    </Button>
  </div>
{:else if step === 'voted'}
  <div class="bs mid">
    <h2>{m.canaquiz_brainstorm_voted_title()}</h2>
    <p class="hint">{m.canaquiz_brainstorm_voted_wait()}</p>
  </div>
{/if}

<style>
  .bs {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin-top: 1rem;
  }
  .bs.mid {
    align-items: center;
    justify-content: center;
    text-align: center;
    flex: 1;
  }
  .lbl {
    margin: 0;
    font-weight: 700;
  }
  h2 {
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 1.5rem;
    margin: 0;
  }
  .hint,
  small {
    color: var(--text-muted);
  }
  .mine {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .mine li {
    padding: 0.4rem 0.9rem;
    border-radius: var(--radius-2xl);
    background: var(--cn-surface);
    color: var(--text-main);
    overflow-wrap: anywhere;
  }
  .bs :global(.bs-idea) :global(input) {
    height: 2.8rem;
    border-radius: var(--radius-2xl);
    border: 2px solid var(--cn-border-field);
    background: var(--cn-surface);
    color: var(--text-main);
    font-size: 1.05rem;
    padding: 0 1rem;
  }
  .votes {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .votes :global(.bs-choice) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    min-height: 3.2rem;
    padding: 0.6rem 1rem;
    border: 2px solid var(--cn-border-field);
    border-radius: var(--radius-2xl);
    background: var(--cn-surface);
    color: var(--text-main);
    font-family: var(--font-display);
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .votes :global(.bs-choice.on) {
    border-color: var(--cq-b);
    background: var(--cq-b);
    color: var(--cq-white);
  }
  .votes :global(.bs-choice:disabled) {
    opacity: 0.6;
    cursor: default;
  }
  .tx {
    overflow-wrap: anywhere;
  }
  .count {
    text-align: center;
  }
</style>
