<script lang="ts">
  /**
   * THE MINESWEEPER, `/games/play`: a full-screen place (`isFullScreenPlace`) - the shell draws no
   * header and no bar, the board is the page. It was a modal over the Games page, whose portal, focus
   * trap and history overlay cost frames a board of 576 cells cannot spare (owner, 2026-11-25).
   * Back goes to where the player came from, as on any page. docs/wiki/frontend/modules/minesweeper.md
   * It ASKS THE MODE at every arrival ("Nouvelle partie", ranked or training): arriving here is launching a game.
   *
   * A RENDER ERROR IS NEVER A SILENT WHITE PAGE (owner, Android 1.12.3, 2026-12-25): the boundary logs it at `error`
   * and shows a reload, and the game in progress is kept on the device (`inProgress.ts`), so the reload resumes it.
   */
  import MinesweeperModal from '$lib/components/settings/MinesweeperModal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';

  /** Logs the failure that took the board down. */
  function onBoardError(error: unknown) {
    console.error('[minesweeper] the board crashed, the game in progress is kept:', error);
  }
</script>

<svelte:boundary onerror={onBoardError}>
  <MinesweeperModal askMode />
  {#snippet failed(_error, reset)}
    <div class="bg-cn-bg flex h-full min-h-dvh flex-col items-center justify-center gap-4 p-6">
      <p class="text-text-main text-center text-base font-semibold">{m.minesweeper_crashed()}</p>
      <Button type="button" onclick={reset}>{m.minesweeper_crashed_reload()}</Button>
    </div>
  {/snippet}
</svelte:boundary>
