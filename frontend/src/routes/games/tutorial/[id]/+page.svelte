<script lang="ts">
  /**
   * ONE LESSON OF THE TUTORIAL, `/games/tutorial/<lesson id>` (owner, 2026-11-27): a basics lesson or a pattern,
   * reached from a tile of the path. An id that is no lesson is said, never a blank page.
   * docs/wiki/frontend/modules/minesweeper.md, "The tutorial path"
   */
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { PAGE_WIDTHS } from '$lib/components/layout/pageWidth';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MinesweeperLessonRunner from '$lib/components/games/MinesweeperLessonRunner.svelte';
  import { locateLesson } from '$lib/minesweeper/tutorial/path';
  import { m } from '$lib/paraglide/messages';

  const lessonId = $derived(page.params.id ?? '');
  const place = $derived(locateLesson(lessonId));

  $effect(() => {
    if (!place) console.warn('[minesweeper] no such tutorial lesson', { lessonId });
  });
</script>

<!-- A LESSON IS A FIXED-HEIGHT SCREEN (owner, 2026-12-01): its own column, `h-full` of the shell's scroller (which has a
     definite height), not the shared `min-h-full` one, so the lesson can size its board from what is left and nothing scrolls. -->
{#if place}
  <div
    class="animate-rise-in mx-auto flex h-full min-h-0 w-full flex-col px-4 pt-2 md:px-8 {PAGE_WIDTHS.reading}"
  >
    {#key place.lesson.id}
      <MinesweeperLessonRunner {place} />
    {/key}
  </div>
{:else}
  <PageContainer width="reading" fill>
    <PageHeader
      title={m.minesweeper_tutorial_title()}
      backHref={resolve('/games/tutorial')}
      backLabel={m.minesweeper_lesson_back()}
    />
    <section class="bg-cn-surface space-y-3 rounded-2xl p-4" data-testid="tutorial-missing">
      <p class="text-text-main text-sm">{m.minesweeper_lesson_missing()}</p>
      <Button href={resolve('/games/tutorial')}>{m.minesweeper_lesson_back()}</Button>
    </section>
  </PageContainer>
{/if}
