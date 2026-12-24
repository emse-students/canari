<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE PAGE CONTROLS OF A FORM CUT INTO PAGES (G-SECTIONS, `formPages.ts`): the way back, where the
   * reader stands, and the way on. Drawn only when the form has more than one page; the last page's
   * forward step is the send itself, which each fill page already owns, so this offers no "next"
   * there. The caller judges the page before `onNext` moves on.
   */
  interface Props {
    /** Zero-based index of the page shown. */
    index: number;
    /** How many pages the form has. */
    count: number;
    onPrevious: () => void;
    onNext: () => void;
  }

  let { index, count, onPrevious, onNext }: Props = $props();
</script>

{#if count > 1}
  <nav
    class="mt-4 flex items-center justify-between gap-3"
    aria-label={m.form_view_page_nav()}
    data-testid="form-pager"
  >
    <div class="min-w-0 flex-1">
      {#if index > 0}
        <Button variant="secondary" onclick={onPrevious} data-testid="form-pager-previous">
          {m.form_view_page_previous()}
        </Button>
      {/if}
    </div>
    <span
      class="text-text-muted shrink-0 text-xs font-medium"
      aria-live="polite"
      data-testid="form-pager-progress"
    >
      {m.form_view_page_progress({ current: index + 1, total: count })}
    </span>
    <div class="flex min-w-0 flex-1 justify-end">
      {#if index < count - 1}
        <Button variant="primary" onclick={onNext} data-testid="form-pager-next">
          {m.form_view_page_next()}
        </Button>
      {/if}
    </div>
  </nav>
{/if}
