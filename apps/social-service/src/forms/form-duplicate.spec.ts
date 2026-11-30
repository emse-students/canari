/// <reference types="jest" />
import { duplicateInput, freshIdMap, remapIds } from './form-duplicate';

describe('form-duplicate', () => {
  const Q1 = '11111111-1111-4111-8111-111111111111';
  const Q2 = '22222222-2222-4222-8222-222222222222';
  const O1 = '33333333-3333-4333-8333-333333333333';
  const ROW = '44444444-4444-4444-8444-444444444444';
  const items = [
    { id: Q1, label: 'Menu', type: 'single_choice', options: [{ id: O1, label: 'Veggie' }] },
    {
      id: Q2,
      label: 'Table',
      type: 'short_text',
      rows: [{ id: ROW, value: 'r' }],
      showIf: { answer: { questionId: Q1, optionIds: [O1] } },
    },
    // A grid's own ids are scoped to it: a price key is built from them.
    {
      id: 'g',
      type: 'product_grid',
      productGrid: { rows: [{ id: 'row-a' }], cols: [{ id: 'c' }] },
    },
  ];

  it('gives every question, option and row a new id and nothing else', () => {
    const map = freshIdMap(items);
    expect([...map.keys()].sort()).toEqual([Q1, Q2, O1, ROW, 'g'].sort());
    expect(new Set(map.values()).size).toBe(5);
    expect([...map.values()].some((v) => map.has(v))).toBe(false);
  });

  it('carries every reference to a renumbered id, at any depth, and leaves a grid alone', () => {
    const map = freshIdMap(items);
    const out = remapIds(
      { items, submitCondition: { answer: { questionId: Q1, optionIds: [O1] } } },
      map
    );
    expect(out.items[1].showIf).toEqual({
      answer: { questionId: map.get(Q1), optionIds: [map.get(O1)] },
    });
    expect(out.submitCondition).toEqual({
      answer: { questionId: map.get(Q1), optionIds: [map.get(O1)] },
    });
    expect((out.items[2] as any).productGrid).toEqual((items[2] as any).productGrid);
  });

  it('builds a draft create with no date, no banner and no key it was not given', () => {
    const out = duplicateInput(
      {
        title: 'Old',
        items,
        opensAt: '2026-01-01T00:00:00Z',
        closedAt: '2026-02-01T00:00:00Z',
        imageUrl: '/api/media/public/x',
        imageMediaId: 'x',
        clientCreateId: 'old-key',
        basePrice: 500,
      },
      { title: 'Old (copie)', ownerId: 'u1', associationId: 'a1' }
    ) as any;
    expect(out).toMatchObject({
      title: 'Old (copie)',
      ownerId: 'u1',
      associationId: 'a1',
      draft: true,
      basePrice: 500,
      opensAt: undefined,
      closedAt: null,
      clientCreateId: undefined,
    });
    expect(out.imageUrl).toBeUndefined();
    expect(out.imageMediaId).toBeUndefined();
    expect(out.items[0].id).not.toBe(Q1);
  });
});
