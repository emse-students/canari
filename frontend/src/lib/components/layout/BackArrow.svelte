<script lang="ts">
  import { ArrowLeft } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';

  interface Props {
    /** The explicit parent route: what the arrow is on a cold open, a shared link or a reload. */
    href: string;
    /** The accessible name (nothing else names an icon-only arrow); already localized. */
    label: string;
    /** Layout classes only (margin). */
    class?: string;
    /**
     * The element wrapping the arrow (`display: contents`, so no box), for a caller that must hand
     * its anchor to `backLinkTaken` from a key press (the search page's Escape).
     */
    host?: HTMLElement | null;
  }

  let { href, label, class: className = '-ml-2', host = $bindable(null) }: Props = $props();
</script>

<!--
  THE ONE BACK ARROW (owner, 2026-12-08): an icon-only ghost `Button` (40 px, the row height), a link
  carrying `data-back-link` that `navigation/backToOrigin.ts` turns into a history step when the app
  itself brought the reader here. Drawn ONLY here: `PageHeader` puts it before a title, a page whose
  header is not a title (the search field) puts it before that. `backPatternGuard.test.ts` refuses
  every hand-made copy.
-->
<span class="contents" bind:this={host}>
  <Button
    {href}
    variant="ghost"
    icon
    aria-label={label}
    data-back-link
    data-page-back
    class="shrink-0 {className}"
  >
    <ArrowLeft size={20} />
  </Button>
</span>
