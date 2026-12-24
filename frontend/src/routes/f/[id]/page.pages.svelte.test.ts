// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';

const submitPublicForm = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({ items: [] as unknown[], grid: false }));

vi.mock('$app/state', () => ({
  page: { params: { id: 'f1' }, url: new URL('https://canari.test/f/f1'), state: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => null }));
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getPublicForm: () =>
    Promise.resolve({
      id: 'f1',
      title: 'Inscription',
      description: '',
      currency: 'eur',
      basePrice: 0,
      allowCashPayment: false,
      isPublic: true,
      pricing: null,
      items: fixture.items,
      productGridPrices: {},
      cursusSlices: [{ pricing: null, productGridPrices: {} }],
    }),
  submitPublicForm,
}));

import Page from './+page.svelte';

/** G-SECTIONS on the guest page: three pages, `a` (required), `b` (an e-mail), `c` (required). */
const THREE_PAGES = [
  { id: 'a', label: 'Nom', required: true, type: 'short_text' },
  { id: 's1', type: 'section_block', label: 'Etape 2' },
  { id: 'b', label: 'Mail', required: false, type: 'short_text', format: 'email' },
  { id: 's2', type: 'section_block', label: 'Etape 3' },
  { id: 'c', label: 'Motif', required: true, type: 'short_text' },
  { id: 'ok', type: 'confirmation_block', label: 'Merci', description: 'A tres vite' },
];

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  fixture.items = THREE_PAGES;
});
afterEach(() => {
  submitPublicForm.mockReset();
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
const shownPageKey = () =>
  [...document.querySelectorAll<HTMLElement>('#form-pages > div')]
    .find((el) => !el.hidden)
    ?.id.replace('form-page-', '');
const click = async (testid: string) => {
  document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click();
  await settle();
};
const next = () => click('form-pager-next');
const previous = () => click('form-pager-previous');
const type = async (id: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(`#q-${id} input`)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
const sendButton = () =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.form_view_submit()
  );
const cardAlert = (id: string) =>
  document.getElementById(`q-${id}`)?.querySelector('[role="alert"]');

describe('a guest form cut into pages', () => {
  it('draws every page mounted, one shown, with the progress in a live region', async () => {
    await render();
    expect(progress()).toBe(m.form_view_page_progress({ current: 1, total: 3 }));
    expect(
      document.querySelector('[data-testid="form-pager-progress"]')!.getAttribute('aria-live')
    ).toBe('polite');
    expect(document.querySelector('[data-testid="form-pager"]')!.getAttribute('aria-label')).toBe(
      m.form_view_page_nav()
    );
    // A page not shown is hidden, never unmounted.
    expect(document.getElementById('q-a')).not.toBeNull();
    expect(document.getElementById('q-b')).not.toBeNull();
    expect(document.getElementById('q-c')).not.toBeNull();
    expect(document.querySelectorAll('#form-pages > div[hidden]')).toHaveLength(2);
    expect(shownPageKey()).toBe('first');
  });

  it('shows the send block on the last page only', async () => {
    await render();
    expect(sendButton()).toBeUndefined();
    await type('a', 'Alice');
    await next();
    expect(sendButton()).toBeUndefined();
    await next();
    expect(progress()).toBe(m.form_view_page_progress({ current: 3, total: 3 }));
    expect(sendButton()).toBeDefined();
  });

  it('holds "next" on a required question left empty, said on its card', async () => {
    await render();
    await next();
    expect(progress()).toBe(m.form_view_page_progress({ current: 1, total: 3 }));
    expect(cardAlert('a')).not.toBeNull();
  });

  it('holds "next" on a format fault, and lets it go once corrected', async () => {
    await render();
    await type('a', 'Alice');
    await next();
    await type('b', 'not-an-email');
    await next();
    expect(progress()).toBe(m.form_view_page_progress({ current: 2, total: 3 }));
    expect(cardAlert('b')).not.toBeNull();
    await type('b', 'alice@example.org');
    await next();
    expect(progress()).toBe(m.form_view_page_progress({ current: 3, total: 3 }));
  });

  it('on send, jumps to the page of the first fault', async () => {
    await render();
    await type('a', 'Alice');
    await next();
    await next();
    await type('c', 'Un motif');
    // The first page's answer is emptied behind the reader's back (a condition, a restore).
    await type('a', '');
    sendButton()!.click();
    await settle();
    expect(submitPublicForm).not.toHaveBeenCalled();
    expect(progress()).toBe(m.form_view_page_progress({ current: 1, total: 3 }));
    expect(cardAlert('a')).not.toBeNull();
  });

  it("a server refusal naming a question shows that question's page", async () => {
    submitPublicForm.mockRejectedValue(
      new SocialApiError('bad', 'FORM_ANSWER_FORMAT_INVALID', 400, null, null, 'b')
    );
    await render();
    await type('a', 'Alice');
    await next();
    await type('b', 'alice@example.org');
    await next();
    await type('c', 'Un motif');
    sendButton()!.click();
    await settle();
    expect(submitPublicForm).toHaveBeenCalledTimes(1);
    expect(progress()).toBe(m.form_view_page_progress({ current: 2, total: 3 }));
    expect(shownPageKey()).toBe('s1');
  });

  it('a refusal that names no question leaves the page where it is', async () => {
    submitPublicForm.mockRejectedValue(new SocialApiError('closed', 'FORM_CLOSED', 400));
    await render();
    await type('a', 'Alice');
    await next();
    await next();
    await type('c', 'Un motif');
    sendButton()!.click();
    await settle();
    expect(progress()).toBe(m.form_view_page_progress({ current: 3, total: 3 }));
  });

  it('answering again starts on the FIRST page, not the last with the rest hidden', async () => {
    submitPublicForm.mockResolvedValue({ submissionId: 's1' });
    await render();
    await type('a', 'Alice');
    await next();
    await next();
    await type('c', 'Un motif');
    sendButton()!.click();
    await settle();
    await vi.waitFor(() => expect(submitPublicForm).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[data-testid="form-confirmation"]')).not.toBeNull();
    const again = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.form_guest_answer_again()
    )!;
    again.click();
    await settle();
    expect(progress()).toBe(m.form_view_page_progress({ current: 1, total: 3 }));
    expect(shownPageKey()).toBe('first');
  });

  it('moves focus to the page that came up, so a vanished "next" button never strands it', async () => {
    await render();
    await type('a', 'Alice');
    await next();
    expect(document.activeElement?.id).toBe('form-page-s1');
    await next();
    expect(document.activeElement?.id).toBe('form-page-s2');
    await previous();
    expect(document.activeElement?.id).toBe('form-page-s1');
  });

  it('a section whose items are all hidden by a condition is no page at all', async () => {
    fixture.items = [
      { id: 'a', label: 'Nom', required: false, type: 'short_text' },
      { id: 's1', type: 'section_block', label: 'Vide' },
      { id: 's2', type: 'section_block', label: 'Suite' },
      { id: 'c', label: 'Motif', required: false, type: 'short_text' },
    ];
    await render();
    expect(progress()).toBe(m.form_view_page_progress({ current: 1, total: 2 }));
  });
});
