<script lang="ts">
  /**
   * THE ONE EMPTY STATE (docs/wiki/frontend/controls.md, "One empty state"): an icon, a title, one
   * line and an optional action, for a list with nothing in it, a page with nothing to say yet, the
   * 404 and the answer of a payment return.
   *
   * `tone` picks the glyph's disc: `default` is the faint large icon of a blank pane; `success` is a
   * check on the green token, `cancelled` a neutral ban, `error` the red cross. A tone given
   * without an `icon` draws its own glyph, so a cancelled payment never wears the 404's red cross.
   * `layout="inline"` is the block inside a card or a list (the pane keeps `fill`, which centres in
   * the room it is given). The action is a `ui/Button`, passed as `children`.
   * `announce` makes the text a polite status region, for an answer that replaces a spinner.
   */
  import type { Component, Snippet } from 'svelte';
  import { Ban, CircleCheck, CircleX, Loader } from '@lucide/svelte';

  type Tone = 'default' | 'success' | 'cancelled' | 'error';

  interface Props {
    /** Lucide (or compatible) icon component rendered above the title; a tone has its own default. */
    icon?: Component<{ size?: number; class?: string }>;
    /** A spinner in place of the glyph, at full strength (the faint `default` icon would hide it). */
    loading?: boolean;
    /** Pixel size passed to the icon component. */
    iconSize?: number;
    /** Bold heading displayed below the icon. */
    title: string;
    /** One descriptive line shown below the title. */
    description?: string;
    /** The disc behind the glyph; `default` draws none. */
    tone?: Tone;
    /** `fill` centres in the room given; `inline` is a compact block inside a card or a list. */
    layout?: 'fill' | 'inline';
    /** The heading's level (`h1` on a full page, `h2` in a pane, `h3` in a card); `p` for a one-line block. */
    titleLevel?: 'h1' | 'h2' | 'h3' | 'p';
    /** Makes title and description a polite status region. */
    announce?: boolean;
    /** Layout classes for the root (margin, width). */
    class?: string;
    /** The action: a `ui/Button`. */
    children?: Snippet;
    /** Anything else (a `data-*` marker, an `id`) lands on the text region. */
    [key: string]: unknown;
  }

  let {
    icon,
    iconSize,
    loading = false,
    title,
    description,
    tone = 'default',
    layout = 'fill',
    titleLevel = 'h2',
    announce = false,
    class: className = '',
    children,
    ...rest
  }: Props = $props();

  const TONE_ICON: Record<
    Exclude<Tone, 'default'>,
    Component<{ size?: number; class?: string }>
  > = {
    success: CircleCheck,
    cancelled: Ban,
    error: CircleX,
  };
  const DISC: Record<Exclude<Tone, 'default'>, string> = {
    success: 'bg-green-ok/15 text-green-ok',
    cancelled: 'bg-cn-border/40 text-text-muted',
    error: 'bg-red-err/20 text-red-err',
  };

  const Icon = $derived(icon ?? (tone === 'default' ? undefined : TONE_ICON[tone]));
  const size = $derived(iconSize ?? (tone !== 'default' ? 48 : layout === 'inline' ? 40 : 64));
  const root = $derived(
    layout === 'inline'
      ? 'flex flex-col items-center justify-center px-4 py-10 text-center'
      : 'flex flex-1 flex-col items-center justify-center p-8 text-center'
  );
</script>

<div class="text-text-muted {root} {className}">
  {#if loading}
    <div class="mb-4">
      <Loader size={iconSize ?? 40} class="animate-spin" />
    </div>
  {:else if Icon}
    {#if tone === 'default'}
      <div class="mb-4 opacity-20">
        <Icon {size} />
      </div>
    {:else}
      <div class="mb-4 rounded-full p-4 {DISC[tone]}">
        <Icon {size} />
      </div>
    {/if}
  {/if}
  <div role={announce ? 'status' : undefined} data-empty-state-text {...rest}>
    <svelte:element
      this={titleLevel}
      class={
        titleLevel === 'p'
          ? 'text-sm'
          : 'text-cn-dark mb-2 font-semibold ' + (layout === 'inline' ? 'text-base' : 'text-xl')
      }
    >
      {title}
    </svelte:element>
    {#if description}
      <p class="mx-auto max-w-md {layout === 'inline' ? 'text-sm' : ''}">{description}</p>
    {/if}
  </div>
  {#if children}
    <div class="mt-6">{@render children()}</div>
  {/if}
</div>
