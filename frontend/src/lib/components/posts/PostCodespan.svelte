<script lang="ts">
  import { INLINE_CODE_CLASS } from '$lib/utils/inlineCodeClass';

  interface Props {
    raw: string;
  }

  let { raw }: Props = $props();

  const text = $derived(raw.replace(/^`|`$/g, ''));
</script>

<code class="text-text-main {INLINE_CODE_CLASS}">
  {text}
</code>
