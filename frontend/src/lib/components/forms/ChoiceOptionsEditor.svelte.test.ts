// @vitest-environment happy-dom
/**
 * PRICING BY ANSWER MUST BE FOUND (owner, 2026-12-06): the supplement column used to appear only
 * once payment was on in a section further up, so an organiser looking at the options never saw
 * that an option can cost something. Payment off: an offer that switches it on (a callback the page
 * answers with the payment switch itself). Priced by the grid: the reason, not an offer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import ChoiceOptionsEditor from './ChoiceOptionsEditor.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
  const target = document.body.appendChild(document.createElement('div'));
  const item = { id: 'q', options: [{ id: 'a', label: 'A' }] };
  const c = mount(ChoiceOptionsEditor, { target, props: { item, ...props } });
  mounted.push(() => unmount(c));
  flushSync();
  return target;
}

describe('ChoiceOptionsEditor - the price offer', () => {
  it('offers to add a price while payment is off, and asks the page to switch it on', () => {
    const onEnablePayment = vi.fn();
    const target = render({ onEnablePayment });
    const offer = target.querySelector('[data-testid="option-price-offer"] button');
    expect(offer?.textContent).toContain(m.form_builder_option_add_price());
    expect(target.querySelector('input[type=number]')).toBeNull();
    (offer as HTMLButtonElement).click();
    expect(onEnablePayment).toHaveBeenCalledTimes(1);
  });

  it('shows the supplement column, and no offer, once payment is on', () => {
    const target = render({ showPriceModifier: true, onEnablePayment: vi.fn() });
    expect(target.querySelector('[data-testid="option-price-offer"]')).toBeNull();
    expect(target.querySelector('input[type=number]')).not.toBeNull();
  });

  it('draws no offer where the payment switch could not be turned on', () => {
    const target = render({});
    expect(target.querySelector('[data-testid="option-price-offer"]')).toBeNull();
  });

  it('says why a grid-priced question takes no option price, with no offer', () => {
    const target = render({ pricedByGrid: true, onEnablePayment: vi.fn() });
    expect(target.textContent).toContain(m.form_builder_priced_by_grid());
    expect(target.querySelector('[data-testid="option-price-offer"]')).toBeNull();
  });
});
