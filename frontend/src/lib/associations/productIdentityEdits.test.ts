import { describe, expect, it } from 'vitest';
import { basePriceEditable, productIdentityEdits } from './productIdentityEdits';

const product = {
  name: 'T-shirt',
  description: 'Blue' as string | null,
  amountCents: 1000 as number | null,
  allowCustomAmount: false,
};

describe('productIdentityEdits', () => {
  it('sends nothing when nothing changed', () => {
    expect(
      productIdentityEdits(
        product,
        { name: 'T-shirt', description: 'Blue', priceEuros: '10' },
        false
      )
    ).toEqual({ edits: {} });
  });

  it('sends the new name, description and price in cents', () => {
    expect(
      productIdentityEdits(
        product,
        { name: ' Polo ', description: 'Red', priceEuros: '12,50' },
        false
      )
    ).toEqual({ edits: { name: 'Polo', description: 'Red', amountCents: 1250 } });
  });

  it('rounds a float price to whole cents', () => {
    expect(
      productIdentityEdits(
        product,
        { name: 'T-shirt', description: 'Blue', priceEuros: '0.29' },
        false
      )
    ).toEqual({ edits: { amountCents: 29 } });
  });

  it('treats a null description and an empty one as the same', () => {
    expect(
      productIdentityEdits(
        { ...product, description: null },
        { name: 'T-shirt', description: '', priceEuros: '10' },
        false
      )
    ).toEqual({ edits: {} });
  });

  it('refuses an empty name and a price below one cent', () => {
    expect(
      productIdentityEdits(product, { name: ' ', description: '', priceEuros: '10' }, false)
    ).toEqual({
      problem: 'name-required',
    });
    for (const priceEuros of ['0', '0.004', '', 'abc', '-3']) {
      expect(
        productIdentityEdits(product, { name: 'T', description: '', priceEuros }, false)
      ).toEqual({
        problem: 'price-invalid',
      });
    }
  });

  it('never sends a price while a grid is on, whatever the field holds', () => {
    expect(
      productIdentityEdits(product, { name: 'T-shirt', description: 'Blue', priceEuros: '' }, true)
    ).toEqual({ edits: {} });
  });

  it('has no base price for a pay-what-you-want product', () => {
    const free = { amountCents: null, allowCustomAmount: true };
    expect(basePriceEditable(free, false)).toBe(false);
    expect(basePriceEditable({ amountCents: 500, allowCustomAmount: true }, false)).toBe(true);
    expect(basePriceEditable(product, true)).toBe(false);
  });
});
