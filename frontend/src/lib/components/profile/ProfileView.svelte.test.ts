// @vitest-environment happy-dom
/**
 * The ONE profile view: edit pencils exist only when the reader owns the profile (`editHrefs`), and
 * the publications section asks for the profile's own person - on one's own profile too, so the
 * reader's own posts are listed through the same component and endpoint as anyone's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const reads = vi.hoisted(() => ({ page: vi.fn() }));

vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  listPublishedBy: (...a: unknown[]) => reads.page(...a),
}));
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken: () => Promise.resolve('t'),
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  currentUserId: () => 'me',
  getSavedUserId: () => 'me',
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../../test/stubs/MountCounter.svelte')
);

import ProfileView from './ProfileView.svelte';
import { OWN_PROFILE_EDIT_HREFS, ownHubRows } from '$lib/profile/ownProfileView';

const PROFILE = {
  id: 'me',
  displayName: 'Ada',
  bio: 'Hello',
  createdAt: '2026-01-01T00:00:00Z',
  cursus: [],
} as never;
const mounted: (() => void)[] = [];

async function render(editHrefs?: Record<string, string>): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ProfileView, {
    target,
    props: {
      profile: PROFILE,
      memberships: [],
      roleHistory: [],
      parrainage: null,
      extrasLoading: false,
      editHrefs,
    },
  });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return target;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  reads.page.mockReset();
  reads.page.mockResolvedValue({ posts: [{ id: 'p1' }, { id: 'p2' }], nextCursor: null });
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ProfileView', () => {
  it("offers an edit pencil per editable field on the reader's own profile", async () => {
    const t = await render(OWN_PROFILE_EDIT_HREFS);
    const fields = [...t.querySelectorAll('[data-edit-field]')].map((e) =>
      e.getAttribute('data-edit-field')
    );
    expect(fields).toEqual(expect.arrayContaining(['bio', 'info']));
    const bio = t.querySelector('[data-edit-field="bio"]') as HTMLAnchorElement;
    expect(bio.getAttribute('href')).toBe('/profile/me/bio');
  });

  it("draws no edit pencil on someone else's profile", async () => {
    const t = await render(undefined);
    expect(t.querySelectorAll('[data-edit-field]').length).toBe(0);
  });

  it("lists the profile's own person's posts, the reader's included", async () => {
    const t = await render(OWN_PROFILE_EDIT_HREFS);
    expect(reads.page).toHaveBeenCalledWith({ kind: 'person', id: 'me' }, null);
    expect(
      [...t.querySelectorAll('[data-stub="mount-counter"]')].map((e) => e.textContent)
    ).toEqual(['p1', 'p2']);
  });
});

describe('ownHubRows', () => {
  it('keeps only the rows the shared view does not draw', () => {
    const rows = ['bio', 'birthday', 'associations', 'followers', 'career', 'info', 'settings'].map(
      (key) => ({ key, href: `/x/${key}`, label: key }) as never
    );
    expect(ownHubRows(rows).map((r: { key: string }) => r.key)).toEqual([
      'birthday',
      'followers',
      'settings',
    ]);
  });
});
