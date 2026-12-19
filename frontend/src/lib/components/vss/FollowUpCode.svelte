<script lang="ts">
  import { Copy } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { copyText } from '$lib/utils/clipboard';

  /**
   * THE FOLLOW-UP CODE, shown to be written down. It is the only way back to the report: nobody else has
   * it, and nobody can give another.
   */
  interface Props {
    code: string;
  }

  let { code }: Props = $props();
</script>

<div class="border-cn-border bg-cn-bg rounded-2xl border p-4 text-center">
  <p
    class="text-text-main font-mono text-lg leading-relaxed font-bold break-words select-all"
    data-testid="vss-code"
  >
    {code}
  </p>
  <Button variant="secondary" class="mt-3" onclick={() => void copyText(code, { what: 'code' })}>
    <Copy size={16} class="mr-1.5" />{m.vss_code_copy()}
  </Button>
</div>
<p class="text-text-muted mt-3 text-sm">{m.vss_code_warning()}</p>
