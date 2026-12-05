// @vitest-environment happy-dom
/**
 * THE ANSWERS TYPED IN A FORM SURVIVE A FAILED SEND AND A KILL (owner, 2026-11-30, offline rule):
 * the device keeps them, reopening the form puts them back, and the send that lands clears them.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const state = vi.hoisted(() => ({
  form: {} as Record<string, unknown>,
  submit: undefined as undefined | ((payload: Record<string, unknown>) => Promise<unknown>),
}));

vi.mock('$app/state', () => ({
  page: { params: { id: 'f1' }, url: new URL('https://canari.test/forms/f1'), state: {} },
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u1', getSavedUserId: () => 'u1' }));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/userState.svelte')>()),
  currentUserId: () => 'u1',
}));
// The session's key is reactive, as the real one is ($state): the page must retry when it arrives.
const keyState = vi.hoisted(() => ({
  map: undefined as undefined | Map<string, string>,
  get key(): string {
    return this.map?.get('key') ?? '';
  },
  set key(v: string) {
    this.map?.set('key', v);
  },
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => {
  const { SvelteMap } = await import('svelte/reactivity');
  keyState.map = new SvelteMap<string, string>();
  return {
    globalSession: {
      get deviceKeyB64() {
        return keyState.key;
      },
    },
  };
});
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
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getForm: () => Promise.resolve({ ...state.form }),
  checkSubmission: () =>
    Promise.resolve({
      hasSubmitted: false,
      formFull: false,
      pricing: null,
      cursusSlices: [{ pricing: null, productGridPrices: {} }],
      hiddenItemIds: [],
      maySubmit: true,
    }),
  getSubmission: () => Promise.resolve(null),
  getMyEditableAnswers: () => Promise.resolve([]),
  submitForm: (_id: string, payload: Record<string, unknown>) => state.submit!(payload),
}));

import Page from './+page.svelte';

const DRAFT_KEY = ACCOUNT_KEY.sealedLocalDraft('u1', 'form-answers:f1');
const mounted: (() => void)[] = [];

beforeEach(() => {
  keyState.key = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  state.form = {
    id: 'f1',
    title: 'Sondage',
    description: '',
    items: [{ id: 'q1', label: 'q1', required: false, type: 'short_text' }],
    currency: 'eur',
    basePrice: 0,
    allowCashPayment: false,
    isPublic: false,
    anonymous: false,
    respondentFields: [],
    guestFields: null,
  };
});
afterEach(() => {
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

const field = () => document.querySelector<HTMLInputElement>('input[type="text"], textarea')!;
const send = () =>
  [...document.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(m.form_view_submit())
  ) as HTMLElement;

describe('the device copy of a form answer', () => {
  it('a failed send keeps it, a reload restores it, the send that lands clears it', async () => {
    await render();
    field().value = 'my answer';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    // The seal is asynchronous (the cipher): wait for the write rather than for a clock.
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull());

    state.submit = () => Promise.reject(new Error('offline'));
    send().click();
    await settle();
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();

    // The app is killed and reopened: only the device remains.
    mounted.pop()!();
    document.body.innerHTML = '';
    await render();
    await vi.waitFor(async () => {
      await settle();
      expect(field().value).toBe('my answer');
    });

    state.submit = () => Promise.resolve({ id: 's1' });
    send().click();
    await settle();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('a cold start whose device key arrives after the form never overwrites the kept answers', async () => {
    await render();
    field().value = 'kept answer';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull());
    const kept = localStorage.getItem(DRAFT_KEY);
    mounted.pop()!();
    document.body.innerHTML = '';

    // The form loads while the session is still locked: nothing is restored, nothing is saved.
    const key = keyState.key;
    keyState.key = '';
    await render();
    field().value = '';
    await settle();
    expect(localStorage.getItem(DRAFT_KEY)).toBe(kept);
    // The key arrives while the page is open: the restore is retried by the page itself.
    keyState.key = key;
    await vi.waitFor(async () => {
      await settle();
      expect(field().value).toBe('kept answer');
    });
  });
});
