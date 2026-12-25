<script lang="ts">
  import type { Snippet } from 'svelte';
  import { INLINE_CODE_CLASS } from '$lib/utils/inlineCodeClass';
  import { isPlainStyle, type InlineStyle } from '$lib/utils/chat/inlineFormat';

  /**
   * THE WRAPPER OF ONE FORMATTED RUN of a message (`*bold*`, `_italic_`, `~strike~`, `code`), the one
   * place that decides how a style looks, shared by the body and the caption of a bubble.
   *
   * A plain run gets NO element, so an unformatted message renders exactly as before. The style is
   * also written as a `data-inline-format` list so a test (and a reader of the DOM) can see it.
   * Code takes the posts' inline-code look (`INLINE_CODE_CLASS`): a black/white alpha tint, NEVER a
   * `bg-current/..` fill, which falls back to the text's own colour at full opacity where
   * `color-mix` is missing (see `MessageInlineText`), hiding the word.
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
    class={style.code ? INLINE_CODE_CLASS : ''}
  >
    {@render children()}
  </span>
{/if}
