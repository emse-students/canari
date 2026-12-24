// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';

const form = vi.hoisted(() => ({ items: [] as unknown[], answered: false }));
const submitForm = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({
  page: { params: { id: 'f1' }, url: new URL('https://canari.test/forms/f1'), state: {} },
}));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'u1',
  getSavedDisplayName: () => 'Camille Martin',
}));
vi.mock('$lib/stores/auth', () => ({ getToken: () => Promise.resolve('token') }));
vi.mock('$lib/associations/activePaymentProvider.svelte', () => ({
  activePaymentProvider: { current: 'lydia' },
  loadActivePaymentProvider: () => Promise.resolve(),
}));
vi.mock('$lib/posts/useFormReminder.svelte', () => ({
  useFormReminder: () => ({ load: () => Promise.resolve(), active: false }),
}));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  getCalendarEventLinkedToForm: () => Promise.resolve({ linkedEvent: null }),
  getAssociation: () => Promise.reject(new Error('unused')),
}));
/** The hoodie costs 28 EUR; a send test makes it free so the send goes straight out (no payer step). */
const PRICES = { hoodie: { tierId: 'cot', tierLabel: 'Cotisant BDE', prices: { '*': 2800 } } };
const free = () => {
  PRICES.hoodie.prices['*'] = 0;
};
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getForm: () =>
    Promise.resolve({
      id: 'f1',
      title: 'Merch BDE',
      description: '',
      items: form.items,
      currency: 'eur',
      basePrice: 0,
      allowCashPayment: false,
      isPublic: false,
      allowAnswerEdit: true,
    }),
  getMyEditableAnswers: () =>
    Promise.resolve(
      form.answered
        ? [
            {
              id: 's1',
              formId: 'f1',
              answers: {},
              totalPaid: 0,
              paymentStatus: 'none',
              createdAt: '2026-11-01T10:00:00Z',
              lockedItemIds: [],
            },
          ]
        : []
    ),
  checkSubmission: () =>
    Promise.resolve({
      hasSubmitted: form.answered,
      formFull: false,
      pricing: null,
      productGridPrices: PRICES,
      cursusSlices: [{ pricing: null, productGridPrices: PRICES }],
      hiddenItemIds: [],
      maySubmit: true,
    }),
  submitForm,
}));

import Page from './+page.svelte';

/**
 * G-SECTIONS on the member page: a priced grid on page one, an e-mail on page two, a required text on
 * page three. The order bar must total the order on EVERY page, the send only on the last.
 */
const hoodie = {
  id: 'hoodie',
  label: 'Sweat',
  required: true,
  type: 'product_grid',
  productGrid: {
    rows: [
      { id: 'Noir', label: 'Noir' },
      { id: 'Vert', label: 'Vert' },
    ],
    columns: [{ id: 'M', label: 'M' }],
    maxPerCell: 5,
    closedCells: [],
    pricing: { mode: 'single' },
  },
};
const ITEMS = [
  hoodie,
  { id: 's1', type: 'section_block', label: 'Etape 2' },
  { id: 'b', label: 'Mail', required: false, type: 'short_text', format: 'email' },
  { id: 's2', type: 'section_block', label: 'Etape 3' },
  { id: 'c', label: 'Motif', required: true, type: 'short_text' },
];

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  form.items = ITEMS;
  form.answered = false;
});
afterEach(() => {
  submitForm.mockReset();
  PRICES.hoodie.prices['*'] = 2800;
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}
async function render() {
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  await settle();
}
const progress = () =>
  document.querySelector('[data-testid="form-pager-progress"]')?.textContent?.trim();
const at = (n: number) => m.form_view_page_progress({ current: n, total: 3 });
const bar = () => document.querySelector<HTMLElement>('[data-order-bar]');
const sendButton = () =>
  bar()?.querySelector<HTMLButtonElement>('button:not([data-order-toggle])') ?? null;
const click = async (testid: string) => {
  document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click();
  await settle();
};
const type = async (id: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(`#q-${id} input`)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
async function addHoodie() {
  document
    .querySelector<HTMLButtonElement>(
      `[data-grid-desktop] button[aria-label="${m.form_grid_add_cell({ name: 'Sweat Noir M' })}"]`
    )!
    .click();
  await settle();
}

describe('a priced shop form cut into pages (member page)', () => {
  it('keeps the running total and order bar on every page, the send on the last only', async () => {
    await render();
    expect(progress()).toBe(at(1));
    expect(bar()).not.toBeNull();
    expect(sendButton()).toBeNull();
    await addHoodie();
    expect(bar()!.textContent).toContain('28,00');
    await click('form-pager-next');
    expect(progress()).toBe(at(2));
    expect(bar()!.textContent).toContain('28,00');
    expect(sendButton()).toBeNull();
    await click('form-pager-next');
    expect(progress()).toBe(at(3));
    expect(sendButton()).not.toBeNull();
  });

  it('holds "next" on the required grid left empty, then lets it go', async () => {
    await render();
    await click('form-pager-next');
    expect(progress()).toBe(at(1));
    expect(document.getElementById('q-hoodie')!.querySelector('[role="alert"]')).not.toBeNull();
    await addHoodie();
    await click('form-pager-next');
    expect(progress()).toBe(at(2));
  });

  it('holds "next" on a format fault of the page', async () => {
    await render();
    await addHoodie();
    await click('form-pager-next');
    await type('b', 'nope');
    await click('form-pager-next');
    expect(progress()).toBe(at(2));
    expect(document.getElementById('q-b')!.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('jumps to the page of the first fault on send', async () => {
    await render();
    await addHoodie();
    await click('form-pager-next');
    await click('form-pager-next');
    await type('c', 'Un motif');
    // The e-mail of page two goes bad behind the reader's back.
    await type('b', 'nope');
    sendButton()!.click();
    await settle();
    expect(submitForm).not.toHaveBeenCalled();
    expect(progress()).toBe(at(2));
  });

  it("a server refusal naming a question shows that question's page", async () => {
    free();
    submitForm.mockRejectedValue(
      new SocialApiError('bad', 'FORM_ANSWER_FORMAT_INVALID', 400, null, null, 'b')
    );
    await render();
    await addHoodie();
    await click('form-pager-next');
    await click('form-pager-next');
    await type('c', 'Un motif');
    sendButton()!.click();
    await settle();
    await vi.waitFor(() => expect(submitForm).toHaveBeenCalledTimes(1));
    await settle();
    expect(progress()).toBe(at(2));
  });

  it('after a send the next answer starts on the FIRST page', async () => {
    free();
    submitForm.mockResolvedValue({ submissionId: 's1' });
    await render();
    await addHoodie();
    await click('form-pager-next');
    await click('form-pager-next');
    await type('c', 'Un motif');
    sendButton()!.click();
    await settle();
    await vi.waitFor(() => expect(submitForm).toHaveBeenCalledTimes(1));
    await settle();
    expect(progress()).toBe(at(1));
  });
});

describe('leaving an edit - the next view opens on the first page', () => {
  it('cancelling a change made from the last page shows the first page again', async () => {
    form.answered = true;
    form.items = [
      { id: 'a', label: 'Nom', required: false, type: 'short_text' },
      { id: 's1', type: 'section_block', label: 'Etape 2' },
      { id: 'b', label: 'Mail', required: false, type: 'short_text' },
      { id: 's2', type: 'section_block', label: 'Etape 3' },
      { id: 'c', label: 'Motif', required: false, type: 'short_text' },
    ];
    await render();
    document.querySelector<HTMLElement>('[data-testid="form-edit-open"]')!.click();
    await settle();
    expect(progress()).toBe(at(1));
    await click('form-pager-next');
    await click('form-pager-next');
    expect(progress()).toBe(at(3));
    document.querySelector<HTMLButtonElement>('[data-testid="form-edit-banner"] button')!.click();
    await settle();
    expect(progress()).toBe(at(1));
  });
});
