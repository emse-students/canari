<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import type { BookerResource } from '$lib/bookings/api';
  import { m } from '$lib/paraglide/messages';

  /**
   * WHICH COLUMN ONE BOOKS (D46): pills up to five columns, a list beyond - fourteen pills would
   * wrap into a wall. The page shows this only when a space has several columns (D44). Each option
   * carries how many units one may take in the week read, so a column that is full says so before
   * it is opened.
   */
  interface Props {
    resources: BookerResource[];
    value: string;
    /** Units one may take now, by column id. */
    counts: ReadonlyMap<string, number>;
    onSelect: (id: string) => void;
  }

  let { resources, value, counts, onSelect }: Props = $props();

  /** Up to here the columns are pills, past it a list. */
  const PILL_LIMIT = 5;
  const countOf = (id: string) => counts.get(id) ?? 0;
</script>

<div class="space-y-1" role="group" aria-labelledby="bookings-column-label">
  <p id="bookings-column-label" class="text-text-muted text-xs font-bold">
    {m.bookings_column_label()}
  </p>
  {#if resources.length <= PILL_LIMIT}
    <div class="flex flex-wrap gap-2">
      {#each resources as resource (resource.id)}
        <Button
          variant="bare"
          aria-pressed={resource.id === value}
          onclick={() => onSelect(resource.id)}
          class="min-h-11 rounded-full border px-4 text-sm font-semibold transition-colors {resource.id ===
          value
            ? 'bg-accent text-on-accent border-accent-icon'
            : 'border-cn-border bg-cn-surface text-text-main hover:bg-cn-border/30'}"
        >
          {resource.name}
          <span class="text-xs font-normal opacity-70">
            {m.bookings_column_free_count({ count: countOf(resource.id) })}
          </span>
        </Button>
      {/each}
    </div>
  {:else}
    <Select
      accessibleName={m.bookings_column_label()}
      class="w-full max-w-md"
      {value}
      options={resources.map((resource) => ({
        value: resource.id,
        label: `${resource.name} - ${m.bookings_column_free_count({ count: countOf(resource.id) })}`,
      }))}
      onValueChange={onSelect}
    />
  {/if}
</div>
