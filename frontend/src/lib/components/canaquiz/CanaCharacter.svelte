<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import type { CanaquizCharacter, CharacterMood } from '$lib/canaquiz/character';
  import { characterSvg } from '$lib/canaquiz/characterArt';

  /**
   * ONE CANAQUIZ CHARACTER, drawn in Le Pic's flat-polygon style (owner, 2026-12-10). The drawing is
   * `characterArt.ts`, built only from catalogue indices and the fixed `--color-cq-*` tokens of `app.css`,
   * so the markup rendered raw below can carry nothing a member typed. The propeller cap turns, and
   * stands still under `prefers-reduced-motion`. docs/wiki/frontend/modules/canaquiz.md, "Characters".
   */
  interface Props {
    character: CanaquizCharacter;
    mood?: CharacterMood;
    /** Width in px; the height follows the drawing's 156:228 ratio. */
    size?: number;
    /** Sized by the caller's CSS class instead of `size` (the game screens scale in cqw and rem). */
    fill?: boolean;
    /** A decorative character is hidden from screen readers; one that stands for a player is named. */
    decorative?: boolean;
    class?: string;
  }

  let {
    character,
    mood = 'happy',
    size = 160,
    fill = false,
    decorative = true,
    class: className = '',
  }: Props = $props();

  const markup = $derived(characterSvg(character, mood));
</script>

<span
  class="cq-char inline-block shrink-0 {className}"
  style={fill ? undefined : `width: ${size}px; height: ${Math.round((size * 228) / 156)}px`}
  data-mood={mood}
  aria-hidden={decorative ? 'true' : undefined}
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : m.canaquiz_char_label()}
>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- the string is built from catalogue indices and fixed tokens only (characterArt.ts) -->
  {@html markup}
</span>

<style>
  .cq-char :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }
  .cq-char :global(.cq-prop) {
    transform-box: fill-box;
    transform-origin: center;
    animation: cq-prop 0.35s linear infinite;
  }
  @keyframes -global-cq-prop {
    50% {
      transform: scaleX(0.15);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .cq-char :global(.cq-prop) {
      animation: none;
    }
  }
</style>
