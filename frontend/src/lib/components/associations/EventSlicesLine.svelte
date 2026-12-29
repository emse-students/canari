<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { groupSlices, type EventSliceLine } from '$lib/associations/eventSlices';

  /** One line per space slice of an event: who validated, who is still asked, who refused and why. */
  let { slices }: { slices: readonly EventSliceLine[] | undefined } = $props();

  const grouped = $derived(groupSlices(slices));
  const nameOf = (s: EventSliceLine) => s.governorName ?? m.asso_calendar_slice_platform();
  const total = $derived(
    grouped.validated.length + grouped.pending.length + grouped.rejected.length
  );
</script>

{#if total > 1}
  <p class="text-text-muted mt-1 text-xs" data-testid="event-slices-line">
    {#if grouped.validated.length > 0}
      <span>{m.asso_calendar_slice_validated()}{grouped.validated.map(nameOf).join(', ')}</span>
    {/if}
    {#if grouped.pending.length > 0}
      <span> - {m.asso_calendar_slice_pending()}{grouped.pending.map(nameOf).join(', ')}</span>
    {/if}
    {#each grouped.rejected as s (s.governorName ?? 'platform')}
      <span>
        - {m.asso_calendar_slice_rejected()}{nameOf(s)}{s.reason?.trim() ? ` (${s.reason})` : ''}
      </span>
    {/each}
  </p>
{/if}
