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

import {
  changeAdminFlag,
  fetchAdminPeople,
  fetchPersonNames,
  journalPersonName,
} from './adminFlag';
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

describe('journalPersonName', () => {
  const users = [
    { id: 'u1', displayName: 'Ana Dupont' },
    { id: 'u2', displayName: null },
  ];
  it('names a listed person', () => {
    expect(journalPersonName('u1', users)).toBe('Ana Dupont');
  });
  it('never shows an id: erased, unlisted and unnamed accounts read as words', () => {
    expect(journalPersonName('[deleted]', users)).toBe(m.admin_users_journal_erased_person());
    expect(journalPersonName('gone-uuid', users)).toBe(m.admin_users_journal_erased_person());
    expect(journalPersonName('u2', users)).toBe(m.admin_users_journal_unnamed_person());
  });
});

describe('fetchAdminPeople', () => {
  it('keys the request by source and sends the search, the filter and the cursor as parameters', async () => {
    api.apiFetch.mockResolvedValue(new Response('{"rows":[],"next":null}', { status: 200 }));
    await fetchAdminPeople({ q: ' ana ', adminsOnly: true, cursor: 'C&1' });
    const url = new URL(api.apiFetch.mock.calls[0][0]);
    expect(url.pathname).toBe('/api/users/admin/people');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source: 'members',
      q: 'ana',
      admins: 'true',
      cursor: 'C&1',
    });
  });

  it('omits an empty search and the unset filter, and throws on a status failure', async () => {
    api.apiFetch.mockResolvedValue(new Response('{"rows":[],"next":null}', { status: 200 }));
    await fetchAdminPeople({ q: '  ' });
    const url = new URL(api.apiFetch.mock.calls[0][0]);
    expect([...url.searchParams.keys()]).toEqual(['source']);
    api.apiFetch.mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(fetchAdminPeople({})).rejects.toThrow('HTTP 500');
  });
});

describe('fetchPersonNames', () => {
  it('asks once for the distinct ids, leaves the erased marker out, and sends nothing when none is left', async () => {
    expect(await fetchPersonNames(['[deleted]'])).toEqual({ names: [], failed: false });
    expect(api.apiFetch).not.toHaveBeenCalled();
    api.apiFetch.mockResolvedValue(new Response('[{"id":"a","displayName":"A"}]', { status: 200 }));
    expect(await fetchPersonNames(['a', 'a', '[deleted]'])).toEqual({
      names: [{ id: 'a', displayName: 'A' }],
      failed: false,
    });
    expect(JSON.parse(api.apiFetch.mock.calls[0][1].body)).toEqual({ ids: ['a'] });
  });

  it('reports failed, not an error, when the names cannot be read, and the label says so', async () => {
    api.apiFetch.mockRejectedValue(new Error('offline'));
    expect(await fetchPersonNames(['a'])).toEqual({ names: [], failed: true });
    expect(journalPersonName('a', [], true)).toBe(m.admin_people_names_unavailable());
    expect(journalPersonName('a', [], false)).toBe(m.admin_users_journal_erased_person());
  });
});
