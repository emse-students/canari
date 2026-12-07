// @vitest-environment happy-dom
/**
 * THE SEAT HOLD IS TAKEN BY THE PERSON'S FIRST ANSWER INPUT (owner, 2026-12-07; the "Reserver ma
 * place" button is gone): never at page open, never by a restored draft, once per hold, again after
 * a lapse, never after the person gave it back, and a refusal for a full form shows it full.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const state = vi.hoisted(() => ({
  hold: null as unknown as () => Promise<{ secondsLeft: number }>,
  release: null as unknown as () => Promise<void>,
  check: null as unknown as () => Record<string, unknown>,
}));
const keyState = vi.hoisted(() => ({ key: '' }));

vi.mock('$app/state', () => ({
  page: { params: { id: 'f1' }, url: new URL('https://canari.test/forms/f1'), state: {} },
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u1', getSavedUserId: () => 'u1' }));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/userState.svelte')>()),
  currentUserId: () => 'u1',
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {
    get deviceKeyB64() {
      return keyState.key;
    },
  },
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
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getForm: () =>
    Promise.resolve({
      id: 'f1',
      title: 'Soiree',
      description: '',
      items: [{ id: 'q1', label: 'q1', required: false, type: 'short_text' }],
      currency: 'eur',
      basePrice: 0,
      allowCashPayment: false,
      isPublic: false,
      anonymous: false,
      maxSubmissions: 20,
      respondentFields: [],
      guestFields: null,
    }),
  checkSubmission: () => Promise.resolve(state.check()),
  getSubmission: () => Promise.resolve(null),
  getMyEditableAnswers: () => Promise.resolve([]),
  holdSeat: () => state.hold(),
  releaseSeatHold: () => state.release(),
}));

import Page from './+page.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';

const DRAFT_KEY = ACCOUNT_KEY.sealedLocalDraft('u1', 'form-answers:f1');
const mounted: (() => void)[] = [];
const free = () => ({
  hasSubmitted: false,
  formFull: false,
  pricing: null,
  cursusSlices: [{ pricing: null, productGridPrices: {} }],
  hiddenItemIds: [],
  maySubmit: true,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  keyState.key = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  state.check = free;
  state.hold = vi.fn(() => Promise.resolve({ secondsLeft: 600 }));
  state.release = vi.fn(() => Promise.resolve());
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.useRealTimers();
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
async function type(value: string) {
  field().value = value;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}
const status = () => document.querySelector('[data-testid="form-seat-hold"]');

describe('the seat hold taken at the first answer input', () => {
  it('is not taken when the page opens, and no button offers it', async () => {
    await render();
    expect(state.hold).not.toHaveBeenCalled();
    expect(status()).toBeNull();
    expect(document.body.textContent).not.toContain('Réserver ma place');
  });

  it('is taken at the first input, once, and draws the countdown', async () => {
    await render();
    await type('a');
    await type('ab');
    expect(state.hold).toHaveBeenCalledTimes(1);
    expect(status()?.textContent).toContain('10:00');
  });

  it('is not taken by an answer restored from the device, only by the next own edit', async () => {
    await render();
    await type('kept');
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull());
    const first = state.hold as ReturnType<typeof vi.fn>;
    mounted.pop()!();
    document.body.innerHTML = '';
    first.mockClear();
    // Reopened: the page releases nothing, and only the draft comes back.
    state.check = free;
    await render();
    await vi.waitFor(async () => {
      await settle();
      expect(field().value).toBe('kept');
    });
    expect(first).not.toHaveBeenCalled();
    await type('kept more');
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('is not taken again after the person gave it back', async () => {
    await render();
    await type('a');
    const release = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes(m.form_seat_hold_release_button())
    )!;
    release.click();
    await settle();
    expect(status()).toBeNull();
    await type('ab');
    expect(state.hold).toHaveBeenCalledTimes(1);
  });

  it('is taken again at the next input once it lapsed, and says it expired meanwhile', async () => {
    await render();
    await type('a');
    await vi.advanceTimersByTimeAsync(0);
    // The countdown runs on the monotonic clock: advance it past the ten minutes.
    const now = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(now + 601_000);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(document.querySelector('[data-testid="form-seat-hold-expired"]')).not.toBeNull();
    await type('ab');
    expect(state.hold).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-testid="form-seat-hold-expired"]')).toBeNull();
  });

  it('shows the form as full when the hold is refused FORM_FULL, with no retry loop', async () => {
    state.hold = vi.fn(() => Promise.reject(Object.assign(new Error('full'), { status: 400 })));
    await render();
    state.check = () => ({ ...free(), formFull: true });
    await type('a');
    expect(state.hold).toHaveBeenCalledTimes(1);
    expect(status()).toBeNull();
    expect(document.body.textContent).toContain(m.form_view_full());
  });

  it('asks once after a refusal other than FORM_FULL, and again at the next input after a reconnect', async () => {
    state.hold = vi.fn(() => Promise.reject(Object.assign(new Error('boom'), { status: 500 })));
    await render();
    await type('h');
    await type('he');
    await type('hel');
    expect(state.hold).toHaveBeenCalledTimes(1);
    // A proven reconnect (an answered request after an unreachable spell) re-arms it.
    connectivity.notifyServerUnreachable('test: no answer');
    connectivity.notifyServerReachable();
    await type('hell');
    await type('hello');
    expect(state.hold).toHaveBeenCalledTimes(2);
  });
});
