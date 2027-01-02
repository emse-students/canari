// @vitest-environment happy-dom
/**
 * AN UNNAMED GROUP'S AVATAR is two member faces overlapping, drawn by the ONE avatar component
 * (`Avatar`, so initials and the birthday ring come with each face), and only for a group with no
 * image of its own. The two are the first of the order the title uses (docs/wiki/frontend/modules/chat.md).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

const api = vi.hoisted(() => ({ fetchBirthdaysToday: vi.fn(), fetchMyBirthday: vi.fn() }));
vi.mock('$lib/birthdays/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: vi.fn().mockResolvedValue({ kind: 'none' }),
  releaseUserAvatarDisplay: vi.fn(),
}));
const faceIds = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/chat/groupTreeMembers', () => ({ unnamedGroupFaceIds: faceIds }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id.toUpperCase(),
  resolveUserDisplayName: (id: string) => Promise.resolve(id.toUpperCase()),
}));

import { m } from '$lib/paraglide/messages';
import GroupAvatar from './GroupAvatar.svelte';
import { syncGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';
import { birthdaysToday } from '$lib/birthdays/birthdaysToday.svelte';

// The image is asked for when the avatar is near the screen; with no observer it is, at once.
vi.stubGlobal('IntersectionObserver', undefined);

let component: ReturnType<typeof mount> | null = null;

async function render(props: Record<string, unknown>) {
  component = mount(GroupAvatar, { target: document.body, props: { id: 'g1', ...props } });
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  // The rows were read into the key registry: a picture without a key is a public one.
  syncGroupImageRefs([]);
  faceIds.mockReturnValue(['ann', 'bob']);
  api.fetchBirthdaysToday.mockResolvedValue({ date: '2026-11-08', userIds: [] });
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  birthdaysToday.clear();
  document.body.innerHTML = '';
});

const faces = () =>
  [...document.querySelectorAll('[data-unnamed-group-face]')].map((n) =>
    n.getAttribute('data-unnamed-group-face')
  );

describe('the unnamed group avatar', () => {
  it('draws the two faces in the given order, asking for the viewer-relative list', async () => {
    await render({ unnamed: true, name: 'Ann, Bob' });
    expect(faces()).toEqual(['ann', 'bob']);
    expect(faceIds).toHaveBeenCalledWith('g1', 'me');
  });

  it('falls back to each face initials when no photo exists', async () => {
    await render({ unnamed: true, name: 'Ann, Bob' });
    expect(document.body.textContent).toContain('A');
    expect(document.body.textContent).toContain('B');
  });

  it('keeps the generic group look for a NAMED group', async () => {
    await render({ unnamed: false, name: 'Bureau' });
    expect(faces()).toEqual([]);
    expect(faceIds).not.toHaveBeenCalled();
  });

  it('keeps the generic icon while the members are not read yet', async () => {
    faceIds.mockReturnValue([]);
    await render({ unnamed: true, name: '' });
    expect(faces()).toEqual([]);
    expect(document.querySelector('svg')).not.toBeNull();
  });

  it('draws the icon, never the initials of the generic word, while nobody else is known', async () => {
    faceIds.mockReturnValue([]);
    await render({ unnamed: true, name: m.conversation_unnamed_group() });
    expect(document.querySelector('svg')).not.toBeNull();
    expect(document.body.textContent?.trim()).toBe('');
  });

  it('lets a group image win over the faces', async () => {
    await render({ unnamed: true, name: 'Ann, Bob', imageMediaId: 'media-1' });
    expect(faces()).toEqual([]);
    expect(document.querySelector('img')).not.toBeNull();
  });

  it('rings a member celebrated today on their face (the birthday rule still holds)', async () => {
    api.fetchBirthdaysToday.mockResolvedValue({ date: '2026-11-08', userIds: ['ann'] });
    await birthdaysToday.refresh('me');
    await render({ unnamed: true, name: 'Ann, Bob' });
    expect(document.querySelectorAll('.birthday-ring')).toHaveLength(1);
    expect(document.querySelector('[data-unnamed-group-face="ann"] .birthday-ring')).not.toBeNull();
  });
});
