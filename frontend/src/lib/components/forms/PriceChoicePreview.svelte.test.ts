// @vitest-environment happy-dom
/**
 * "PRIX POUR CES CHOIX": the organiser's preview totals with the respondent page's own function
 * (`fillPriceState`), so the figure here is the one a respondent would be shown. Supplements are
 * typed in euros, the fill pages hold cents: the unit is the one thing this component translates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { formatAmount } from '$lib/forms/fillAnswers';
import PriceChoicePreview from './PriceChoicePreview.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const items = [
  {
    id: 'menu',
    type: 'single_choice',
    label: 'Menu',
    options: [
      { id: 'std', label: 'Standard', priceModifier: 0 },
      { id: 'vip', label: 'VIP', priceModifier: 2.5 },
    ],
  },
  {
    id: 'extras',
    type: 'multiple_choice',
    label: 'Extras',
    options: [
      { id: 'x1', label: 'Wine', priceModifier: 1 },
      { id: 'x2', label: 'Cake', priceModifier: 3 },
    ],
  },
];

function render(props: { items: unknown[]; basePrice: number }) {
  const target = document.body.appendChild(document.createElement('div'));
  const c = mount(PriceChoicePreview, { target, props });
  mounted.push(() => unmount(c));
  flushSync();
  return target;
}

const total = (target: HTMLElement) =>
  target.querySelector('[data-testid="price-choice-total"]')?.textContent?.trim();

describe('PriceChoicePreview', () => {
  it('shows the base price before any answer is picked', () => {
    const target = render({ items, basePrice: 10 });
    expect(total(target)).toBe(m.form_price_preview_total({ amount: formatAmount(1000) }));
  });

  it('adds the supplements of the ticked options, as the respondent page does', () => {
    const target = render({ items, basePrice: 10 });
    const boxes = target.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    boxes[0].click();
    boxes[1].click();
    flushSync();
    expect(total(target)).toBe(m.form_price_preview_total({ amount: formatAmount(1400) }));
  });

  it('draws nothing for a form where no option carries a price', () => {
    const free = items.map((item) => ({
      ...item,
      options: item.options.map((o) => ({ ...o, priceModifier: 0 })),
    }));
    const target = render({ items: free, basePrice: 10 });
    expect(target.querySelector('[data-testid="price-choice-preview"]')).toBeNull();
  });
});
