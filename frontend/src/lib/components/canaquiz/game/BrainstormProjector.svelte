<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import BrainstormReveal from './BrainstormReveal.svelte';
  import type { GameState } from '$lib/canaquiz/gameTypes';

  /**
   * What the projector adds under a brainstorm question: an invitation and a counter while ideas come
   * in, the sorted groups while the host works, the vote's progress, then the top groups at the reveal.
   * The host's own state carries the groups; a plain projector state carries only the step.
   */
  interface Props {
    game: GameState;
    /** The question is closed: draw the result. */
    reveal: boolean;
  }

  let { game, reveal }: Props = $props();
  const bs = $derived(game.brainstorm);
  const labels = $derived(
    bs?.groups?.map((g) => ({
      groupId: g.groupId,
      text: (g.ideas.find((i) => !i.hidden) ?? g.ideas[0])?.text ?? '',
      count: g.ideas.filter((i) => !i.hidden).length,
    })) ?? []
  );
</script>

{#if reveal}
  {#if game.reveal?.brainstorm}<BrainstormReveal reveal={game.reveal.brainstorm} large />{/if}
{:else if bs?.phase === 'collect'}
  <div class="hint big">{m.canaquiz_brainstorm_proj_collect()}</div>
  {#if bs.ideaCount !== undefined}
    <div class="hint">{m.canaquiz_brainstorm_proj_ideas({ n: bs.ideaCount })}</div>
  {/if}
{:else if bs?.phase === 'group'}
  <div class="hint big">{m.canaquiz_brainstorm_proj_group()}</div>
  <div class="chips" data-testid="proj-groups">
    {#each labels as g (g.groupId)}
      {#if g.count > 0}<span>{g.text}{g.count > 1 ? ` · ${g.count}` : ''}</span>{/if}
    {/each}
  </div>
{:else if bs?.phase === 'vote'}
  <div class="hint big">{m.canaquiz_brainstorm_proj_vote()}</div>
  <div class="hint">{m.canaquiz_brainstorm_proj_voters({ n: game.answeredCount ?? 0 })}</div>
  <div class="chips">
    {#each bs.choices ?? [] as c (c.groupId)}<span>{c.text}</span>{/each}
  </div>
{/if}

<style>
  .hint {
    text-align: center;
    font-weight: 700;
    font-size: 2cqw;
    opacity: 0.9;
  }
  .hint.big {
    font-size: 3cqw;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 1cqw;
    padding: 0 3cqw;
  }
  .chips span {
    padding: 0.8cqw 2cqw;
    border-radius: 999px;
    background: var(--cq-glass);
    font-size: 2.2cqw;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
</style>
