<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    askProbeWhileBlocked,
    needsConnectionNow,
    retryReachability,
  } from '$lib/utils/needsConnection';

  /**
   * The sentence that stands beside (or in place of) a control that needs the server while the app
   * is offline. Renders nothing online. Pair it with `<Button requiresServer>`, which disables the
   * control itself; both read `needsConnectionNow()`, the one source (docs/wiki/offline.md).
   *
   * It also carries the way OUT of a wrong verdict: a "Retry" that runs one probe, and one probe
   * asked when the note appears while the device has a link. Without it a user alone on a screen
   * whose only control is gated could stay disabled behind a stalled-request verdict the server
   * would contradict. Give it an `id` and point the control's `aria-describedby` at it.
   */
  interface Props {
    /** Layout classes only. */
    class?: string;
    /** Target of the control's `aria-describedby`. */
    id?: string;
  }
  let { class: className = '', id }: Props = $props();

  const blocked = $derived(needsConnectionNow());
  $effect(() => {
    if (blocked) askProbeWhileBlocked('needs-connection note shown');
  });
</script>

{#if blocked}
  <div class="flex flex-wrap items-center gap-x-2 {className}">
    <p {id} role="status" data-testid="needs-connection-note" class="text-text-muted text-sm">
      {m.needs_connection_note()}
    </p>
    <Button variant="link" data-testid="needs-connection-retry" onclick={retryReachability}>
      {m.needs_connection_retry()}
    </Button>
  </div>
{/if}
