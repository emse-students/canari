/**
 * The suspension client: a reason is required, nothing leaves for one's own account or before a yes
 * (design 2026-12-17).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  getSavedUserId: () => 'me-id',
}));
const confirm = vi.hoisted(() => ({ showConfirm: vi.fn() }));
vi.mock('$lib/stores/confirm.svelte', () => confirm);
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import {
  endAccountSessions,
  fetchSuspension,
  liftSuspension,
  suspendAccount,
} from './accountSuspension';
import { toastStore, dismissToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';

afterEach(() => {
  for (const t of toastStore.toasts) dismissToast(t.id);
  vi.clearAllMocks();
});

describe('suspendAccount', () => {
  it('refuses an empty reason before asking or sending anything', async () => {
    expect(await suspendAccount({ targetId: 'u1', name: 'A', reason: '   ' })).toBe(
      'reason-required'
    );
    expect(confirm.showConfirm).not.toHaveBeenCalled();
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it("refuses the admin's own account before asking or sending anything", async () => {
    expect(await suspendAccount({ targetId: 'me-id', name: 'Me', reason: 'x' })).toBe('self');
    expect(confirm.showConfirm).not.toHaveBeenCalled();
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing when the confirmation is declined', async () => {
    confirm.showConfirm.mockResolvedValue(false);
    expect(await suspendAccount({ targetId: 'u1', name: 'A', reason: 'x' })).toBe('cancelled');
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it('posts the trimmed reason once after a yes', async () => {
    confirm.showConfirm.mockResolvedValue(true);
    api.apiFetch.mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    expect(await suspendAccount({ targetId: 'u 1', name: 'A', reason: ' harassment ' })).toBe(
      'done'
    );
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = api.apiFetch.mock.calls[0];
    expect(url).toBe('https://core.test/api/users/u%201/suspension');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ reason: 'harassment' });
  });

  it('words a typed refusal from its code, never from the server text', async () => {
    confirm.showConfirm.mockResolvedValue(true);
    api.apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ code: 'SUSPENSION_OF_ADMIN', message: 'english' }), {
        status: 403,
      })
    );
    expect(await suspendAccount({ targetId: 'u1', name: 'A', reason: 'x' })).toBe('failed');
    expect(toastStore.toasts.map((t) => t.message)).toContain(m.refusal_suspension_of_admin());
  });
});

describe('liftSuspension and endAccountSessions', () => {
  it('lifts with a DELETE only after a yes', async () => {
    confirm.showConfirm.mockResolvedValueOnce(false);
    expect(await liftSuspension({ targetId: 'u1', name: 'A' })).toBe('cancelled');
    expect(api.apiFetch).not.toHaveBeenCalled();
    confirm.showConfirm.mockResolvedValueOnce(true);
    api.apiFetch.mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    expect(await liftSuspension({ targetId: 'u1', name: 'A' })).toBe('done');
    expect(api.apiFetch.mock.calls[0][1].method).toBe('DELETE');
  });

  it('ends the sessions with a POST only after a yes and reports how many', async () => {
    confirm.showConfirm.mockResolvedValueOnce(false);
    expect(await endAccountSessions({ targetId: 'u1', name: 'A' })).toBe('cancelled');
    expect(api.apiFetch).not.toHaveBeenCalled();
    confirm.showConfirm.mockResolvedValueOnce(true);
    api.apiFetch.mockResolvedValue(new Response('{"ok":true,"ended":3}', { status: 200 }));
    expect(await endAccountSessions({ targetId: 'u1', name: 'A' })).toBe('done');
    expect(api.apiFetch.mock.calls[0][0]).toBe('https://core.test/api/users/u1/sessions/end');
    expect(toastStore.toasts.map((t) => t.message)).toContain(
      m.admin_sessions_end_done({ count: 3 })
    );
  });
});

describe('fetchSuspension', () => {
  it('reads the state of the account and throws on a refusal', async () => {
    api.apiFetch.mockResolvedValueOnce(
      new Response('{"suspended":true,"suspendedAt":"2026-12-20T10:00:00Z","reason":"r"}')
    );
    expect((await fetchSuspension('u1')).suspended).toBe(true);
    api.apiFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    await expect(fetchSuspension('u1')).rejects.toThrow();
  });
});
