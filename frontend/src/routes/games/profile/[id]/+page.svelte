<script lang="ts">
  /**
   * THE RHYTHM PROFILE OF ONE GAME, `/games/profile/<scoreId>` (global admin, owner 2026-12-09): its gaps against the
   * same player's other games and everybody else's. A normal page inside the shell, reached from a row of the Games
   * ranking. docs/wiki/frontend/modules/minesweeper.md, "The profile".
   */
  import { page } from '$app/state';
  import MinesweeperProfile from '$lib/components/games/MinesweeperProfile.svelte';

  const scoreId = $derived(page.params.id ?? '');
</script>

{#key scoreId}
  <MinesweeperProfile {scoreId} />
{/key}
