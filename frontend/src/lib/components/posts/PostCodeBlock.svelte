<script lang="ts">
  import { onMount } from 'svelte';
  import type { HighlightedCode } from '$lib/utils/posts/codeHighlight';
  import { ensureHljsTheme } from '$lib/utils/posts/hljsTheme';
  import { Log } from '$lib/utils/Log';

  interface Props {
    lang: string;
    text: string;
  }

  let { lang, text }: Props = $props();

  let codeEl = $state<HTMLElement | null>(null);

  onMount(() => {
    ensureHljsTheme();
  });

  // highlight.js serves no first screen (WP-W5): the block draws as plain text, then highlighted.
  let highlighted = $state<HighlightedCode | null>(null);

  $effect(() => {
    const source = text;
    const language = lang;
    let stale = false;
    highlighted = null;
    import('$lib/utils/posts/codeHighlight')
      .then(({ highlightCode }) => {
        if (!stale) highlighted = highlightCode(source, language);
      })
      .catch((error: unknown) => {
        Log.w('PostCodeBlock', 'the highlighter did not load, the code stays plain', error);
      });
    return () => {
      stale = true;
    };
  });

  const label = $derived(
    highlighted?.language && highlighted.language !== 'text' ? highlighted.language : lang || ''
  );

  // highlight.js output (escaped source + <span class="hljs-…"> only) - see codeHighlight.ts
  $effect(() => {
    if (!codeEl) return;
    if (!highlighted) {
      // eslint-disable-next-line svelte/no-dom-manipulating -- text only, never parsed
      codeEl.textContent = text.replace(/\n$/, '');
      return;
    }
    // eslint-disable-next-line svelte/no-dom-manipulating -- safe HTML from highlight.js only
    codeEl.innerHTML = highlighted.html;
  });
</script>

<div
  class="post-code-block group border-cn-border/70 relative my-3 overflow-hidden rounded-xl border bg-black/[0.03] dark:bg-white/[0.05]"
>
  {#if label}
    <span
      class="text-text-muted text-2xs absolute top-2 right-2.5 z-10 rounded-md bg-black/5 px-1.5 py-0.5 font-mono font-semibold tracking-wide uppercase dark:bg-white/10"
    >
      {label}
    </span>
  {/if}
  <pre class="hljs m-0 overflow-x-auto p-4 text-xs leading-relaxed"><code bind:this={codeEl}
    ></code></pre>
</div>
