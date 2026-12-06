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

function render(props: { items: any[]; basePrice: number }) {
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

describe('PriceChoicePreview - what the respondent page would charge', () => {
  const vip = {
    id: 'vip',
    type: 'multiple_choice',
    label: 'Ticket',
    options: [
      { id: 'yes', label: 'VIP', priceModifier: 5 },
      { id: 'no', label: 'No', priceModifier: 0 },
    ],
  };
  const gala = {
    id: 'gala',
    type: 'multiple_choice',
    label: 'Gala dish',
    showIf: { answer: { questionId: 'vip', optionIds: ['yes'] } },
    options: [{ id: 'fish', label: 'Fish', priceModifier: 3 }],
  };

  it('adds the supplement of a conditional question only while its condition holds', () => {
    const target = render({ items: [vip, gala], basePrice: 10 });
    const boxes = () => [...target.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    const tick = (label: string) => {
      boxes()
        .find((b) => b.textContent?.includes(label))!
        .click();
      flushSync();
    };
    // The conditional question is not offered while its condition is false.
    expect(boxes()).toHaveLength(2);
    tick('VIP');
    expect(boxes()).toHaveLength(3);
    expect(total(target)).toBe(m.form_price_preview_total({ amount: formatAmount(1500) }));
    tick('Fish');
    expect(total(target)).toBe(m.form_price_preview_total({ amount: formatAmount(1800) }));
    // The condition stops holding: the dish is no longer asked, so its supplement is not charged.
    tick('VIP');
    expect(boxes()).toHaveLength(2);
    expect(total(target)).toBe(m.form_price_preview_total({ amount: formatAmount(1000) }));
  });

  it('ignores the legacy "single" type, as the respondent page does', () => {
    const legacy = {
      id: 'old',
      type: 'single',
      label: 'Old',
      options: [{ id: 'a', label: 'A', priceModifier: 4 }],
    };
    const only = render({ items: [legacy], basePrice: 10 });
    expect(only.querySelector('[data-testid="price-choice-preview"]')).toBeNull();
    const mixed = render({ items: [legacy, vip], basePrice: 10 });
    expect(mixed.textContent).not.toContain('Old');
    expect(total(mixed)).toBe(m.form_price_preview_total({ amount: formatAmount(1000) }));
  });
});
