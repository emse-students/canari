// @vitest-environment happy-dom
/**
 * A GUEST'S FILE ON A PUBLIC FORM (owner, 2026-12-17): the file goes up the moment it is picked, by
 * the guest route, and the answer quotes the claim the upload answered - without it the server
 * attaches nothing. The page holds the send while a file is still travelling.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { PublicForm } from '$lib/forms/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const api = vi.hoisted(() => ({ get: vi.fn(), submit: vi.fn(), upload: vi.fn() }));

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/f/f1'), params: { id: 'f1' }, state: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  currentUserId: () => null,
}));
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getPublicForm: api.get,
  submitPublicForm: api.submit,
  uploadPublicFormFile: api.upload,
}));

import Page from './+page.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  api.get.mockReset();
  api.submit.mockReset();
  api.upload.mockReset();
});

const FORM = {
  id: 'f1',
  title: 'Candidature',
  description: '',
  imageUrl: null,
  items: [{ id: 'q1', type: 'file', label: 'CV', required: false }],
  opensAt: undefined,
  closedAt: null,
  anonymous: false,
  basePrice: 0,
  currency: 'eur',
  allowCashPayment: false,
  paymentsPaused: false,
  formFull: false,
  pricing: null,
  cursusSlices: [{ pricing: null, productGridPrices: {} }],
  guestFields: [],
  fileRetentionDays: 7,
} as unknown as PublicForm;

async function settle() {
  for (let i = 0; i < 6; i++) await tick();
  flushSync();
}

async function render() {
  api.get.mockResolvedValue(FORM);
  api.submit.mockResolvedValue({ ok: true });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  await settle();
}

async function pick(file: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  // Bubbling: Svelte delegates `change` to the root, as a browser's own event would.
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

async function send() {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes(m.form_view_submit())
  )!;
  button.click();
  await settle();
}

const pdf = (size = 1000) =>
  new File([new Uint8Array(size)], 'cv.pdf', { type: 'application/pdf' });

describe('a guest file question', () => {
  it('uploads through the guest route, and quotes the claim at the send', async () => {
    api.upload.mockResolvedValue({
      fileId: 'file-1',
      claim: 'c'.repeat(32),
      fileName: 'cv.pdf',
      sizeBytes: 1000,
      contentType: 'application/pdf',
    });
    await render();
    expect(document.body.textContent).toContain(m.form_file_hint_guest({ days: 7 }));
    await pick(pdf());
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(api.upload.mock.calls[0].slice(0, 2)).toEqual(['f1', 'q1']);
    await send();
    expect(api.submit).toHaveBeenCalledTimes(1);
    expect(api.submit.mock.calls[0][1]).toMatchObject({
      answers: { q1: 'file-1' },
      fileClaims: [{ fileId: 'file-1', claim: 'c'.repeat(32) }],
    });
  });

  it('says 5 MB, not 8, and uploads nothing over it', async () => {
    await render();
    await pick(pdf(5 * 1024 * 1024 + 1));
    expect(api.upload).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(m.form_file_error_size_guest());
  });

  it('holds the send while the file is still travelling, and sends no claim for no file', async () => {
    let finish!: (v: unknown) => void;
    api.upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await render();
    await pick(pdf());
    await send();
    expect(api.submit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(m.form_guest_file_wait_upload());
    finish({ fileId: 'file-2', claim: 'd'.repeat(32), fileName: 'cv.pdf', sizeBytes: 1 });
    await settle();
    // Derived from the live upload set: once nothing is in flight the sentence is gone, no resend needed.
    expect(document.body.textContent).not.toContain(m.form_guest_file_wait_upload());
  });

  it('words a form quota refusal in the guest language, not as a generic failure', async () => {
    api.upload.mockRejectedValue(new ApiRefusalError(429, 'GUEST_FILE_FORM_QUOTA', 'refused'));
    await render();
    await pick(pdf());
    expect(api.upload).toHaveBeenCalled();
    expect(document.body.textContent).toContain(m.form_file_error_guest_form_quota());
  });

  it('words the per-address limit as its own sentence', async () => {
    api.upload.mockRejectedValue(new ApiRefusalError(429, 'GUEST_FILE_LIMIT', 'refused'));
    await render();
    await pick(pdf());
    expect(document.body.textContent).toContain(m.form_file_error_guest_limit());
  });
});
