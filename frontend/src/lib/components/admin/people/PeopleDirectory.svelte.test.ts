// @vitest-environment happy-dom
/**
 * EVERY CONTROL OF THE DIRECTORY THAT CALLS THE SERVER IS BLOCKED BEFORE THE TAP WHILE OFFLINE
 * (docs/wiki/offline.md, decision 12 of 2026-11-30): the per-row edit button reads the profile from
 * the server, so it carries `requiresServer` like the refresh, the search and "show more".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  getSavedUserId: () => 'me-id',
}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import PeopleDirectory from './PeopleDirectory.svelte';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
  vi.clearAllMocks();
});

describe('PeopleDirectory offline', () => {
  it('disables the row edit button, the search and the refresh before the tap', async () => {
    api.apiFetch.mockImplementation(async (url: string) => {
      if (url.includes('/admin/people-summary')) return json({ total: 1, admins: 0 });
      if (url.includes('/admin/people?'))
        return json({
          rows: [{ id: 'u-ana', displayName: 'Ana Dupont', admin: false }],
          next: null,
        });
      return json({ rows: [], next: null });
    });
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(PeopleDirectory, { target });
    mounted.push(() => void unmount(app));
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-user-row"]')).not.toBeNull()
    );
    const edit = () =>
      target.querySelector<HTMLButtonElement>(`button[aria-label="${m.profile_edit_action()}"]`)!;
    const refresh = () =>
      target.querySelector<HTMLButtonElement>(`button[aria-label="${m.moderation_refresh()}"]`)!;
    expect(edit().disabled).toBe(false);

    connectivity.serverReachable = false;
    flushSync();
    expect(edit().disabled).toBe(true);
    expect(refresh().disabled).toBe(true);
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });
});

describe('PeopleDirectory admin switch', () => {
  it('keeps one constant label and carries the flag in the switch state, per row', async () => {
    api.apiFetch.mockImplementation(async (url: string) => {
      if (url.includes('/admin/people-summary')) return json({ total: 2, admins: 1 });
      if (url.includes('/admin/people?'))
        return json({
          rows: [
            { id: 'u-root', displayName: 'Root Admin', admin: true },
            { id: 'u-ana', displayName: 'Ana Dupont', admin: false },
          ],
          next: null,
        });
      return json({ rows: [], next: null });
    });
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(PeopleDirectory, { target });
    mounted.push(() => void unmount(app));
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="admin-user-row"]').length).toBe(2)
    );
    const rows = [...target.querySelectorAll<HTMLElement>('[data-testid="admin-user-row"]')];
    const label = m.admin_users_admin_label();
    for (const row of rows) expect(row.textContent).toContain(label);
    expect(
      rows.map((r) => r.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked)
    ).toEqual([true, false]);
    // The role word never appears as a fixed text of a non-admin row.
    expect(rows[1].textContent).not.toMatch(/Administrateur|Administrator/);
  });
});
