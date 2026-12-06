<script lang="ts">
  import Picker from '$lib/components/ui/Picker.svelte';
  import CheckboxGroup from '$lib/components/ui/CheckboxGroup.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import FormSection from './FormSection.svelte';
  import { Calculator } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import type { FormItem, FormOption } from '$lib/forms/api';
  import { fillPriceState, NO_PRICING_SLICE } from '$lib/forms/fillPricing';
  import { formatAmount, visibleItems, type Selections } from '$lib/forms/fillAnswers';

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
  /** A question as the editor holds it: the shape of `FormItem`, option supplements in EUROS. */
  type EditorItem = Omit<FormItem, 'options'> & { options?: FormOption[] };

  interface Props {
    /** The editor's questions, `priceModifier` of each option in EUROS (a `FormItem` holds cents). */
    items: EditorItem[];
    /** The form's single price, in EUROS. */
    basePrice: number;
  }

  let { items, basePrice }: Props = $props();

  /**
   * The types `fillPriceState` adds a supplement for: exactly its `sliceState` list, so a type it
   * ignores (the legacy `single`) is neither offered nor added here - the preview never shows a
   * figure the respondent's page would not charge.
   */
  const CHOICE_TYPES = ['single_choice', 'dropdown', 'multiple_choice'];

  const toCents = (euros: number | undefined) => Math.round((euros ?? 0) * 100);

  /** The choice questions the preview can answer, in cents, options without an id left out. */
  const choiceItems = $derived(
    (items ?? [])
      .filter((item) => CHOICE_TYPES.includes(item.type))
      .map((item) => ({
        ...item,
        options: (item.options ?? [])
          .filter((opt) => !!opt.id)
          .map((opt) => ({ ...opt, priceModifier: toCents(opt.priceModifier) })),
      })) as FormItem[]
  );

  /** Only a form with a supplement somewhere has anything to preview. */
  const hasSupplement = $derived(
    choiceItems.some((item) => item.options?.some((opt) => opt.priceModifier !== 0))
  );

  let picked = $state<Selections>({});

  /**
   * The questions a respondent would be shown for these picks: the SAME condition helper the fill
   * page uses (`visibleItems`), so a conditional question's supplement is not added while its
   * condition is false. Only the answer half of a condition is known here; the profile half is the
   * server's and a draft has no person.
   */
  const shown = $derived(visibleItems(choiceItems, picked));

  const total = $derived(
    fillPriceState({
      basePrice: toCents(basePrice),
      slices: NO_PRICING_SLICE,
      items: choiceItems,
      visibleItems: shown,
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
      {#each shown as item (item.id)}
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
      <p
        class="text-text-main text-base font-bold"
        data-testid="price-choice-total"
        aria-live="polite"
      >
        {m.form_price_preview_total({ amount: formatAmount(total) })}
      </p>
    </div>
  </FormSection>
{/if}
