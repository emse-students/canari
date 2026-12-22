<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  /**
   * The host's roster once the game is under way: the lobby's avatar tap is gone with the lobby, so
   * this is the gesture that removes a player mid-game (the server allows it until the game is
   * finished; the others' ranks close up on the next read). It draws the list and asks; the confirm
   * and the call belong to the page.
   */
  interface Props {
    players: Array<{ playerId: string; name: string; nameHidden?: true }>;
    onRemove: (playerId: string, name: string) => void;
    disabled?: boolean;
  }

  let { players, onRemove, disabled = false }: Props = $props();
  let open = $state(false);

  /** A pseudonym the host hid arrives empty: the neutral label stands in for it. */
  function nameOf(p: { name: string; nameHidden?: true }): string {
    return p.nameHidden || !p.name ? m.canaquiz_game_name_hidden() : p.name;
  }
</script>

{#if players.length > 0}
  <div class="roster">
    <Button
      variant="secondary"
      aria-expanded={open}
      data-testid="roster-toggle"
      onclick={() => {
        open = !open;
        Log.d('CANAQUIZ', `host roster ${open ? 'opened' : 'closed'}`);
      }}
    >
      {m.canaquiz_game_roster_toggle({ n: players.length })}
    </Button>
    {#if open}
      <ul class="list" aria-label={m.canaquiz_game_roster_title()}>
        {#each players as p (p.playerId)}
          <li>
            <span class="name">{nameOf(p)}</span>
            <Button
              variant="danger-outline"
              size="compact"
              {disabled}
              title={m.canaquiz_game_kick_title({ name: nameOf(p) })}
              data-testid="roster-remove"
              onclick={() => {
                Log.d('CANAQUIZ', 'host asks to remove a player mid-game');
                onRemove(p.playerId, nameOf(p));
              }}
            >
              {m.canaquiz_game_roster_remove()}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .roster {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0.5rem;
    width: min(24rem, 90vw);
    max-height: 40dvh;
    overflow-y: auto;
    background: var(--cq-desk);
    border: 1px solid var(--cq-on-desk);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
  }
  .name {
    font-family: var(--font-display);
    overflow-wrap: anywhere;
  }
</style>
