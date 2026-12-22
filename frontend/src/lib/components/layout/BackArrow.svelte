<script lang="ts">
  import type { Component } from 'svelte';
  import { ArrowLeft } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';

  interface Props {
    /**
     * The explicit parent route: what the arrow is on a cold open, a shared link or a reload. Omit
     * it, and pass `onclick`, for a STEP back inside one surface (a sheet, a viewer, a wizard step, a
     * chat pane) that has no route of its own: the same arrow as a button.
     */
    href?: string;
    /** The step back, for a surface without a parent route; ignored when `href` is set. */
    onclick?: (e: MouseEvent) => void;
    /** The accessible name (nothing else names an icon-only arrow); already localized. */
    label: string;
    /** Layout classes only (margin). */
    class?: string;
    /**
     * The element wrapping the arrow (`display: contents`, so no box), for a caller that must hand
     * its anchor to `backLinkTaken` from a key press (the search page's Escape).
     */
    host?: HTMLElement | null;
    /**
     * `bare` (no box: the caller's `class` draws it) for a step back that floats over media or
     * native glass; `ghost` everywhere else.
     */
    variant?: 'ghost' | 'bare';
    /**
     * Another glyph for a control that still behaves as the way back (the minesweeper's close `X`,
     * which leaves for the page the player came from).
     */
    glyph?: Component<{ size?: number; strokeWidth?: number }>;
    /** The glyph's pixel size; the row's 20 unless a floating chrome needs another. */
    iconSize?: number;
    /** The glyph's stroke (the lucide default when omitted). */
    strokeWidth?: number;
    /** Anything else (an attachment, a `data-*` marker) lands on the button. */
    [key: string]: unknown;
  }

  let {
    href,
    onclick,
    label,
    class: className = '-ml-2',
    host = $bindable(null),
    variant = 'ghost',
    glyph: Glyph = ArrowLeft,
    iconSize = 20,
    strokeWidth,
    ...rest
  }: Props = $props();
</script>

<!--
  THE ONE BACK ARROW (owner, 2026-12-08): an icon-only ghost `Button` (40 px, the row height), a link
  carrying `data-back-link` that `navigation/backToOrigin.ts` turns into a history step when the app
  itself brought the reader here. Drawn ONLY here: `PageHeader` puts it before a title, a page whose
  header is not a title (the search field) puts it before that. `backPatternGuard.test.ts` refuses
  every hand-made copy. Without `href` it is the same arrow as a step-back button
  (`data-step-back`): a sheet, a viewer, a wizard step.
-->
<span class="contents" bind:this={host}>
  {#if href}
    <Button
      {href}
      {variant}
      icon={variant === 'ghost'}
      aria-label={label}
      {...rest}
      data-back-link
      data-page-back
      class="shrink-0 {className}"
    >
      <Glyph size={iconSize} {strokeWidth} />
    </Button>
  {:else}
    <Button
      {onclick}
      {variant}
      icon={variant === 'ghost'}
      aria-label={label}
      {...rest}
      data-step-back
      class="shrink-0 {className}"
    >
      <Glyph size={iconSize} {strokeWidth} />
    </Button>
  {/if}
</span>
