<script lang="ts">
  import { publicArt, type MedalRing } from '$lib/minesweeper/achievements';

  interface Props {
    /** The achievement id; ignored when `art` is given (an earned secret one). */
    id?: string;
    /** The ring: a tier of a tiered medal, `unique` for a single-level one (navy), `secret` (violet). */
    ring?: MedalRing;
    /** The server's SVG of an earned secret achievement. Public art is read from the client table by `id`. */
    art?: string | null;
    /** True for a medal still to earn, on its owner's own shelf: greyed. */
    locked?: boolean;
    /** True for the placeholder of a secret nobody has earned: a dashed disc and a question mark, no art. */
    mystery?: boolean;
    /** Side of the medal, in px. */
    size?: number;
  }

  let {
    id = '',
    ring = 'unique',
    art = null,
    locked = false,
    mystery = false,
    size = 56,
  }: Props = $props();

  const markup = $derived(mystery ? null : (art ?? publicArt(id)));
</script>

<!--
  ONE MEDAL FOR EVERY ACHIEVEMENT (owner, 2026-12-19, the validated sheet of 2026-12-17): a ring that says what kind of
  medal it is (bronze, silver, gold for the tiers, navy with a yellow line for a single level, violet and dotted for a
  secret), then the art, which already holds its family disc: the client table for a public id, the server's own SVG
  for an earned secret one (fixed art from the server, never user input). The gradients carry the id of their kind, so
  two medals of one kind on a page define the same gradient twice and agree. Every colour is an app.css token.
-->
<svg
  class={['ach-badge shrink-0', { 'ach-locked': locked }]}
  viewBox="0 0 64 64"
  width={size}
  height={size}
  data-testid="minesweeper-achievement-badge"
  data-ring={mystery ? 'mystery' : ring}
  aria-hidden="true"
>
  {#if mystery}
    <circle
      cx="32"
      cy="32"
      r="30"
      stroke-width="2.6"
      stroke-dasharray="3.4 4"
      style="fill:var(--color-ach-secret-bg);stroke:var(--color-ach-secret-line)"
    />
    <path
      d="M24 26.5Q24 19 32 19Q40 19 40 26Q40 31 34.5 33.5Q32.5 34.6 32.5 38"
      stroke-width="4.4"
      fill="none"
      stroke-linecap="round"
      style="stroke:var(--color-ach-secret-ink)"
    />
    <circle cx="32.5" cy="46" r="2.9" style="fill:var(--color-ach-secret-ink)" />
  {:else}
    <defs>
      <linearGradient id="ach-ring-{ring}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" style="stop-color:var(--color-ach-ring-{ring}-0)" />
        <stop offset=".55" style="stop-color:var(--color-ach-ring-{ring}-1)" />
        <stop offset="1" style="stop-color:var(--color-ach-ring-{ring}-2)" />
      </linearGradient>
      <linearGradient id="ach-groove-{ring}" x1="1" y1="1" x2="0" y2="0">
        <stop offset="0" stop-opacity=".9" style="stop-color:var(--color-ach-ring-{ring}-0)" />
        <stop offset="1" style="stop-color:var(--color-ach-ring-{ring}-2)" />
      </linearGradient>
    </defs>
    <circle cx="32" cy="32" r="31" style="fill:url(#ach-ring-{ring})" />
    <circle cx="32" cy="32" r="25.4" style="fill:url(#ach-groove-{ring})" />
    {#if ring === 'unique'}
      <circle
        cx="32"
        cy="32"
        r="28.2"
        fill="none"
        stroke-width="1.3"
        opacity=".9"
        style="stroke:var(--color-ach-f6c232)"
      />
    {:else if ring === 'secret'}
      <circle
        cx="32"
        cy="32"
        r="28.7"
        fill="none"
        stroke-width="1"
        stroke-dasharray="1.2 3.2"
        stroke-linecap="round"
        opacity=".85"
        style="stroke:var(--color-ach-ffffff)"
      />
    {/if}
    {#if markup}
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- fixed art: the client table or the server's own SVG, never user input -->
      {@html markup}
    {/if}
  {/if}
</svg>

<style>
  .ach-badge {
    display: block;
  }
  .ach-locked {
    filter: grayscale(1);
    opacity: 0.6;
  }
</style>
