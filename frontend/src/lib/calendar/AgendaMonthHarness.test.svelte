<script lang="ts">
  import { createAgendaMonth, type AgendaMonthContext } from './agendaMonth.svelte';

  /** Builds the store inside a component, where its mount hook has somewhere to live. */
  let {
    ctx,
    onReady,
  }: { ctx: AgendaMonthContext; onReady: (m: ReturnType<typeof createAgendaMonth>) => void } =
    $props();
  // svelte-ignore state_referenced_locally
  onReady(createAgendaMonth(ctx));
</script>
