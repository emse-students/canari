// @vitest-environment happy-dom
/**
 * THE ADMIN PERSON PAGE (S4): reads the profile and the admin flag, never draws what is sealed, and
 * writes the flag only through the confirmed path. A non-admin reader is sent away and nothing is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../../../test/flush';

const state = vi.hoisted(() => ({ admin: true, tab: '' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/state', async () => {
  // A reactive URL: the id is read from its path, so moving the path is the router moving persons.
  const { SvelteURL } = await import('svelte/reactivity');
  const url = new SvelteURL('https://canari.test/admin/people/u-ana');
  return {
    page: {
      url,
      get params() {
        return { id: url.pathname.split('/')[3] };
      },
    },
  };
});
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
  const { page } = await import('$app/state');
  (page.url as { href: string }).href = `https://canari.test/admin/people/u-ana${state.tab}`;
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
  state.tab = '';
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
    if (url.endsWith('/api/users/u-bob')) return json({ id: 'u-bob', displayName: 'Bob Martin' });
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
    state.tab = '?tab=rights';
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
    state.tab = '?tab=rights';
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

  it('draws the five tabs, and picking one replaces the history entry with its address', async () => {
    const target = await render();
    const tabs = [...target.querySelectorAll('[role="tab"]')].map((t) => t.id);
    expect(tabs).toEqual([
      'admin-person-tab-profile',
      'admin-person-tab-rights',
      'admin-person-tab-corrections',
      'admin-person-tab-alumni',
      'admin-person-tab-moderation',
    ]);
    target.querySelector<HTMLElement>('#admin-person-tab-alumni')!.click();
    expect(goto).toHaveBeenCalledWith(
      expect.stringMatching(/\/admin\/people\/u-ana\?tab=alumni$/),
      expect.objectContaining({ replace: true })
    );
  });

  it('the Corrections tab lists only this person requests', async () => {
    state.tab = '?tab=corrections';
    const base = api.apiFetch.getMockImplementation()!;
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.endsWith('/admin/profile-corrections')) {
        const row = (id: string, userId: string, message: string) => ({
          id,
          userId,
          displayName: userId,
          message,
          status: 'pending',
          createdAt: '2026-12-01T10:00:00Z',
          resolvedAt: null,
          resolutionNote: null,
        });
        return json([row('r1', 'u-ana', 'mine'), row('r2', 'u-bob', 'theirs')]);
      }
      return base(url, init);
    });
    const target = await render();
    await vi.waitFor(() => expect(target.textContent).toContain('mine'));
    expect(target.textContent).not.toContain('theirs');
  });

  it('the Moderation tab shows a restricted account and lifts the restriction with one POST', async () => {
    state.tab = '?tab=moderation';
    const base = api.apiFetch.getMockImplementation()!;
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.endsWith('/api/moderation/muted')) {
        return json([
          {
            id: 'm1',
            userId: 'u-ana',
            isMuted: true,
            mutedBy: 'x',
            mutedAt: '2026-12-01T10:00:00Z',
            mutedReason: 'r',
          },
        ]);
      }
      if (url.endsWith('/api/moderation/u-ana/unmute'))
        return json({ id: 'm1', userId: 'u-ana', isMuted: false });
      return base(url, init);
    });
    const target = await render();
    await vi.waitFor(() => expect(target.textContent).toContain(m.admin_person_moderation_muted()));
    const lift = [...target.querySelectorAll('button')].find((b) =>
      b.textContent!.includes(m.moderation_demuter())
    )!;
    lift.click();
    await vi.waitFor(() =>
      expect(
        api.apiFetch.mock.calls.filter(([u]) => String(u).endsWith('/u-ana/unmute'))
      ).toHaveLength(1)
    );
  });

  it('going from one person to another never shows the first one under the second', async () => {
    const target = await render();
    expect(target.textContent).toContain('Ana Dupont');
    expect(target.querySelectorAll('[data-testid="admin-person-change-row"]')).toHaveLength(1);
    // The router moves to Bob while the same component stays mounted.
    const { page } = await import('$app/state');
    (page.url as { pathname: string }).pathname = '/admin/people/u-bob';
    flushSync();
    await vi.waitFor(() => expect(target.textContent).toContain('Bob Martin'));
    expect(target.textContent).not.toContain('Ana Dupont');
    const urls = api.apiFetch.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.endsWith('/api/users/u-bob'))).toBe(true);
    expect(urls.some((u) => u.includes('/admin/people/u-bob/profile-changes'))).toBe(true);
  });
});
