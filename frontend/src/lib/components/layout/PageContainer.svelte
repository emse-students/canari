<script lang="ts">
  import type { Snippet } from 'svelte';
  import { PAGE_WIDTHS, type PageWidth } from './pageWidth';

  interface Props {
    /**
     * What SHAPE this page is, which is what decides its width. See `pageWidth.ts` for the three
     * and the measurement that produced the third.
     *
     * It is a named shape and never a number: a free `max-width` per page is exactly what this
     * component was written to end. If a page seems to be none of the three, that is a question
     * about the page, not a reason for a fourth value.
     */
    width?: PageWidth;
    /** Drop the entrance animation (a page that owns its own transition). */
    still?: boolean;
    /**
     * A column beside the content, outside the reading width - the feed's conversations panel, the
     * directory's filters. It is the caller's job to hide it on narrow viewports.
     */
    aside?: Snippet;
    /**
     * The column fills the scroller's height (a flex column), so a page may dock a bar at its foot with `mt-auto` even when
     * its content is short: the minesweeper's lesson bar and path sheet rest on the tab bar instead of floating above it.
     */
    fill?: boolean;
    /** Extra classes for the column itself. */
    class?: string;
    children: Snippet;
  }

  let {
    width = 'reading',
    still = false,
    fill = false,
    aside,
    class: extra = '',
    children,
  }: Props = $props();
</script>

<!--
  THE ONE PAGE COLUMN.

  Before this existed every route invented its own: the feed at 42.5rem, notifications at 36rem, the
  agenda at 48rem, the shop and the dashboard at 56rem, and the padding differed on each. Nothing
  chose those numbers - they were whatever the page that came first happened to carry - and the
  visible result was that moving between two tabs of the same app moved the text under the reader.

  The reading value is the FEED's, which the user named as the reference page, and so is the
  vertical rhythm. There is deliberately NO bottom padding for the mobile tab bar: the shell's
  scroll wrapper already reserves `4rem + safe-area`, and the pages that added their own were
  padding twice.

  This is a `div` and not a `main` because the shell already renders <main id="main-content">
  around every page - the routes that declared their own were nesting a landmark inside itself,
  which is invalid and leaves a screen reader two "main" regions to choose between.

  THE TOP PADDING IS A TOKEN BECAUSE AN ASIDE STICKS TO IT. `--page-column-top` (app.css) is the
  distance from the scrollport to where both columns begin, and a `position: sticky` aside must
  pin at that same number or it slides up its own column by the difference before it locks - which
  the feed's panel did, by 16px, on every scroll from the top. It carries its own `md` step, so
  writing one here as a utility would put the number in two places again.
-->
<div
  class="flex gap-6 px-4 py-(--page-column-top) md:px-8 {fill ? 'min-h-full' : ''}"
  data-page-column
>
  <div class="min-w-0 flex-1">
    <div
      class="mx-auto w-full {PAGE_WIDTHS[width]} {still ? '' : 'animate-rise-in'} {fill
        ? 'flex min-h-full flex-col'
        : ''} {extra}"
    >
      {@render children()}
    </div>
  </div>
  {#if aside}
    {@render aside()}
  {/if}
</div>
