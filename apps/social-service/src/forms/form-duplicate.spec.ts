/// <reference types="jest" />
import {
  duplicateInput,
  freshIdMap,
  inputFromForm,
  remapIds,
  trimmedOrNull,
} from './form-duplicate';

describe('form-duplicate', () => {
  const Q1 = '11111111-1111-4111-8111-111111111111';
  const Q2 = '22222222-2222-4222-8222-222222222222';
  const O1 = '33333333-3333-4333-8333-333333333333';
  const items = [
    { id: Q1, label: 'Menu', type: 'single_choice', options: [{ id: O1, label: 'Veggie' }] },
    {
      id: Q2,
      label: 'Table',
      type: 'short_text',
      rows: ['Row A', 'Row B'],
      showIf: { answer: { questionId: Q1, optionIds: [O1] } },
    },
    // A grid's own ids are scoped to it: a price key is built from them.
    {
      id: 'g',
      type: 'product_grid',
      productGrid: { rows: [{ id: 'row-a' }], cols: [{ id: 'c' }] },
    },
  ];

  it('gives every question and option a new id and nothing else', () => {
    const map = freshIdMap(items);
    expect([...map.keys()].sort()).toEqual([Q1, Q2, O1, 'g'].sort());
    expect(new Set(map.values()).size).toBe(4);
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

  it('leaves a label alone even when it reads like an id', () => {
    const map = freshIdMap(items);
    const out = remapIds([{ id: Q1, label: Q1, description: O1 }], map);
    expect(out[0].id).toBe(map.get(Q1));
    expect(out[0].label).toBe(Q1);
    expect(out[0].description).toBe(O1);
  });

  it('keeps no old id anywhere in a rich form once remapped (legacy short ids included)', () => {
    const A = 'item_a1b2c3d4e5f6';
    const B = 'q2';
    const OA = 'opt_zzzzzzzzzz';
    const OB = '99999999-9999-4999-8999-999999999999';
    const rich = {
      items: [
        { id: A, label: 'A', type: 'single_choice', options: [{ id: OA, label: 'x' }] },
        {
          id: B,
          label: 'B',
          type: 'multiple_choice',
          options: [{ id: OB, label: 'y' }],
          dependsOn: A,
          dependsValue: OA,
          showIf: { answer: { questionId: A, optionIds: [OA] } },
        },
      ],
      submitCondition: { answer: { questionId: B, optionIds: [OB] } },
      priceMatrix: {
        dimensions: [
          { id: 'dim-1', kind: 'answer', questionId: A, buckets: [{ id: 'bk1', values: [OA] }] },
        ],
        cells: { bk1: 100, others: 200 },
      },
    };
    const map = freshIdMap(rich.items);
    const json = JSON.stringify(remapIds(rich, map));
    for (const old of [A, B, OA, OB]) expect(json).not.toContain(JSON.stringify(old));
    // What is not an item or option id stays: a dimension and bucket id and the price keys.
    for (const kept of ['dim-1', 'bk1', 'others']) expect(json).toContain(kept);
  });

  it('reads exactly these columns of a stored form, and no other', () => {
    const form = {
      id: 'x',
      ownerId: 'o',
      title: 'T',
      status: 'published',
      opensAt: new Date(),
      closedAt: new Date(),
      imageUrl: 'u',
      imageMediaId: 'm',
      clientCreateId: 'k',
      deletedAt: null,
      staleAskedAt: null,
      createdAt: new Date(),
    } as any;
    expect(Object.keys(inputFromForm(form)).sort()).toEqual(
      [
        'allowAnswerEdit',
        'allowCashPayment',
        'allowMultipleSubmissions',
        'allowOnlinePayment',
        'anonymous',
        'basePrice',
        'cashPaymentExpiryDays',
        'cotisationVariantKey',
        'description',
        'fileRetentionDays',
        'grantsCotisation',
        'guestFields',
        'isPublic',
        'items',
        'maxSeatsPerAnswer',
        'maxSubmissions',
        'paymentMethods',
        'priceMatrix',
        'requiresPayment',
        'respondentFields',
        'submitCondition',
        'waitlistEnabled',
      ].sort()
    );
  });

  it('reads a blank association id as none', () => {
    expect(trimmedOrNull('')).toBeNull();
    expect(trimmedOrNull('   ')).toBeNull();
    expect(trimmedOrNull(undefined)).toBeNull();
    expect(trimmedOrNull(' a1 ')).toBe('a1');
  });

  it('keeps the places of an option quota, under the option new id', () => {
    const quotaItems = [
      {
        id: Q1,
        label: 'Menu',
        type: 'single_choice',
        options: [{ id: O1, label: 'Veggie', quota: 12 }],
      },
    ];
    const map = freshIdMap(quotaItems);
    const out = remapIds({ items: quotaItems }, map);
    expect(out.items[0].options).toEqual([{ id: map.get(O1), label: 'Veggie', quota: 12 }]);
  });
});
