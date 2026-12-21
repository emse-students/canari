<script lang="ts">
  import { associationAccentHex } from '$lib/associations/accent';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE ASSOCIATIONS OF THE AGENDA FILTER: one row each, a colour dot, a checkbox. What is checked is
   * shown. It only draws and reports - the page owns the set, remembers it and filters the month
   * (`calendar/agendaAssociationFilter.ts`).
   */
  interface Props {
    associations: { id: string; name: string; color?: string | null }[];
    /** Ids the reader hid. */
    hidden: ReadonlySet<string>;
    onToggle: (id: string) => void;
    onShowAll: () => void;
  }

  let { associations, hidden, onToggle, onShowAll }: Props = $props();
</script>

<div class="flex w-72 max-w-full flex-col gap-1" data-agenda-association-list>
  <div class="flex items-center justify-between gap-2 px-1 pb-1">
    <p class="text-text-main text-sm font-bold">{m.calendar_association_filter_title()}</p>
    {#if hidden.size > 0}
      <Button variant="link" class="text-xs" onclick={onShowAll}>
        {m.calendar_association_filter_show_all()}
      </Button>
    {/if}
  </div>
  {#if associations.length === 0}
    <p class="text-text-muted px-1 py-2 text-sm" data-agenda-association-empty>
      {m.calendar_association_filter_empty()}
    </p>
  {/if}
  <ul class="max-h-80 overflow-y-auto">
    {#each associations as association (association.id)}
      <li>
        <label
          class="hover:bg-cn-bg flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm"
        >
          <input
            type="checkbox"
            class="accent-accent h-4 w-4 shrink-0"
            checked={!hidden.has(association.id)}
            onchange={() => onToggle(association.id)}
          />
          <span
            class="h-3 w-3 shrink-0 rounded-full"
            style="background:{associationAccentHex(association)};"
            aria-hidden="true"
          ></span>
          <span class="text-text-main min-w-0 flex-1 truncate">{association.name}</span>
        </label>
      </li>
    {/each}
  </ul>
</div>
