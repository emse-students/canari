<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { needsConnectionNow } from '$lib/utils/needsConnection';

  /**
   * The sentence that stands beside (or in place of) a control that needs the server while the app
   * is offline. Renders nothing online. Pair it with `<Button requiresServer>`, which disables the
   * control itself; both read `needsConnectionNow()`, the one source (docs/wiki/offline.md).
   */
  interface Props {
    /** Layout classes only. */
    class?: string;
  }
  let { class: className = '' }: Props = $props();
</script>

{#if needsConnectionNow()}
  <p role="status" data-testid="needs-connection-note" class="text-text-muted text-sm {className}">
    {m.needs_connection_note()}
  </p>
{/if}
