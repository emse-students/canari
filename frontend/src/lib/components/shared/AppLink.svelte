<script lang="ts">
  import { ArrowUpRight } from '@lucide/svelte';
  import { navigateInAppFromHref } from '$lib/utils/appLinkNavigation';
  import { openExternal } from '$lib/utils/openExternal';
  import { inAppPathFromHref } from '$lib/utils/publicAppUrl';
  import { splitShortUrl } from '$lib/utils/linkDisplay';
  import type { Snippet } from 'svelte';

  interface Props {
    /** Target URL (absolute public link or in-app path such as `/posts/abc`). */
    href: string;
    /** Optional visible text; defaults to the shortened address. */
    text?: string;
    title?: string;
    class?: string;
    children?: Snippet;
  }

  let { href, text, title, class: className = '', children }: Props = $props();

  const inAppPath = $derived(inAppPathFromHref(href));
  const isInApp = $derived(inAppPath !== null);
  // The text a link shows is its shortened ADDRESS, never a word standing in for it (owner,
  // 2026-12-13: hiding the destination is what phishing relies on). The HOST is never clipped (its end is the domain); only path and query fade. The card below a message
  // carries the page NAME; the full URL stays in the title and the accessible name.
  const shown = $derived(splitShortUrl(href));
  const linkTitle = $derived(title ?? href);

  async function handleInAppClick(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    await navigateInAppFromHref(href);
  }

  /**
   * `openExternal` carries its own Safe Browsing gate (WP-SAFELINK-1). Only intercepts a plain
   * left-click - a modified click (ctrl/cmd/middle-click/shift, used to open in a new tab or
   * window explicitly) is left to the browser's own native handling, since an async confirm
   * cannot honor those afterward anyway.
   */
  async function handleExternalClick(e: MouseEvent) {
    e.stopPropagation();
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    await openExternal(href);
  }
</script>

{#if isInApp}
  <a
    href={inAppPath}
    title={linkTitle}
    aria-label={text || children ? undefined : href}
    class="canari-app-link text-accent-text decoration-accent-text hover:text-accent-text inline-flex items-center gap-0.5 font-medium underline underline-offset-2 transition-colors {className}"
    onclick={handleInAppClick}
  >
    {#if children}
      {@render children()}
    {:else}
      {#if text}
        {text}
      {:else}
        <span class="wrap-anywhere">{shown.host}</span><span
          class="text-fade inline-block max-w-[28ch] align-bottom"
          data-link-rest
        >
          {shown.rest}
        </span>
      {/if}
    {/if}
    <ArrowUpRight size={12} class="shrink-0 opacity-70" aria-hidden="true" />
  </a>
{:else}
  <a
    {href}
    title={linkTitle}
    aria-label={text || children ? undefined : href}
    target="_blank"
    rel="noopener noreferrer"
    class="font-medium underline decoration-current underline-offset-2 transition-opacity hover:opacity-80 {className}"
    onclick={handleExternalClick}
  >
    {#if children}
      {@render children()}
    {:else}
      {#if text}
        {text}
      {:else}
        <span class="wrap-anywhere">{shown.host}</span><span
          class="text-fade inline-block max-w-[28ch] align-bottom"
          data-link-rest
        >
          {shown.rest}
        </span>
      {/if}
    {/if}
  </a>
{/if}
