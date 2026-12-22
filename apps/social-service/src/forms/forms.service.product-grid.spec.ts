import { BadRequestException, HttpException, ValidationPipe } from '@nestjs/common';
import axios from 'axios';
import { FormsService } from './forms.service';
import { SubmitFormDto } from './dto/form.dto';
import type { ProductGrid } from './product-grid-contract';
import type { ProductGridRefusalBody } from './product-grid';
import type { PricingFacts } from '../pricing/audience';
import { factsOf } from '../pricing/facts.it-fixture';
import { PROVIDER_MAX_AMOUNT_CENTS } from '../common/core-payment-error';

/**
 * THE PRICED GRID THROUGH `FormsService` (WP-G1): what a save refuses and stores, what each page is
 * told, and what a submit CHARGES - computed from the stored grid and the payer's category, never
 * from anything the client sent - down to the one amount handed to Lydia.
 */

const COTISANT: PricingFacts = factsOf({ promo: 2024, cotisationTiers: [null] });
const NOBODY: PricingFacts = factsOf();

/** Hoodie: two colours x two sizes, Noir closed in XS, at most 3 per cell. */
const hoodie = (pricing: ProductGrid['pricing']): ProductGrid => ({
  rows: [
    { id: 'vert', label: 'Vert' },
    { id: 'noir', label: 'Noir' },
  ],
  columns: [
    { id: 'xs', label: 'XS' },
    { id: 'm', label: 'M' },
  ],
  maxPerCell: 3,
  closedCells: ['noir:xs'],
  pricing,
});
const COTISATION_TIERS = {
  id: 'cot',
  kind: 'cotisation' as const,
  buckets: [{ id: 'cotisant', label: 'Cotisant', anyTier: true }],
};
const SINGLE_TIERED = hoodie({
  mode: 'single',
  tiers: COTISATION_TIERS,
  prices: { cotisant: { '*': 2500 }, _others: { '*': 3000 } },
});

const gridItem = (productGrid: unknown = SINGLE_TIERED, over: Record<string, unknown> = {}) => ({
  id: 'q-grid',
  label: 'Sweat capuche',
  type: 'product_grid',
  // The "Obligatoire" switch, off by default (owner, 2026-11-13).
  required: false,
  productGrid,
  ...over,
});

const baseForm = (over: Record<string, unknown> = {}) => ({
  id: 'f1',
  ownerId: 'u-owner',
  associationId: 'a1',
  title: 'Merch',
  isPublic: false,
  anonymous: false,
  requiresPayment: true,
  currency: 'eur',
  basePrice: 0,
  allowMultipleSubmissions: true,
  allowCashPayment: false,
  maxSubmissions: null,
  opensAt: null,
  closedAt: null,
  priceMatrix: null,
  submitCondition: null,
  items: [gridItem()],
  ...over,
});

function makeService(opts: { form?: Record<string, unknown>; facts?: PricingFacts } = {}) {
  const saved: Record<string, unknown>[] = [];
  const manager: any = {
    query: jest.fn(() => Promise.resolve([])),
    findOne: jest.fn(() => Promise.resolve(null)),
    find: jest.fn(() => Promise.resolve([])),
    count: jest.fn(() => Promise.resolve(0)),
    create: jest.fn((_entity: unknown, row: Record<string, unknown>) => row),
    save: jest.fn((row: Record<string, unknown>) => {
      saved.push(row);
      return Promise.resolve({ id: 's1', ...row });
    }),
    update: jest.fn(() => Promise.resolve()),
  };
  const form = opts.form ?? baseForm();
  const formRepo: any = {
    findOne: jest.fn(() => Promise.resolve(form)),
    save: jest.fn((x: unknown) => Promise.resolve(x)),
    create: jest.fn((x: unknown) => x),
    manager: { query: jest.fn(() => Promise.resolve([])) },
  };
  // A form published at once by an association is stored in a transaction that also writes its
  // followers' opening rows (engagement WP-4): the save is still `formRepo.save`, the rows a no-op.
  formRepo.manager = {
    transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) =>
      fn({
        save: async (_entity: unknown, x: unknown) => ({
          id: 'f-new',
          ...(await formRepo.save(x)),
        }),
        query: jest.fn(() => Promise.resolve([])),
      })
    ),
  };
  const submissionRepo: any = {
    count: jest.fn(() => Promise.resolve(0)),
    findOne: jest.fn(() => Promise.resolve(null)),
    find: jest.fn(() => Promise.resolve([])),
    update: jest.fn(() => Promise.resolve()),
    manager: { transaction: jest.fn((_l: string, fn: any) => fn(manager)) },
  };
  // As `PricingFactsService.build`: a guest (no account) holds no cotisation, no promo, no formation.
  const pricingFacts: any = {
    build: jest.fn((input: { userId?: string; answers: Record<string, string[]> }) =>
      Promise.resolve({
        ...(input.userId ? (opts.facts ?? NOBODY) : NOBODY),
        answers: input.answers ?? {},
      })
    ),
  };
  const userTagService: any = {
    listCotisationTiers: jest.fn(() => Promise.resolve([{ variantKey: null }])),
    cotisationModeOf: jest.fn(() => Promise.resolve('simple')),
  };
  const service = new FormsService(
    formRepo,
    submissionRepo,
    {} as any,
    { get: jest.fn(() => 'https://canari.example') } as any,
    {
      isMember: jest.fn(() => Promise.resolve(true)),
      collectsNow: jest.fn(() => Promise.resolve(true)),
      assertPaymentsReady: jest.fn(() => Promise.resolve()),
      canTakePaymentsNow: jest.fn(() => Promise.resolve(true)),
      getPaymentAccountId: jest.fn(() => Promise.resolve('vendor')),
      noteLydiaRequestIssued: jest.fn(() => Promise.resolve()),
      getActivePaymentProvider: jest.fn(() => Promise.resolve('lydia')),
      collectionSubjectOf: jest.fn(() => Promise.resolve(null)),
      mayAct: jest.fn(() => Promise.resolve(true)),
    } as any,
    userTagService,
    {} as any,
    pricingFacts,
    { count: jest.fn() } as any,
    {} as any,
    { enabled: () => false } as any,
    {} as any // FormItemImagesService
  );
  return { service, saved, manager, formRepo, submissionRepo, userTagService };
}

/** The 400's body: its code, read where a client reads it. */
async function refusalCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return (error.getResponse() as { code?: string }).code;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

let post: jest.SpyInstance;
const savedSecret = process.env.INTERNAL_SECRET;
// A guest's paid answer is counted under an HMAC of the internal secret (`guest-visitor.ts`).
beforeAll(() => {
  process.env.INTERNAL_SECRET = 'internal-secret-for-spec';
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.INTERNAL_SECRET;
  else process.env.INTERNAL_SECRET = savedSecret;
});
beforeEach(() => {
  post = jest.spyOn(axios, 'post').mockResolvedValue({
    data: { url: 'https://lydia.example/pay', id: 'a'.repeat(32), requestId: '9001' },
  });
});
afterEach(() => jest.restoreAllMocks());

/** The one amount the last submit asked core-service to charge. */
const chargedCents = () => {
  const [, body] = post.mock.calls[post.mock.calls.length - 1] as [string, any];
  expect(body.lineItems).toHaveLength(1);
  expect(body.lineItems[0].quantity).toBe(1);
  return body.lineItems[0].price_data.unit_amount as number;
};

describe('FormsService - product grid: the save', () => {
  const createInput = (over: Record<string, unknown> = {}) =>
    ({
      title: 'Merch',
      basePrice: 0,
      currency: 'eur',
      requiresPayment: true,
      allowMultipleSubmissions: true,
      ownerId: 'u-owner',
      associationId: 'a1',
      items: [gridItem()],
      ...over,
    }) as any;

  it('stores the grid normalised: labels trimmed, unknown fields dropped, required kept', async () => {
    const { service } = makeService();
    const messy = {
      ...SINGLE_TIERED,
      rows: [
        { id: 'vert', label: '  Vert ', colour: '#0f0' },
        { id: 'noir', label: 'Noir' },
      ],
      stock: 12,
    };
    const form: any = await service.create(createInput({ items: [gridItem(messy)] }));
    const stored = form.items[0].productGrid;
    expect(stored.rows[0]).toEqual({ id: 'vert', label: 'Vert' });
    expect(stored).not.toHaveProperty('stock');
    expect(stored.pricing.tiers).toEqual(COTISATION_TIERS);
  });

  it('drops a grid definition carried by another question type', async () => {
    const { service } = makeService();
    const form: any = await service.create(
      createInput({
        items: [{ id: 'q1', label: 'Nom', type: 'short_text', required: true, productGrid: {} }],
      })
    );
    expect(form.items[0]).not.toHaveProperty('productGrid');
  });

  it('refuses each broken definition with its code', async () => {
    const { service } = makeService();
    expect(await refusalCode(service.create(createInput({ requiresPayment: false })))).toBe(
      'PRODUCT_GRID_REQUIRES_PAYMENT'
    );
    expect(
      await refusalCode(
        service.create(
          createInput({
            items: [
              gridItem({
                ...SINGLE_TIERED,
                columns: [
                  { id: 'xs', label: 'M' },
                  { id: 'm', label: 'm' },
                ],
              }),
            ],
          })
        )
      )
    ).toBe('PRODUCT_GRID_DUPLICATE_LABEL');
  });

  it('judges the tier criterion against the association: an unknown cotisation tier is refused', async () => {
    const { service } = makeService();
    const unknownTier = {
      ...SINGLE_TIERED,
      pricing: {
        ...SINGLE_TIERED.pricing,
        tiers: {
          ...COTISATION_TIERS,
          buckets: [{ id: 'cotisant', label: 'C', variantKeys: ['gold'] }],
        },
      },
    };
    expect(await refusalCode(service.create(createInput({ items: [gridItem(unknownTier)] })))).toBe(
      'PRODUCT_GRID_TIER_INVALID'
    );
    // A personal form has no association to be a member of.
    expect(await refusalCode(service.create(createInput({ associationId: undefined })))).toBe(
      'PRODUCT_GRID_TIER_INVALID'
    );
  });

  it('names the refused question in the 400, so the editor draws it under its grid', async () => {
    const { service } = makeService();
    const unknownTier = {
      ...SINGLE_TIERED,
      pricing: {
        ...SINGLE_TIERED.pricing,
        tiers: {
          ...COTISATION_TIERS,
          buckets: [{ id: 'cotisant', label: 'C', variantKeys: ['gold'] }],
        },
      },
    };
    const refusal = await service
      .create(createInput({ items: [gridItem(unknownTier)] }))
      .then(() => null)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(BadRequestException);
    const body = (refusal as BadRequestException).getResponse() as ProductGridRefusalBody;
    expect(body).toEqual({
      statusCode: 400,
      code: 'PRODUCT_GRID_TIER_INVALID',
      message: expect.any(String),
      itemId: 'q-grid',
    });
    // A structural refusal names its question the same way.
    const missing = await service
      .create(createInput({ items: [gridItem({ ...SINGLE_TIERED, rows: [] }, { id: 'q-other' })] }))
      .catch((error: unknown) => error);
    expect(((missing as BadRequestException).getResponse() as ProductGridRefusalBody).itemId).toBe(
      'q-other'
    );
  });

  it('a public form must price "everyone else", which every guest pays', async () => {
    const { service } = makeService();
    const noGuestPrice = {
      ...SINGLE_TIERED,
      pricing: { ...SINGLE_TIERED.pricing, prices: { cotisant: { '*': 2500 } } },
    };
    expect(
      await refusalCode(
        service.create(createInput({ isPublic: true, items: [gridItem(noGuestPrice)] }))
      )
    ).toBe('PRODUCT_GRID_GUEST_PRICE_MISSING');
  });

  it('stores each grid "Obligatoire" switch as an editor that draws it sent it', async () => {
    const { service } = makeService();
    const form: any = await service.create(
      createInput({
        items: [
          gridItem(SINGLE_TIERED, { required: true }),
          gridItem(SINGLE_TIERED, { id: 'q-2' }),
        ],
      })
    );
    expect(form.items.map((item: any) => item.required)).toEqual([true, false]);
  });

  it('an edit stores each grid flag as sent, both ways, and a stored grid can be turned off', async () => {
    const stored = baseForm({
      items: [
        gridItem(SINGLE_TIERED, { required: true }),
        gridItem(SINGLE_TIERED, { id: 'q-2', required: false }),
      ],
    });
    const { service, formRepo } = makeService({ form: stored });
    const sent = [
      gridItem(SINGLE_TIERED, { required: false }),
      gridItem(SINGLE_TIERED, { id: 'q-2', required: true }),
      gridItem(SINGLE_TIERED, { id: 'q-3', required: true }),
    ];
    await service.update('f1', { items: sent } as any, 'u-owner', false);
    const written = formRepo.save.mock.calls.at(-1)[0];
    expect(written.items.map((item: any) => [item.id, item.required])).toEqual([
      ['q-grid', false],
      ['q-2', true],
      ['q-3', true],
    ]);
  });

  it('a stored revision still carrying a stale gridRequiredSwitch is read without it, each grid keeping its flag', async () => {
    const { service, formRepo } = makeService({
      form: baseForm({
        items: [
          gridItem(SINGLE_TIERED, { required: true }),
          gridItem(SINGLE_TIERED, { id: 'q-2', required: false }),
        ],
      }),
    });
    const document = {
      ...createInput({
        items: [
          gridItem(SINGLE_TIERED, { required: true }),
          gridItem(SINGLE_TIERED, { id: 'q-2', required: false }),
        ],
      }),
      gridRequiredSwitch: true,
    };
    const dto = await (service as any).validatedRevision(document);
    expect(dto).not.toHaveProperty('gridRequiredSwitch');
    expect(dto.items.map((item: any) => [item.id, item.required])).toEqual([
      ['q-grid', true],
      ['q-2', false],
    ]);
    await service.update('f1', dto, 'u-owner', false);
    const written = formRepo.save.mock.calls.at(-1)[0];
    expect(written).not.toHaveProperty('gridRequiredSwitch');
    expect(written.items.map((item: any) => [item.id, item.required])).toEqual([
      ['q-grid', true],
      ['q-2', false],
    ]);
  });

  it('an edit that only switches payment off is judged against the stored grid', async () => {
    const { service } = makeService();
    expect(
      await refusalCode(service.update('f1', { requiresPayment: false } as any, 'u-owner', false))
    ).toBe('PRODUCT_GRID_REQUIRES_PAYMENT');
  });
});

describe('FormsService - product grid: what a page is told', () => {
  it('a member is told the prices of THEIR category only', async () => {
    const { service } = makeService({ facts: COTISANT });
    const check = await service.hasSubmission('f1', 'u1');
    expect(check.productGridPrices).toEqual({
      'q-grid': { tierId: 'cotisant', tierLabel: 'Cotisant', prices: { '*': 2500 } },
    });
  });

  it('a guest reads the grid without its price lists, and the "everyone else" prices', async () => {
    const { service } = makeService({ form: baseForm({ isPublic: true }) });
    const view: any = await service.getPublic('f1');
    expect(view.items[0].productGrid.pricing).toEqual({ mode: 'single' });
    expect(view.items[0].productGrid.closedCells).toEqual(['noir:xs']);
    expect(JSON.stringify(view.items)).not.toContain('2500');
    expect(view.productGridPrices['q-grid']).toEqual({
      tierId: '_others',
      tierLabel: null,
      prices: { '*': 3000 },
    });
  });
});

describe('FormsService - product grid: what a submit charges', () => {
  const submit = (service: FormsService, answers: Record<string, unknown>, extra = {}) =>
    service.submit('f1', { userId: 'u1', answers, ...extra } as any);

  it('a cotisant pays the cotisant price per unit, and Lydia is asked for exactly the sum', async () => {
    const { service, saved } = makeService({ facts: COTISANT });
    await submit(service, { 'q-grid': { 'vert:m': 2, 'noir:m': 1 } });
    expect(chargedCents()).toBe(3 * 2500);
    expect(saved[0].totalPaid).toBe(7500);
    expect(saved[0].answers).toEqual({ 'q-grid': { 'vert:m': 2, 'noir:m': 1 } });
    expect(saved[0].lines).toEqual([
      expect.objectContaining({
        rowLabel: 'Vert',
        colLabel: 'M',
        quantity: 2,
        unitCents: 2500,
        lineCents: 5000,
        tierId: 'cotisant',
        tierLabel: 'Cotisant',
      }),
      expect.objectContaining({
        rowLabel: 'Noir',
        colLabel: 'M',
        quantity: 1,
        unitCents: 2500,
        lineCents: 2500,
      }),
    ]);
  });

  it('a member in no category pays "everyone else"', async () => {
    const { service } = makeService({ facts: NOBODY });
    await submit(service, { 'q-grid': { 'vert:xs': 1 } });
    expect(chargedCents()).toBe(3000);
  });

  it('a guest pays "everyone else"', async () => {
    const { service, saved } = makeService({ form: baseForm({ isPublic: true }), facts: COTISANT });
    await service.submit(
      'f1',
      { answers: { 'q-grid': { 'vert:m': 1 } } } as any,
      'guest',
      '198.51.100.7'
    );
    expect(chargedCents()).toBe(3000);
    expect(saved[0].userId).toBeNull();
    expect((saved[0].lines as any[])[0].tierId).toBe('_others');
  });

  it('per_row and per_column read the row, or the column, price; with a promo tier', async () => {
    const promo = {
      id: 'p',
      kind: 'promo' as const,
      buckets: [{ id: 'p24', label: '1A', values: [2024] }],
    };
    const perRow = hoodie({
      mode: 'per_row',
      tiers: promo,
      prices: { p24: { vert: 2000, noir: 2200 }, _others: { vert: 2600, noir: 2800 } },
    });
    const a = makeService({ form: baseForm({ items: [gridItem(perRow)] }), facts: COTISANT });
    await submit(a.service, { 'q-grid': { 'vert:m': 1, 'noir:m': 2 } });
    expect(chargedCents()).toBe(2000 + 2 * 2200);

    const perColumn = hoodie({
      mode: 'per_column',
      tiers: null,
      prices: { _all: { xs: 2500, m: 2800 } },
    });
    const b = makeService({ form: baseForm({ items: [gridItem(perColumn)] }) });
    await submit(b.service, { 'q-grid': { 'vert:xs': 3, 'vert:m': 1 } });
    expect(chargedCents()).toBe(3 * 2500 + 2800);
  });

  it('adds to the base price and to a choice supplement', async () => {
    const supplement = {
      id: 'q-livr',
      label: 'Livraison',
      type: 'single_choice',
      required: true,
      options: [{ id: 'o-oui', label: 'Oui', priceModifier: 400 }],
    };
    const { service } = makeService({
      form: baseForm({ basePrice: 100, items: [gridItem(), supplement] }),
    });
    await submit(service, { 'q-grid': { 'vert:m': 1 }, 'q-livr': 'o-oui' });
    expect(chargedCents()).toBe(100 + 3000 + 400);
  });

  it('never reads an amount from the client', async () => {
    const { service, saved } = makeService({ facts: COTISANT });
    await submit(
      service,
      { 'q-grid': { 'vert:m': 1 } },
      {
        totalPaid: 1,
        amount: 1,
        lines: [{ unitCents: 1 }],
        productGridPrices: { 'q-grid': { prices: { '*': 1 } } },
      }
    );
    expect(chargedCents()).toBe(2500);
    expect(saved[0].totalPaid).toBe(2500);
  });

  it('refuses a forged answer, coded, before any row is written', async () => {
    const { service, saved } = makeService();
    const cases: [unknown, string][] = [
      ['', 'PRODUCT_GRID_ANSWER_MISSING'],
      [['vert:m'], 'PRODUCT_GRID_ANSWER_MISSING'],
      [{ 'rose:m': 1 }, 'PRODUCT_GRID_UNKNOWN_CELL'],
      [{ 'vert:m': 4 }, 'PRODUCT_GRID_QUANTITY_INVALID'],
      [{ 'vert:m': 1.5 }, 'PRODUCT_GRID_QUANTITY_INVALID'],
      [{ 'vert:m': -2, 'noir:m': 3 }, 'PRODUCT_GRID_QUANTITY_INVALID'],
      [{ 'noir:xs': 1 }, 'PRODUCT_GRID_CELL_CLOSED'],
    ];
    for (const [answer, code] of cases) {
      expect(await refusalCode(submit(service, { 'q-grid': answer }))).toBe(code);
    }
    expect(saved).toHaveLength(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('a grid the person does not see is neither required nor charged nor stored', async () => {
    const hidden = gridItem(SINGLE_TIERED, { showIf: { promo: { values: [2020] } } });
    const name = { id: 'q1', label: 'Nom', type: 'short_text', required: true };
    const { service, saved } = makeService({
      form: baseForm({ items: [name, hidden] }),
      facts: COTISANT,
    });
    await submit(service, { q1: 'Ada', 'q-grid': { 'vert:m': 1 } });
    expect(saved[0].answers).toEqual({ q1: 'Ada' });
    expect(saved[0].lines).toBeNull();
    expect(saved[0].paymentStatus).toBe('free');
  });

  it('a cash order keeps its lines and goes to pending_cash, at the same total', async () => {
    const { service, saved, submissionRepo } = makeService({
      form: baseForm({ allowCashPayment: true, cashPaymentExpiryDays: 3 }),
    });
    const result: any = await submit(
      service,
      { 'q-grid': { 'vert:m': 2 } },
      { paymentMethod: 'cash' }
    );
    expect(result.cashPayment).toBe(true);
    expect(saved[0].totalPaid).toBe(6000);
    expect((saved[0].lines as any[])[0].quantity).toBe(2);
    expect(submissionRepo.update).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ paymentStatus: 'pending_cash' })
    );
    expect(post).not.toHaveBeenCalled();
  });

  it('a total above the payable maximum is refused before any row is written, cash included', async () => {
    // Three units at 40 % of the maximum each: one unit is payable, three are not.
    const unit = Math.ceil(PROVIDER_MAX_AMOUNT_CENTS * 0.4);
    const dear = hoodie({ mode: 'single', tiers: null, prices: { _all: { '*': unit } } });
    const { service, saved } = makeService({
      form: baseForm({ items: [gridItem(dear)], allowCashPayment: true }),
    });
    expect(
      await refusalCode(submit(service, { 'q-grid': { 'vert:m': 3 } }, { paymentMethod: 'cash' }))
    ).toBe('AMOUNT_OUT_OF_RANGE');
    expect(saved).toHaveLength(0);
  });
});

describe('FormsService - product grid: each grid has its own "Obligatoire" switch (owner, 2026-11-13)', () => {
  /** A second article: a jacket, two colours x two sizes, 50 EUR flat. */
  const JACKET = hoodie({ mode: 'single', tiers: null, prices: { _all: { '*': 5000 } } });
  const jacketItem = (over: Record<string, unknown> = {}) =>
    gridItem(JACKET, { id: 'q-veste', label: 'Veste', ...over });
  const twoGrids = (over: Record<string, unknown> = {}, jacket: Record<string, unknown> = {}) =>
    baseForm({ items: [gridItem(), jacketItem(jacket)], ...over });
  const submit = (service: FormsService, answers: Record<string, unknown>) =>
    service.submit('f1', { userId: 'u1', answers } as any);

  /** The refusal's whole body, read where a client reads it. */
  async function refusalBody(promise: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof HttpException) return error.getResponse() as Record<string, unknown>;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  it.each([
    ['absent', undefined],
    ['empty', {}],
    ['all zero', { 'vert:m': 0 }],
  ])(
    'one grid ordered, the other %s: accepted, the untouched one stores nothing',
    async (_, other) => {
      const { service, saved } = makeService({ form: twoGrids(), facts: COTISANT });
      const answers: Record<string, unknown> = { 'q-grid': { 'vert:m': 1 } };
      if (other !== undefined) answers['q-veste'] = other;
      await submit(service, answers);
      expect(chargedCents()).toBe(2500);
      expect(saved[0].answers).toEqual({ 'q-grid': { 'vert:m': 1 } });
      expect((saved[0].lines as any[]).map((line) => line.itemId)).toEqual(['q-grid']);
    }
  );

  it('only the SECOND grid ordered: accepted and charged for it alone', async () => {
    const { service, saved } = makeService({ form: twoGrids(), facts: COTISANT });
    await submit(service, { 'q-veste': { 'noir:m': 2 } });
    expect(chargedCents()).toBe(2 * 5000);
    expect(saved[0].answers).toEqual({ 'q-veste': { 'noir:m': 2 } });
  });

  it('every grid optional and empty: accepted with no article - no rule over the whole order', async () => {
    const name = { id: 'q1', label: 'Nom', type: 'short_text', required: true };
    const { service, saved } = makeService({
      form: baseForm({ items: [name, gridItem(), jacketItem()] }),
    });
    await submit(service, { q1: 'Ada', 'q-grid': {}, 'q-veste': { 'vert:m': 0 } });
    expect(saved[0].answers).toEqual({ q1: 'Ada' });
    expect(saved[0].lines).toBeNull();
    expect(saved[0].paymentStatus).toBe('free');
    expect(post).not.toHaveBeenCalled();
  });

  it('every grid optional and empty on a form with a base price: the base price alone is charged', async () => {
    const { service } = makeService({ form: twoGrids({ basePrice: 500 }) });
    await submit(service, {});
    expect(chargedCents()).toBe(500);
  });

  it('a REQUIRED grid left empty is refused on ITS card (FORM_ANSWER_MISSING, its id), before any row', async () => {
    const { service, saved } = makeService({ form: twoGrids({}, { required: true }) });
    for (const jacket of [undefined, {}, { 'vert:m': 0 }]) {
      // An order in ANOTHER grid does not rescue it: the rule is the grid's own.
      const answers: Record<string, unknown> = { 'q-grid': { 'vert:m': 1 } };
      if (jacket !== undefined) answers['q-veste'] = jacket;
      const body = await refusalBody(submit(service, answers));
      expect(body.code).toBe('FORM_ANSWER_MISSING');
      expect(body.itemId).toBe('q-veste');
    }
    expect(saved).toHaveLength(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('a REQUIRED grid holding one unit is answered', async () => {
    const { service, saved } = makeService({ form: twoGrids({}, { required: true }) });
    await submit(service, { 'q-veste': { 'vert:m': 1 } });
    expect(chargedCents()).toBe(5000);
    expect(saved[0].answers).toEqual({ 'q-veste': { 'vert:m': 1 } });
  });

  it('a forged cell in an untouched-looking grid is still refused, coded', async () => {
    const { service } = makeService({ form: twoGrids() });
    expect(
      await refusalCode(submit(service, { 'q-grid': { 'vert:m': 1 }, 'q-veste': { 'noir:xs': 1 } }))
    ).toBe('PRODUCT_GRID_CELL_CLOSED');
  });

  it('a REQUIRED grid hidden by an audience condition is never demanded', async () => {
    const hiddenJacket = jacketItem({ required: true, showIf: { promo: { values: [2020] } } });
    const { service, saved } = makeService({
      form: baseForm({ items: [gridItem(), hiddenJacket] }),
      facts: COTISANT,
    });
    await submit(service, {});
    expect(saved[0].answers).toEqual({});
    expect(saved[0].lines).toBeNull();
  });

  it('a REQUIRED grid hidden by an answer condition is never demanded, and demanded once shown', async () => {
    const wantsJacket = {
      id: 'q-want',
      label: 'Une veste ?',
      type: 'single_choice',
      required: false,
      options: [{ id: 'o-oui', label: 'Oui', priceModifier: 0 }],
    };
    const jacket = jacketItem({
      required: true,
      showIf: { answer: { questionId: 'q-want', optionIds: ['o-oui'] } },
    });
    const a = makeService({ form: baseForm({ items: [wantsJacket, jacket] }) });
    await submit(a.service, {});
    expect(a.saved).toHaveLength(1);
    const b = makeService({ form: baseForm({ items: [wantsJacket, jacket] }) });
    const body = await refusalBody(submit(b.service, { 'q-want': 'o-oui' }));
    expect(body.code).toBe('FORM_ANSWER_MISSING');
    expect(body.itemId).toBe('q-veste');
  });

  it('a guest: a required grid left empty is refused on its card, optional grids may stay empty', async () => {
    const guestSubmit = (service: FormsService, answers: Record<string, unknown>) =>
      service.submit('f1', { answers } as any, 'guest', '198.51.100.7');
    const required = makeService({ form: twoGrids({ isPublic: true }, { required: true }) });
    const body = await refusalBody(guestSubmit(required.service, { 'q-grid': { 'vert:m': 1 } }));
    expect(body.code).toBe('FORM_ANSWER_MISSING');
    expect(body.itemId).toBe('q-veste');
    expect(required.saved).toHaveLength(0);

    const optional = makeService({ form: twoGrids({ isPublic: true }) });
    await guestSubmit(optional.service, { 'q-veste': { 'vert:xs': 1 } });
    expect(chargedCents()).toBe(5000);
    expect(optional.saved[0].userId).toBeNull();
    expect(optional.saved[0].answers).toEqual({ 'q-veste': { 'vert:xs': 1 } });
  });
});

describe('SubmitFormDto - a grid answer through the real ValidationPipe', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const run = (answers: unknown) =>
    pipe.transform({ answers }, { type: 'body', metatype: SubmitFormDto });

  it('accepts an object answer of quantities', async () => {
    const dto = await run({ 'q-grid': { 'vert:m': 2 }, q1: 'Ada' });
    expect(dto.answers['q-grid']).toEqual({ 'vert:m': 2 });
  });

  it('refuses an object nested deeper, or one over the bound', async () => {
    await expect(run({ 'q-grid': { 'vert:m': { deep: 1 } } })).rejects.toThrow(BadRequestException);
    const huge = Object.fromEntries(Array.from({ length: 601 }, (_, i) => [`r${i}:c`, 1]));
    await expect(run({ 'q-grid': huge })).rejects.toThrow(BadRequestException);
  });
});

/**
 * D32 THROUGH `FormsService`: two cursus pay the most favourable price - the WHOLE form priced per
 * cursus (base cell + every grid's lines), the cheapest total charged, and the page handed every
 * cursus's slice to total the same way; a question or a submission open to either cursus is open. Each case failed when
 * only the first cursus was read.
 */
describe('FormsService - two cursus (D32)', () => {
  const submit = (service: FormsService, answers: Record<string, unknown>) =>
    service.submit('f1', { userId: 'u1', answers } as any);

  /** Base: ICM 1000, everyone else 2000. Grid: promo 2026 ("1A") 500 a unit, else 1600. */
  const matrixAndPromoGrid = () =>
    baseForm({
      priceMatrix: {
        dimensions: [
          {
            id: 'form',
            kind: 'formation',
            buckets: [{ id: 'icm', label: 'ICM', values: ['ICM'] }],
          },
        ],
        cells: { icm: 1000, _others: 2000 },
      },
      items: [
        gridItem(
          hoodie({
            mode: 'single',
            tiers: {
              id: 'p',
              kind: 'promo',
              buckets: [{ id: 'p26', label: '1A', values: [2026] }],
            } as any,
            prices: { p26: { '*': 500 }, _others: { '*': 1600 } },
          })
        ),
      ],
    });
  /** ICM 2024 first (cheaper base cell), ISMIN 2026 second (cheaper grid tier). */
  const ICM_THEN_1A = factsOf({
    cursus: [
      { formation: 'ICM', promo: 2024 },
      { formation: 'ISMIN', promo: 2026 },
    ],
  });

  it('charges the cheapest WHOLE total, even when the cheaper base cell carries dearer lines', async () => {
    const { service, saved } = makeService({ form: matrixAndPromoGrid(), facts: ICM_THEN_1A });
    await submit(service, { 'q-grid': { 'vert:m': 2 } });
    // First cursus: 1000 + 2 x 1600 = 4200. Second: 2000 + 2 x 500 = 3000.
    expect(chargedCents()).toBe(3000);
    expect((saved[0].lines as any[])[0]).toEqual(
      expect.objectContaining({ tierId: 'p26', tierLabel: '1A', unitCents: 500 })
    );
  });

  it('the page is handed EVERY cursus slice, and the first alone in the legacy fields', async () => {
    const { service } = makeService({ form: matrixAndPromoGrid(), facts: ICM_THEN_1A });
    const check = await service.hasSubmission('f1', 'u1');
    // One slice per cursus, in cursus order: the page totals each and shows the cheapest.
    expect(check.cursusSlices.map((s) => s.pricing?.baseCents)).toEqual([1000, 2000]);
    expect(check.cursusSlices.map((s) => s.productGridPrices['q-grid'].tierId)).toEqual([
      '_others',
      'p26',
    ]);
    // [LEGACY] a page older than D32 reads the first slice, as it did when there was one cursus.
    expect(check.pricing).toEqual(check.cursusSlices[0].pricing);
    expect(check.productGridPrices).toEqual(check.cursusSlices[0].productGridPrices);
  });

  it('is open while ANY cursus has an available combination', async () => {
    const form = baseForm({
      items: [],
      priceMatrix: {
        dimensions: [
          {
            id: 'form',
            kind: 'formation',
            buckets: [{ id: 'icm', label: 'ICM', values: ['ICM'] }],
          },
        ],
        cells: { icm: null, _others: 1500 },
      },
    });
    const check = await makeService({ form, facts: ICM_THEN_1A }).service.hasSubmission('f1', 'u1');
    expect(check.maySubmit).toBe(true);
    const icmOnly = factsOf({ cursus: [{ formation: 'ICM', promo: 2024 }] });
    const closed = await makeService({ form, facts: icmOnly }).service.hasSubmission('f1', 'u1');
    expect(closed.maySubmit).toBe(false);
  });

  it('a question shown to the second cursus is shown, required and stored; the submission is allowed through it', async () => {
    const form = baseForm({
      basePrice: 500,
      submitCondition: { formation: { values: ['ICM'] } },
      items: [
        gridItem(),
        {
          id: 'q-1a',
          label: 'Parrain',
          type: 'short_text',
          required: true,
          showIf: { formation: { values: ['ICM'] }, promo: { values: [2026] } },
        },
      ],
    });
    const person = factsOf({
      cursus: [
        { formation: 'ISMIN', promo: 2023 },
        { formation: 'ICM', promo: 2026 },
      ],
    });
    const check = await makeService({ form, facts: person }).service.hasSubmission('f1', 'u1');
    expect(check.maySubmit).toBe(true);
    expect(check.hiddenItemIds).toEqual([]);

    expect(await refusalCode(submit(makeService({ form, facts: person }).service, {}))).toBe(
      'FORM_ANSWER_MISSING'
    );
    const { service, saved } = makeService({ form, facts: person });
    await submit(service, { 'q-1a': 'Ada' });
    expect(saved[0].answers).toEqual({ 'q-1a': 'Ada' });
  });

  it('promo and formation are never taken from two cursus', async () => {
    const form = baseForm({
      basePrice: 500,
      submitCondition: { formation: { values: ['ICM'] }, promo: { values: [2026] } },
    });
    const mixed = factsOf({
      cursus: [
        { formation: 'ICM', promo: 2023 },
        { formation: 'ISMIN', promo: 2026 },
      ],
    });
    expect(await refusalCode(submit(makeService({ form, facts: mixed }).service, {}))).toBe(
      'FORM_NOT_OPEN_TO_YOU'
    );
  });
});

describe('FormsService - product grid: shared column sets (owner, 2026-11-21)', () => {
  const SIZES = { id: 'tailles', name: 'Tailles' };
  const sizesGrid = (rowLabel: string, rowId: string, cents: number, withSet = true) => ({
    rows: [{ id: rowId, label: rowLabel }],
    columns: [
      { id: 'xs', label: 'XS' },
      { id: 'm', label: 'M' },
    ],
    ...(withSet ? { columnSet: SIZES } : {}),
    maxPerCell: 3,
    closedCells: [],
    pricing: { mode: 'single', tiers: null, prices: { _all: { '*': cents } } },
  });
  const shop = (withSet = true) => [
    gridItem(sizesGrid('Sweat', 'sweat', 2800, withSet), { id: 'q-sweat', label: 'Sweat' }),
    gridItem(sizesGrid('Tote', 'tote', 1200, withSet), { id: 'q-tote', label: 'Tote' }),
  ];
  const createInput = (items: unknown[]) =>
    ({
      title: 'Merch',
      basePrice: 0,
      currency: 'eur',
      requiresPayment: true,
      allowMultipleSubmissions: true,
      ownerId: 'u-owner',
      associationId: 'a1',
      items,
    }) as any;
  const submit = (service: FormsService, answers: Record<string, unknown>) =>
    service.submit('f1', { userId: 'u1', answers } as any);

  it('stores two grids of one set, each with its own copy of the columns', async () => {
    const { service } = makeService();
    const form: any = await service.create(createInput(shop()));
    for (const item of form.items) {
      expect(item.productGrid.columnSet).toEqual(SIZES);
      expect(item.productGrid.columns).toEqual([
        { id: 'xs', label: 'XS' },
        { id: 'm', label: 'M' },
      ]);
    }
  });

  it('a grid stored without a set is stored without one: no data rewrite', async () => {
    const { service } = makeService();
    const form: any = await service.create(createInput(shop(false)));
    for (const item of form.items) expect(item.productGrid).not.toHaveProperty('columnSet');
  });

  it('refuses a set whose grids drifted, naming the grid that differs', async () => {
    const { service } = makeService();
    const items = shop();
    (items[1].productGrid as any).columns.push({ id: 'l', label: 'L' });
    const err: any = await service.create(createInput(items)).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'PRODUCT_GRID_COLUMN_SET_DIVERGED',
      itemId: 'q-tote',
    });
  });

  it('refuses a malformed set before any comparison', async () => {
    const { service } = makeService();
    const items = shop();
    (items[0].productGrid as any).columnSet = { id: 'tailles', name: '' };
    expect(await refusalCode(service.create(createInput(items)))).toBe(
      'PRODUCT_GRID_COLUMN_SET_INVALID'
    );
  });

  it('charges each grid at its own price, the shared column ids keying each grid alone', async () => {
    const { service, saved } = makeService({ form: baseForm({ items: shop() }) });
    await submit(service, {
      'q-sweat': { 'sweat:xs': 1, 'sweat:m': 2 },
      'q-tote': { 'tote:m': 3 },
    });
    expect(chargedCents()).toBe(3 * 2800 + 3 * 1200);
    expect(saved[0].lines).toEqual([
      expect.objectContaining({ itemId: 'q-sweat', colLabel: 'XS', quantity: 1, lineCents: 2800 }),
      expect.objectContaining({ itemId: 'q-sweat', colLabel: 'M', quantity: 2, lineCents: 5600 }),
      expect.objectContaining({ itemId: 'q-tote', colLabel: 'M', quantity: 3, lineCents: 3600 }),
    ]);
  });

  it('a row of another grid is no cell here, even on a shared column', async () => {
    const { service, saved } = makeService({ form: baseForm({ items: shop() }) });
    expect(await refusalCode(submit(service, { 'q-tote': { 'sweat:m': 1 } }))).toBe(
      'PRODUCT_GRID_UNKNOWN_CELL'
    );
    expect(saved).toHaveLength(0);
  });

  it('an old form without sets prices exactly as before', async () => {
    const { service } = makeService({ form: baseForm({ items: shop(false) }) });
    await submit(service, { 'q-sweat': { 'sweat:m': 1 }, 'q-tote': { 'tote:xs': 2 } });
    expect(chargedCents()).toBe(2800 + 2 * 1200);
  });
});
