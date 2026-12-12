// @vitest-environment happy-dom
/**
 * A FORM'S SEND NEEDS THE SERVER (docs/wiki/offline.md, decision 12 of 2026-11-30): offline the
 * send is disabled BEFORE the tap and the note says why; a handler still reached in the instant
 * between the verdict and the repaint (a keyboard submit, the payer-email prompt) is refused by
 * `mayRunServerAction` instead of firing a request that cannot be answered.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';

const state = vi.hoisted(() => ({
  closedAt: null as string | null,
  windowState: undefined as string | undefined,
  hasSubmitted: false,
  submit: undefined as undefined | (() => Promise<unknown>),
  edit: undefined as undefined | (() => Promise<unknown>),
}));

vi.mock('$app/state', () => ({
  page: { params: { id: 'f1' }, url: new URL('https://canari.test/forms/f1'), state: {} },
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u1' }));
vi.mock('$lib/stores/auth', () => ({ getToken: () => Promise.resolve('token') }));
vi.mock('$lib/stores/appVersionCheck.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/appVersionCheck.svelte')>()),
  serverFormAnswerEdit: () => true,
}));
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
      title: 'Sondage',
      description: '',
      items: [{ id: 'q1', label: 'q1', required: false, type: 'text' }],
      currency: 'eur',
      basePrice: 0,
      allowCashPayment: false,
      isPublic: false,
      closedAt: state.closedAt,
      windowState: state.windowState,
      allowAnswerEdit: true,
    }),
  checkSubmission: () =>
    Promise.resolve({
      hasSubmitted: state.hasSubmitted,
      formFull: false,
      pricing: null,
      cursusSlices: [{ pricing: null, productGridPrices: {} }],
      hiddenItemIds: [],
      maySubmit: true,
    }),
  getSubmission: () => Promise.resolve(null),
  getMyEditableAnswers: () =>
    Promise.resolve(
      state.hasSubmitted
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
  submitForm: () => state.submit!(),
  editFormAnswer: () => state.edit!(),
}));

import Page from './+page.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';

const mounted: (() => void)[] = [];

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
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

const sendButton = () =>
  [...document.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(m.form_view_submit())
  ) as HTMLButtonElement | undefined;

beforeEach(() => {
  state.closedAt = null;
  state.windowState = 'open';
  state.hasSubmitted = false;
  state.submit = vi.fn(() => Promise.resolve({ id: 's1' }));
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
});
afterEach(() => {
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
});

describe('the member form page needs a connection to send', () => {
  it('disables the send and shows the note when the server is unreachable', async () => {
    connectivity.serverReachable = false;
    await render();
    expect(sendButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="needs-connection-note"]')).not.toBeNull();
    expect(sendButton()?.getAttribute('aria-describedby')).toBe('form-needs-connection');
  });

  it('refuses a send reached before the repaint, and sends once online', async () => {
    await render();
    const send = sendButton()!;
    expect(send.disabled).toBe(false);
    // The verdict flips; the DOM still shows the enabled button until Svelte repaints.
    connectivity.serverReachable = false;
    send.click();
    await settle();
    expect(state.submit).not.toHaveBeenCalled();
    connectivity.serverReachable = true;
    await settle();
    sendButton()!.click();
    await settle();
    expect(state.submit).toHaveBeenCalledOnce();
  });
});
