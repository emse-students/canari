// @vitest-environment happy-dom
/**
 * "OUVRIR DANS L'ADMIN" (owner decision 6, 2026-12-06): the link to `/admin/people/[id]` is drawn for
 * a platform administrator and for nobody else, decided by the reader's own flag.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { flushMacrotask } from '../../../test/flush';

const admin = vi.hoisted(() => ({ on: false }));
vi.mock('$app/state', () => ({
  page: { params: { id: 'peer-1' }, url: new URL('https://canari.test/profile/peer-1'), state: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSavedUserId: () => 'me',
  isGlobalAdmin: () => admin.on,
  fetchUserProfile: async () => ({ id: 'peer-1', displayName: 'Alice Martin', bio: null }),
}));
// The token never comes: no request leaves the test.
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getToken: () => new Promise(() => {}),
}));
vi.mock('$lib/follows/api', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getFollowStatus: async () => null,
}));
vi.mock('$lib/users/blocks', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listBlockedUsers: async () => [],
}));
vi.mock('$lib/stores/appVersionCheck.svelte', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isVersionVerdictSettled: () => true,
}));
vi.mock('$lib/profile/api', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchUserMemberships: async () => [],
  fetchUserRoleHistory: async () => [],
  fetchUserParrainage: async () => null,
}));
vi.mock(
  '$lib/components/profile/ProfileHeader.svelte',
  async () => import('../../../test/stubs/ProfileHeaderStub.svelte')
);

import Page from './+page.svelte';

const mounted: (() => void)[] = [];
beforeEach(() => {
  Element.prototype.animate = (() => ({
    cancel() {},
    finished: Promise.resolve(),
    onfinish: null,
    effect: null,
  })) as never;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.clear();
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function render(): Promise<HTMLElement> {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  await flushMacrotask();
  await flushMacrotask();
  flushSync();
  return target;
}

describe('the profile links to the admin person page', () => {
  it('for a global admin, to /admin/people/<id>', async () => {
    admin.on = true;
    const target = await render();
    const link = target.querySelector<HTMLAnchorElement>('[data-testid="profile-open-in-admin"]');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toContain('/admin/people/peer-1');
  });

  it('for nobody else', async () => {
    admin.on = false;
    const target = await render();
    expect(target.textContent).toContain('Alice Martin');
    expect(target.querySelector('[data-testid="profile-open-in-admin"]')).toBeNull();
  });
});

describe('the two action buttons never squeeze each other (2026-12-08)', () => {
  it('both refuse to shrink below their label, so "Suivre" and "Message" cannot overlap', async () => {
    admin.on = false;
    const target = await render();
    const follow = target.querySelector<HTMLElement>('[data-follow-status]');
    expect(follow).not.toBeNull();
    const buttons = [...target.querySelectorAll<HTMLElement>('button.flex-1')];
    expect(buttons).toHaveLength(2);
    for (const b of buttons) expect(b.className).toContain('min-w-fit');
  });
});
