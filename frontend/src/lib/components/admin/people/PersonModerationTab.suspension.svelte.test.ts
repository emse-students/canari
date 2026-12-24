// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  getSavedUserId: () => 'me-id',
}));
const confirm = vi.hoisted(() => ({ showConfirm: vi.fn() }));
vi.mock('$lib/stores/confirm.svelte', () => confirm);
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);
vi.mock('$lib/utils/apiUrl', () => ({
  coreUrl: () => 'https://core.test',
  socialUrl: () => 'https://social.test',
}));
vi.mock('$lib/moderation/api', () => ({
  listMutedUsers: vi.fn(async () => []),
  muteUser: vi.fn(),
  unmuteUser: vi.fn(),
}));

import Tab from './PersonModerationTab.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];

// happy-dom's `Animation.cancel()` rejects, which the modal's close transition does not expect.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'animate').mockReturnValue({
    cancel: () => {},
    play: () => {},
    pause: () => {},
    finish: () => {},
    effect: null,
    finished: Promise.resolve(),
    onfinish: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Animation);
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function render(state: {
  suspended: boolean;
  suspendedAt: string | null;
  reason: string | null;
}) {
  api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.includes('/suspension') && !init?.method) return json(state);
    return json({ ok: true, ended: 2 });
  });
  const instance = mount(Tab, { target: document.body, props: { userId: 'u-ana', name: 'Ana' } });
  mounted.push(() => unmount(instance));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="admin-person-suspension"]')).not.toBeNull()
  );
}

/** Lets a declined confirmation finish releasing the busy state before the next click. */
async function settle() {
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
}

const callsWith = (method: string) =>
  api.apiFetch.mock.calls.filter(([, init]) => init?.method === method);

describe('the suspension block of the Moderation tab', () => {
  it('offers to suspend a free account, and sends nothing before a reason and a yes', async () => {
    await render({ suspended: false, suspendedAt: null, reason: null });
    document.querySelector<HTMLElement>('[data-testid="suspension-open"]')!.click();
    flushSync();
    const confirmButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="suspension-reason-confirm"]'
    )!;
    expect(confirmButton.disabled).toBe(true);
    expect(callsWith('POST')).toHaveLength(0);

    const area = document.querySelector<HTMLTextAreaElement>('[data-testid="suspension-reason"]')!;
    area.value = 'spam';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    confirm.showConfirm.mockResolvedValue(false);
    confirmButton.click();
    await vi.waitFor(() => expect(confirm.showConfirm).toHaveBeenCalled());
    expect(callsWith('POST')).toHaveLength(0);
    await settle();

    confirm.showConfirm.mockResolvedValue(true);
    confirmButton.click();
    await vi.waitFor(() => expect(callsWith('POST')).toHaveLength(1));
    expect(JSON.parse(callsWith('POST')[0][1].body)).toEqual({ reason: 'spam' });
  });

  it('shows a suspended account with its date and reason, and lifts only after a yes', async () => {
    await render({ suspended: true, suspendedAt: '2026-12-20T10:00:00Z', reason: 'because' });
    const text = document.querySelector('[data-testid="admin-person-suspension"]')!.textContent!;
    expect(text).toContain('because');
    expect(document.querySelector('[data-testid="suspension-open"]')).toBeNull();
    confirm.showConfirm.mockResolvedValue(true);
    document.querySelector<HTMLElement>('[data-testid="suspension-lift"]')!.click();
    await vi.waitFor(() => expect(callsWith('DELETE')).toHaveLength(1));
  });

  it('ends the sessions only after a yes', async () => {
    await render({ suspended: false, suspendedAt: null, reason: null });
    confirm.showConfirm.mockResolvedValueOnce(false);
    document.querySelector<HTMLElement>('[data-testid="sessions-end"]')!.click();
    await vi.waitFor(() => expect(confirm.showConfirm).toHaveBeenCalledTimes(1));
    expect(callsWith('POST')).toHaveLength(0);
    await settle();
    confirm.showConfirm.mockResolvedValueOnce(true);
    document.querySelector<HTMLElement>('[data-testid="sessions-end"]')!.click();
    await vi.waitFor(() => expect(callsWith('POST')).toHaveLength(1));
    expect(callsWith('POST')[0][0]).toBe('https://core.test/api/users/u-ana/sessions/end');
  });

  it('closes the open connections of a suspended account only after a yes, with no other write', async () => {
    await render({ suspended: true, suspendedAt: '2026-12-20T10:00:00Z', reason: 'because' });
    confirm.showConfirm.mockResolvedValueOnce(false);
    document.querySelector<HTMLElement>('[data-testid="suspension-close-sockets"]')!.click();
    await vi.waitFor(() => expect(confirm.showConfirm).toHaveBeenCalledTimes(1));
    expect(callsWith('POST')).toHaveLength(0);
    await settle();

    confirm.showConfirm.mockResolvedValueOnce(true);
    document.querySelector<HTMLElement>('[data-testid="suspension-close-sockets"]')!.click();
    await vi.waitFor(() => expect(callsWith('POST')).toHaveLength(1));
    expect(callsWith('POST')[0][0]).toBe('https://core.test/api/users/u-ana/sockets/close');
    expect(callsWith('DELETE')).toHaveLength(0);
  });

  it('does not offer to close connections on an account that is not suspended', async () => {
    await render({ suspended: false, suspendedAt: null, reason: null });
    expect(document.querySelector('[data-testid="suspension-close-sockets"]')).toBeNull();
  });

  it('says so, and keeps the retry in reach, when the suspension answers socketsClosed false', async () => {
    await render({ suspended: false, suspendedAt: null, reason: null });
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') return json({ ok: true, socketsClosed: false });
      if (url.includes('/suspension')) {
        return json({ suspended: true, suspendedAt: '2026-12-20T10:00:00Z', reason: 'spam' });
      }
      return json({});
    });
    document.querySelector<HTMLElement>('[data-testid="suspension-open"]')!.click();
    flushSync();
    const area = document.querySelector<HTMLTextAreaElement>('[data-testid="suspension-reason"]')!;
    area.value = 'spam';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    confirm.showConfirm.mockResolvedValue(true);
    document.querySelector<HTMLButtonElement>('[data-testid="suspension-reason-confirm"]')!.click();

    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="suspension-close-sockets"]')).not.toBeNull()
    );
    expect(toastStore.current?.type).toBe('error');
    expect(toastStore.current?.message).toBe(m.admin_suspension_done_sockets_open());
  });
});
