<script lang="ts">
  import Picker from '$lib/components/ui/Picker.svelte';
  import CheckboxGroup from '$lib/components/ui/CheckboxGroup.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import FormSection from './FormSection.svelte';
  import { Calculator } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import type { FormItem } from '$lib/forms/api';
  import { fillPriceState, NO_PRICING_SLICE } from '$lib/forms/fillPricing';
  import { formatAmount, type Selections } from '$lib/forms/fillAnswers';

  /**
   * "PRIX POUR CES CHOIX" (owner, 2026-12-06): the organiser picks answers and reads the total a
   * respondent would pay, so a supplement is checked while it is typed instead of discovered after
   * publishing ("setting the price according to the answers was not intuitive at all").
   *
   * The total is NOT computed here: it is `fillPriceState`, the very function the respondent's
   * page (`/forms/:id`) totals with, fed the form as a one-price form (`NO_PRICING_SLICE`). The
   * only translation is units - the editor holds euros, the fill pages cents. A grid-priced form
   * never gets this preview: its cells come from the server's slices, which a draft has none of.
   */
  interface Props {
    /** The editor's questions: option supplements are in EUROS, as the builder types them. */
    items: any[];
    /** The form's single price, in euros. */
    basePrice: number;
  }

  let { items, basePrice }: Props = $props();

  const CHOICE_TYPES = ['single_choice', 'dropdown', 'single', 'multiple_choice'];

  /** The choice questions the preview can answer, in cents, options without an id left out. */
  const choiceItems = $derived(
    (items ?? [])
      .filter((item) => CHOICE_TYPES.includes(item.type))
      .map((item) => ({
        ...item,
        options: (item.options ?? [])
          .filter((opt: any) => !!opt.id)
          .map((opt: any) => ({
            ...opt,
            priceModifier: Math.round((opt.priceModifier ?? 0) * 100),
          })),
      })) as FormItem[]
  );

  /** Only a form with a supplement somewhere has anything to preview. */
  const hasSupplement = $derived(
    choiceItems.some((item) => item.options?.some((opt) => opt.priceModifier !== 0))
  );

  let picked = $state<Selections>({});

  const total = $derived(
    fillPriceState({
      basePrice: Math.round((basePrice || 0) * 100),
      slices: NO_PRICING_SLICE,
      items: choiceItems,
      visibleItems: choiceItems,
      selections: picked,
    }).total
  );

  function pickerOptions(item: FormItem): PickerOption[] {
    return [
      { value: '', label: m.form_price_preview_none() },
      ...(item.options ?? []).map((opt) => ({
        value: opt.id as string,
        label:
          opt.priceModifier !== 0
            ? `${opt.label} (${opt.priceModifier > 0 ? '+' : ''}${formatAmount(opt.priceModifier)})`
            : opt.label,
      })),
    ];
  }

  function pick(item: FormItem, value: string) {
    Log.d('PriceChoicePreview', `preview answer of ${item.id} set`);
    picked = { ...picked, [item.id]: value };
  }
</script>

{#if hasSupplement}
  <FormSection title={m.form_price_preview_title()} icon={Calculator}>
    <div class="space-y-3" data-testid="price-choice-preview">
      <p class="text-text-muted text-xs">{m.form_price_preview_hint()}</p>
      {#each choiceItems as item (item.id)}
        {#if item.type === 'multiple_choice'}
          <CheckboxGroup
            label={item.label}
            options={(item.options ?? []).map((opt) => ({
              value: opt.id as string,
              label: opt.label,
              hint:
                opt.priceModifier !== 0
                  ? `${opt.priceModifier > 0 ? '+' : ''}${formatAmount(opt.priceModifier)}`
                  : undefined,
            }))}
            bind:selected={
              () => (picked[item.id] as string[] | undefined) ?? [],
              (v) => (picked = { ...picked, [item.id]: v })
            }
          />
        {:else}
          <Picker
            variant="field"
            label={item.label}
            value={(picked[item.id] as string | undefined) ?? ''}
            options={pickerOptions(item)}
            placeholder={m.form_price_preview_none()}
            onValueChange={(v) => pick(item, v)}
          />
        {/if}
      {/each}
      <p class="text-text-main text-base font-bold" data-testid="price-choice-total">
        {m.form_price_preview_total({ amount: formatAmount(total) })}
      </p>
    </div>
  </FormSection>
{/if}
