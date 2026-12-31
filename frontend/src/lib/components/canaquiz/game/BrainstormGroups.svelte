<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { groupCards } from '$lib/canaquiz/brainstormView';
  import type { BrainstormState } from '$lib/canaquiz/gameTypes';

  /**
   * The host's group step of a brainstorm: every group with its ideas. The server already put
   * near-identical ideas together; here the host moves an idea to another group (or to a group of its
   * own) and hides one. It draws and asks; the calls belong to the page, which refetches after each.
   * docs/wiki/frontend/modules/canaquiz-pin-brainstorm.md.
   */
  interface Props {
    groups: NonNullable<BrainstormState['groups']>;
    /** A host command is in flight: the controls ignore taps. */
    disabled?: boolean;
    onMove: (ideaId: string, groupId: number | null) => void;
    onHide: (ideaId: string, hidden: boolean) => void;
  }

  let { groups, disabled = false, onMove, onHide }: Props = $props();
  const cards = $derived(groupCards(groups));

  function moved(ideaId: string, value: string): void {
    if (value === '') return;
    const target = value === 'own' ? null : Number(value);
    Log.d(
      'CANAQUIZ',
      `host moves an idea to ${target === null ? 'a group of its own' : 'a group'}`
    );
    onMove(ideaId, target);
  }
</script>

<section class="bg" aria-label={m.canaquiz_brainstorm_groups_title()}>
  <h2>{m.canaquiz_brainstorm_groups_title()}</h2>
  <p class="hint">{m.canaquiz_brainstorm_groups_hint()}</p>
  {#if cards.length === 0}
    <p class="hint">{m.canaquiz_brainstorm_groups_empty()}</p>
  {/if}
  <div class="grid">
    {#each cards as card (card.groupId)}
      <article class="card" data-group={card.groupId}>
        <h3>{m.canaquiz_brainstorm_group_title({ n: card.ideas.length })}</h3>
        <ul>
          {#each card.ideas as idea (idea.ideaId)}
            <li class:hid={idea.hidden}>
              <span class="tx">{idea.text}</span>
              {#if idea.hidden}<em>{m.canaquiz_brainstorm_idea_hidden()}</em>{/if}
              <Button
                variant="secondary"
                size="compact"
                {disabled}
                data-testid="idea-hide"
                onclick={() => {
                  Log.d('CANAQUIZ', 'host toggles an idea');
                  onHide(idea.ideaId, !idea.hidden);
                }}
              >
                {idea.hidden
                  ? m.canaquiz_brainstorm_idea_show()
                  : m.canaquiz_brainstorm_idea_hide()}
              </Button>
              {#if card.targets.length > 0}
                <select
                  class="mv"
                  {disabled}
                  aria-label={m.canaquiz_brainstorm_idea_move()}
                  data-testid="idea-move"
                  onchange={(e) => {
                    moved(idea.ideaId, e.currentTarget.value);
                    e.currentTarget.value = '';
                  }}
                >
                  <option value="">{m.canaquiz_brainstorm_idea_move()}</option>
                  {#each card.targets as t (t.groupId ?? 'own')}
                    <option value={t.groupId === null ? 'own' : String(t.groupId)}>
                      {t.groupId === null ? m.canaquiz_brainstorm_idea_move_own() : t.label}
                    </option>
                  {/each}
                </select>
              {/if}
            </li>
          {/each}
        </ul>
      </article>
    {/each}
  </div>
</section>

<style>
  .bg {
    width: min(100%, 60rem);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    color: var(--cq-on-desk);
  }
  h2 {
    font-family: var(--font-display);
    font-size: 1.2rem;
    margin: 0;
  }
  h3 {
    font-size: 0.9rem;
    margin: 0 0 0.3rem;
    color: var(--text-muted);
  }
  .hint {
    margin: 0;
    opacity: 0.85;
    font-size: 0.9rem;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
    gap: 0.6rem;
  }
  .card {
    background: var(--cn-surface);
    color: var(--text-main);
    border-radius: var(--radius-2xl);
    padding: 0.7rem 0.9rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }
  li.hid .tx {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .tx {
    flex: 1 1 8rem;
    overflow-wrap: anywhere;
  }
  em {
    font-size: 0.8rem;
    color: var(--text-muted);
  }
  .mv {
    max-width: 10rem;
    border-radius: var(--radius-2xl);
    border: 1px solid var(--cn-border-field);
    background: var(--cn-surface);
    color: var(--text-main);
    padding: 0.2rem 0.4rem;
  }
</style>
