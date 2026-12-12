// @vitest-environment happy-dom
/**
 * THE ADMIN PERSON PAGE (S4): reads the profile and the admin flag, never draws what is sealed, and
 * writes the flag only through the confirmed path. A non-admin reader is sent away and nothing is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../../../test/flush';

const state = vi.hoisted(() => ({ admin: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/state', () => ({
  page: { params: { id: 'u-ana' }, url: new URL('https://canari.test/admin/people/u-ana') },
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => state.admin,
  getSavedUserId: () => 'me-id',
}));
const confirm = vi.hoisted(() => ({ showConfirm: vi.fn() }));
vi.mock('$lib/stores/confirm.svelte', () => confirm);
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);
vi.mock(
  '$lib/components/profile/ProfileHeader.svelte',
  async () => import('../../../../test/stubs/ProfileHeaderStub.svelte')
);
vi.mock(
  '$lib/components/profile/ProfileSummaryLine.svelte',
  async () => import('../../../../test/stubs/MountCounter.svelte')
);

import Page from './+page.svelte';
import { goto } from '$app/navigation';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const patches = () => api.apiFetch.mock.calls.filter(([, init]) => init?.method === 'PATCH');

const mounted: (() => void)[] = [];
async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  flushSync();
  await flushMacrotask();
  await flushMacrotask();
  flushSync();
  return target;
}

beforeEach(() => {
  state.admin = true;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  confirm.showConfirm.mockReset();
  api.apiFetch.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'PATCH') return json({ ok: true });
    if (url.includes('/api/users/admin/people?')) {
      return json({
        rows: [{ id: 'u-ana', displayName: 'Ana Dupont', admin: false }],
        next: null,
      });
    }
    if (url.includes('/profile-changes')) {
      return json({
        rows: [
          {
            id: 'c1',
            actorId: 'me-id',
            requestId: null,
            fields: ['campus', 'posts'],
            at: '2026-12-03T10:00:00Z',
          },
        ],
        next: null,
      });
    }
    if (url.endsWith('/admin/people/names')) return json([{ id: 'me-id', displayName: 'Moi' }]);
    if (url.endsWith('/api/users/u-ana')) return json({ id: 'u-ana', displayName: 'Ana Dupont' });
    return json({}, 404);
  });
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('the admin person page', () => {
  it('draws the name and the admin switch, and reads no message, session or sign-in endpoint', async () => {
    const target = await render();
    expect(target.textContent).toContain('Ana Dupont');
    const sw = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(sw.checked).toBe(false);
    const urls = api.apiFetch.mock.calls.map(([u]) => String(u));
    // Profile, this one id from the server-searched list, and the profile history with its names:
    // never a message, a session, a sign-in or the whole list.
    const allowed = [
      /\/api\/users\/u-ana$/,
      /\/api\/users\/admin\/people\?.*q=u-ana/,
      /\/api\/users\/admin\/people\/u-ana\/profile-changes$/,
      /\/api\/users\/admin\/people\/names$/,
    ];
    expect(urls.every((u) => allowed.some((re) => re.test(u)))).toBe(true);
  });

  it('has ONE h1 (the name) and no profile heading: the layout breadcrumb is the only bar', async () => {
    const target = await render();
    expect([...target.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Ana Dupont']);
    expect([...target.querySelectorAll('h2')].map((h) => h.textContent?.trim())).toEqual([
      m.admin_person_rights_title(),
      m.admin_person_changes_title(),
    ]);
    expect(target.querySelector('[data-back-link]')).toBeNull();
  });

  it('sends a non-admin away and reads nothing', async () => {
    state.admin = false;
    await render();
    expect(goto).toHaveBeenCalled();
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it('writes nothing when the confirmation is declined, one PATCH when it is accepted', async () => {
    const target = await render();
    const sw = () => target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    confirm.showConfirm.mockResolvedValueOnce(false);
    sw().click();
    await flushMacrotask();
    flushSync();
    expect(patches()).toHaveLength(0);
    expect(sw().checked).toBe(false);

    confirm.showConfirm.mockResolvedValueOnce(true);
    sw().click();
    await flushMacrotask();
    flushSync();
    expect(patches()).toHaveLength(1);
    expect(String(patches()[0][0])).toContain('/api/users/u-ana/admin');
    expect(sw().checked).toBe(true);
  });

  it('shows who changed which fields of the profile, never the values', async () => {
    const target = await render();
    const section = () => target.querySelector('[data-testid="admin-person-changes"]')!;
    await vi.waitFor(() =>
      expect(section().querySelectorAll('[data-testid="admin-person-change-row"]')).toHaveLength(1)
    );
    expect(section().textContent).toContain(
      m.admin_person_changes_line({
        actor: 'Moi',
        fields: `${m.admin_person_field_campus()}, ${m.admin_person_field_posts()}`,
      })
    );
  });

  it('says so when the person does not exist', async () => {
    api.apiFetch
      .mockReset()
      .mockImplementation(async (url: string) =>
        url.includes('/admin/people?') ? json({ rows: [], next: null }) : json({}, 404)
      );
    const target = await render();
    expect(target.querySelector('[data-testid="admin-person-error"]')!.textContent).toContain(
      m.admin_person_not_found()
    );
  });
});
