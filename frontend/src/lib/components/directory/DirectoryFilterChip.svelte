<script lang="ts">
  /**
   * ONE FILTER OF THE DIRECTORY, drawn as a chip that opens its small menu (owner, 2026-12-08).
   *
   * Every chip is the same box: the shared compact control height, a pill corner, the field edge.
   * An ACTIVE chip says its value instead of its name and takes the accent edge, so what narrows the
   * list stays visible without a second row; "Tous" in the menu clears it. The menu is the shared
   * `Picker` (a sheet under the thumb on a phone, a popover on a wide screen).
   */
  import { ChevronDown } from '@lucide/svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';

  interface Props {
    /** The filter's name: the chip's text while idle, and the menu's title. */
    label: string;
    /** The chosen option's value; `''` is "no filter". */
    value: string;
    options: PickerOption[];
    onValueChange: (value: string) => void;
    /** Marks the chip for the page's tests and the filter it stands for. */
    filterKey: string;
  }

  let { label, value, options, onValueChange, filterKey }: Props = $props();

  const active = $derived(value !== '');
  /** The ONE size and corner of every chip; only the edge tells an active one apart. */
  const CHIP =
    'ui-control ui-control--compact inline-flex shrink-0 items-center gap-1.5 rounded-full text-sm font-semibold whitespace-nowrap cursor-pointer transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent/40';
  const triggerClass = $derived(
    `${CHIP} ${active ? 'border-accent-icon bg-cn-surface-alt text-text-main' : 'bg-cn-surface text-text-muted hover:text-text-main'}`
  );
  const shownLabel = (selected: PickerOption | undefined) =>
    active && selected ? selected.label : label;
</script>

<span
  class="inline-flex shrink-0"
  data-directory-chip={filterKey}
  data-active={active || undefined}
>
  <Picker {value} {options} {label} {triggerClass} {onValueChange}>
    {#snippet trigger(selected)}
      <span class="max-w-40 truncate">{shownLabel(selected)}</span>
      <ChevronDown size={14} strokeWidth={2.5} class="shrink-0" />
    {/snippet}
  </Picker>
</span>
