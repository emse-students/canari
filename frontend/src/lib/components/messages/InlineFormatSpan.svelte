<script lang="ts">
  import type { Snippet } from 'svelte';
  import { isPlainStyle, type InlineStyle } from '$lib/utils/chat/inlineFormat';

  /**
   * THE WRAPPER OF ONE FORMATTED RUN of a message (`*bold*`, `_italic_`, `~strike~`, `code`), the one
   * place that decides how a style looks, shared by the body and the caption of a bubble.
   *
   * A plain run gets NO element, so an unformatted message renders exactly as before. The style is
   * also written as a `data-inline-format` list so a test (and a reader of the DOM) can see it.
   * NO TINT behind code: a `bg-current/..` fill falls back to the text's own colour at full opacity
   * where `color-mix` is missing (see `MessageInlineText`), hiding the word; the monospace face is
   * what tells it apart.
   */
  interface Props {
    style: InlineStyle;
    children: Snippet;
  }

  let { style, children }: Props = $props();

  const names = $derived(
    (['bold', 'italic', 'strike', 'code'] as const).filter((k) => style[k]).join(' ')
  );
</script>

{#if isPlainStyle(style)}
  {@render children()}
{:else}
  <span
    data-inline-format={names}
    class:font-bold={style.bold}
    class:italic={style.italic}
    class:line-through={style.strike}
    class:font-mono={style.code}
    class:text-[0.92em]={style.code}
  >
    {@render children()}
  </span>
{/if}
