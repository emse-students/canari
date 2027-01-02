<script lang="ts">
  import type { Component, Snippet } from 'svelte';

  /**
   * THE HEADER OF AN ADMIN PAGE: an icon tile, a title and one sentence. One copy, because five
   * hand-written ones let the tile shrink to a sliver at a doubled font (Mi 9T, 2027-01-02):
   * the tile never shrinks, the text column does, and long words wrap instead of being cut.
   */
  interface Props {
    icon: Component<{ size?: number }>;
    title: string;
    description: string;
    /** `console` is the admin hub itself (`h1`, larger tile); `page` is every page under it. */
    variant?: 'console' | 'page';
    /** A page action; it drops below the text when there is no room beside it. */
    actions?: Snippet;
  }

  let { icon: Icon, title, description, variant = 'page', actions }: Props = $props();
  const console_ = $derived(variant === 'console');
</script>

<header class="flex flex-wrap items-start gap-3">
  <div class={['flex min-w-0 flex-1 items-start gap-3', actions && 'basis-48']}>
    <span
      data-admin-header-icon
      class={[
        'text-cn-dark flex shrink-0 items-center justify-center',
        console_ ? 'bg-accent/20 h-11 w-11 rounded-2xl' : 'bg-accent/15 h-10 w-10 rounded-xl',
      ]}
    >
      <Icon size={console_ ? 22 : 20} />
    </span>
    <div class="min-w-0 flex-1">
      <svelte:element
        this={console_ ? 'h1' : 'h2'}
        class={[
          'text-text-main font-bold break-words hyphens-auto',
          console_ ? 'text-xl' : 'text-lg',
        ]}
      >
        {title}
      </svelte:element>
      <p class="text-text-muted mt-0.5 text-sm break-words">{description}</p>
    </div>
  </div>
  {@render actions?.()}
</header>
