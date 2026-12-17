// @vitest-environment happy-dom
/**
 * THE QUEUES ARE VIEWS OF /admin/people (S6, owner decision 2 of 2026-12-06).
 *
 * `?view=` chooses what is drawn, and only that view reads its server data; picking another is a
 * replaced history entry; the two old routes forward to the right view with their query kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}), search: '', admin: true }));
vi.mock('$app/navigation', () => ({ goto: nav.goto }));
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return new URL(`http://localhost/admin/people${nav.search}`);
    },
  },
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => nav.admin,
  getSavedUserId: () => 'me-id',
}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import Page from './+page.svelte';
import ProfileCorrectionsRoute from '../profile-corrections/+page.svelte';
import AlumniDuplicatesRoute from '../alumni-duplicates/+page.svelte';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const urls = () => api.apiFetch.mock.calls.map(([url]) => String(url));
const asked = (fragment: string) => urls().some((u) => u.includes(fragment));

const mounted: (() => void)[] = [];
function render(component: typeof Page = Page) {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(component, { target });
  mounted.push(() => unmount(instance));
  flushSync();
  return target;
}

beforeEach(() => {
  nav.search = '';
  nav.admin = true;
  api.apiFetch.mockImplementation(async (url: string) => {
    if (url.includes('/admin/people-summary')) return json({ total: 0, admins: 0 });
    if (url.includes('/admin/people?')) return json({ rows: [], next: null });
    if (url.includes('/admin/flag-journal')) return json({ rows: [], next: null });
    return json([]);
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('/admin/people views', () => {
  it('draws the directory by default and reads neither queue', async () => {
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-people-directory"]')).toBeTruthy()
    );
    expect(asked('/admin/people?')).toBe(true);
    expect(asked('/admin/profile-corrections')).toBe(false);
    expect(asked('/admin/alumni-duplicates')).toBe(false);
  });

  it('?view=corrections draws the correction queue and does not read the directory', async () => {
    nav.search = '?view=corrections';
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-corrections"]')).toBeTruthy()
    );
    expect(asked('/admin/profile-corrections')).toBe(true);
    expect(asked('/admin/people?')).toBe(false);
  });

  it('?view=duplicates draws the Alumni duplicates and does not read the directory', async () => {
    nav.search = '?view=duplicates';
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-alumni-duplicates"]')).toBeTruthy()
    );
    expect(asked('/admin/alumni-duplicates')).toBe(true);
    expect(asked('/admin/people?')).toBe(false);
  });

  it('picking a view replaces the history entry with its address', async () => {
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-people-directory"]')).toBeTruthy()
    );
    target.querySelector<HTMLElement>('#admin-people-view-tab-corrections')!.click();
    expect(nav.goto).toHaveBeenCalledWith(
      expect.stringMatching(/\/admin\/people\?view=corrections$/),
      expect.objectContaining({ replaceState: true })
    );
  });

  it('a non-admin is sent away and reads nothing', async () => {
    nav.admin = false;
    render();
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalled());
    expect(api.apiFetch).not.toHaveBeenCalled();
  });
});

describe('the old queue routes forward to a view', () => {
  it('/admin/profile-corrections goes to ?view=corrections, query kept, history replaced', async () => {
    nav.search = '?from=push';
    render(ProfileCorrectionsRoute as unknown as typeof Page);
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledOnce());
    expect(nav.goto).toHaveBeenCalledWith(
      expect.stringMatching(/\/admin\/people\?from=push&view=corrections$/),
      { replaceState: true }
    );
  });

  it('/admin/alumni-duplicates goes to ?view=duplicates', async () => {
    render(AlumniDuplicatesRoute as unknown as typeof Page);
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledOnce());
    expect(nav.goto).toHaveBeenCalledWith(
      expect.stringMatching(/\/admin\/people\?view=duplicates$/),
      { replaceState: true }
    );
  });
});
