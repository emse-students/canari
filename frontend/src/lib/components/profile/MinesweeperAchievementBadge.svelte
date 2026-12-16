<script lang="ts">
  import { Lock } from '@lucide/svelte';
  import { publicArt } from '$lib/minesweeper/achievements';

  interface Props {
    /** The achievement id; ignored when `art` is given (an earned secret one) or `locked` is set without art. */
    id?: string;
    /** The family key picking the medal gradient: `debut`, `chrono`, ... or `secret`. */
    colour?: string;
    /** The server's SVG of an earned secret achievement. Public art is read from the client table by `id`. */
    art?: string | null;
    /** True for a locked achievement: the picture is greyed. A locked SECRET one has no art and draws the lock. */
    locked?: boolean;
    /** Side of the medal, in px. */
    size?: number;
  }

  let { id = '', colour = 'debut', art = null, locked = false, size = 56 }: Props = $props();

  const markup = $derived(art ?? publicArt(id));
  const a = $derived(
    colour === 'secret' ? 'var(--color-ach-secret-a)' : `var(--color-ach-fam-${colour}-a)`
  );
  const b = $derived(
    colour === 'secret' ? 'var(--color-ach-secret-b)' : `var(--color-ach-fam-${colour}-b)`
  );
</script>

<!--
  ONE BADGE FOR EVERY ACHIEVEMENT (owner, 2026-12-16): a medal whose gradient is the family's tokens, holding the
  flat-polygon art - the client table for a public id, the server's own SVG for an earned secret one (its markup is
  fixed art from the server, never user input), the generic lock for a locked secret. Every colour is an app.css token.
-->
<span
  class="ach-badge inline-flex shrink-0 items-center justify-center overflow-hidden rounded-2xl"
  class:ach-locked={locked}
  style="width: {size}px; height: {size}px; background: linear-gradient(160deg, {a}, {b});"
  data-testid="minesweeper-achievement-badge"
  aria-hidden="true"
>
  {#if markup}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- fixed art: the client table or the server's own SVG, never user input -->
    {@html markup}
  {:else}
    <Lock size={Math.round(size * 0.45)} strokeWidth={2.25} class="text-(--color-ach-secret-ink)" />
  {/if}
</span>

<style>
  .ach-badge :global(svg) {
    display: block;
    width: 82%;
    height: 82%;
  }
  .ach-locked {
    filter: grayscale(1);
    opacity: 0.5;
  }
</style>
