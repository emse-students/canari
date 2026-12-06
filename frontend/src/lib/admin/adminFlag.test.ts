/**
 * The admin-flag client: nothing leaves for the admin's own row or before a yes (owner decision 3,
 * 2026-12-06).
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

import { changeAdminFlag } from './adminFlag';
import { toastStore, dismissToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';

afterEach(() => {
  for (const t of toastStore.toasts) dismissToast(t.id);
  vi.clearAllMocks();
});

describe('changeAdminFlag', () => {
  it("refuses the admin's own row before asking or sending anything", async () => {
    const outcome = await changeAdminFlag({ targetId: 'me-id', name: 'Me', grant: false });
    expect(outcome).toBe('self');
    expect(confirm.showConfirm).not.toHaveBeenCalled();
    expect(api.apiFetch).not.toHaveBeenCalled();
    expect(toastStore.toasts.map((t) => t.message)).toContain(m.admin_flag_self_refused());
  });

  it('sends nothing when the confirmation is declined', async () => {
    confirm.showConfirm.mockResolvedValue(false);
    expect(await changeAdminFlag({ targetId: 'u1', name: 'A', grant: true })).toBe('cancelled');
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it('writes once after a yes', async () => {
    confirm.showConfirm.mockResolvedValue(true);
    api.apiFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await changeAdminFlag({ targetId: 'u1', name: 'A', grant: false })).toBe('done');
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
  });
});
