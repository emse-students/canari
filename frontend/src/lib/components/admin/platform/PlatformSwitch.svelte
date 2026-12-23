<script lang="ts">
  import Picker from '$lib/components/ui/Picker.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';

  /**
   * ONE CHOICE OF THE PLATFORM PAGE: a short label, an (i) pill holding the explanation, and the
   * picker. The sentence of consequences is behind the pill, never under the control.
   */
  interface Props {
    id: string;
    label: string;
    /** The explanation behind the (i) pill. */
    hint: string;
    value: string;
    options: PickerOption[];
    onchange: (value: string) => void;
  }

  let { id, label, hint, value, options, onchange }: Props = $props();
</script>

<div class="space-y-1.5">
  <div class="flex items-center gap-1">
    <label for={id} class="text-text-main text-sm font-bold">{label}</label>
    <InfoTip {label} text={hint} />
  </div>
  <Picker
    {id}
    {value}
    {options}
    {label}
    triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
    onValueChange={onchange}
  />
</div>
