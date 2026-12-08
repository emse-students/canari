// @vitest-environment happy-dom
/**
 * A ROW BUILT BEFORE THE TREE IS READ (a held list, a search hit) carries only "this group is
 * unnamed": the faces arrive with the tree, reactively, and the generic icon stands until then.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/birthdays/api', () => ({
  fetchBirthdaysToday: vi.fn().mockResolvedValue({ date: '2026-11-08', userIds: [] }),
  fetchMyBirthday: vi.fn(),
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: vi.fn().mockResolvedValue({ kind: 'none' }),
  releaseUserAvatarDisplay: vi.fn(),
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (id: string, fallback: string) => fallback || id,
  resolveUserDisplayName: (id: string) => Promise.resolve(id),
}));

import GroupAvatar from './GroupAvatar.svelte';
import { bindGroupTreeReader } from '$lib/utils/chat/groupTreeMembers';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

afterEach(() => {
  if (component) unmount(component);
  component = null;
  bindGroupTreeReader(null);
  document.body.innerHTML = '';
});

const faces = () =>
  [...document.querySelectorAll('[data-unnamed-group-face]')].map((n) =>
    n.getAttribute('data-unnamed-group-face')
  );

describe('an unnamed group avatar mounted before its tree is read', () => {
  it('shows the generic icon first, then the faces once the tree arrives', async () => {
    let release: (ids: string[]) => void = () => {};
    bindGroupTreeReader({
      holds: () => true,
      read: () => new Promise<string[]>((resolve) => (release = resolve)),
    });
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g-late', unnamed: true, name: '' },
    });
    await settle();
    expect(faces()).toEqual([]);
    expect(document.querySelector('svg')).not.toBeNull();

    release(['me:d1', 'zoe:d1', 'adam:d1']);
    await settle();
    expect(faces()).toEqual(['adam', 'zoe']);
  });
});
