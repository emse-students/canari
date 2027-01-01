<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import type { BrainstormReveal } from '$lib/canaquiz/gameTypes';

  /**
   * The result of a brainstorm: the groups that earned points, most voted first, and (on a phone) what
   * the caller gained. The server never names an author here. docs/wiki/frontend/modules/canaquiz-pin-brainstorm.md.
   */
  interface Props {
    reveal: BrainstormReveal;
    /** Points the caller earned from this question; absent on the projector. */
    gained?: number;
    /** Draw it large, for the projector. */
    large?: boolean;
  }

  let { reveal, gained, large = false }: Props = $props();
</script>

<div class={['br', { large }]}>
  <h2>{m.canaquiz_brainstorm_reveal_title()}</h2>
  {#if reveal.top.length === 0}
    <p class="hint">{m.canaquiz_brainstorm_reveal_none()}</p>
  {:else}
    <ol>
      {#each reveal.top as g (g.groupId)}
        <li>
          <span class="tx">{g.text}</span>
          <b>
            {g.votes === 1
              ? m.canaquiz_brainstorm_reveal_votes_one()
              : m.canaquiz_brainstorm_reveal_votes({ n: g.votes })}
          </b>
        </li>
      {/each}
    </ol>
  {/if}
  {#if gained !== undefined}
    <p class="gain">
      {gained > 0
        ? m.canaquiz_brainstorm_reveal_gained({ n: gained })
        : m.canaquiz_brainstorm_reveal_no_gain()}
    </p>
  {:else if reveal.top.length > 0}
    <!-- Points are paid only for a voted group: the hint would contradict "nobody voted". -->
    <p class="hint">{m.canaquiz_brainstorm_reveal_hint()}</p>
  {/if}
</div>

<style>
  .br {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    text-align: center;
    width: 100%;
  }
  h2 {
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 1.4rem;
    margin: 0;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    width: 100%;
  }
  li {
    display: flex;
    justify-content: space-between;
    gap: 0.8rem;
    padding: 0.55rem 0.9rem;
    border-radius: var(--radius-2xl);
    background: rgb(0 0 0 / 0.18);
    font-weight: 700;
    text-align: left;
  }
  .tx {
    overflow-wrap: anywhere;
  }
  .hint {
    margin: 0;
    opacity: 0.85;
  }
  .gain {
    margin: 0;
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 1.3rem;
  }
  .large h2 {
    font-size: 3.2cqw;
  }
  .large li {
    font-size: 2.6cqw;
    padding: 1cqw 2cqw;
  }
  .large .hint {
    font-size: 1.8cqw;
  }
</style>
