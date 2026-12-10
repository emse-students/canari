// @vitest-environment happy-dom
/**
 * An unnamed group's header draws the members' faces (owner, 2026-12-09): the flag the page resolved
 * reaches the ONE avatar component, and a named group keeps its own avatar.
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { writable } from 'svelte/store';
import ChatHeader from './ChatHeader.svelte';

const faceIds = vi.hoisted(() => vi.fn(() => ['ann', 'bob']));
vi.mock('$lib/utils/chat/groupTreeMembers', () => ({ unnamedGroupFaceIds: faceIds }));
const glassOn = vi.hoisted(() => ({ value: false }));
vi.mock('$lib/mobile/glassChrome', () => ({ usesGlassChrome: () => glassOn.value }));
vi.mock('$lib/stores/presenceStore', () => ({
  presenceMap: writable({}),
  watchUsers: () => {},
  unwatchUsers: () => {},
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  resolveUserDisplayName: async () => null,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());
afterEach(() => {
  glassOn.value = false;
  document.body.innerHTML = '';
});

function open(unnamedGroup: boolean) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ChatHeader, {
    target,
    props: {
      contactName: '',
      groupId: 'g1',
      displayName: 'Ann, Bob',
      isReady: true,
      isGroupConversation: true,
      unnamedGroup,
      currentUserId: 'me',
    },
  });
  flushSync();
  return app;
}

describe('ChatHeader on an unnamed group', () => {
  it('draws the members faces', () => {
    const app = open(true);
    expect(document.querySelectorAll('[data-unnamed-group-face]').length).toBeGreaterThanOrEqual(2);
    unmount(app);
  });

  it('keeps the group avatar of a named group', () => {
    const app = open(false);
    expect(document.querySelectorAll('[data-unnamed-group-face]')).toHaveLength(0);
    unmount(app);
  });

  it('draws the faces in the phone glass pill too', () => {
    glassOn.value = true;
    const app = open(true);
    const pill = document.querySelector('button[aria-label] [data-unnamed-group-faces]');
    expect(pill).not.toBeNull();
    expect(pill!.querySelectorAll('[data-unnamed-group-face]').length).toBeGreaterThanOrEqual(2);
    unmount(app);
  });

  it('keeps the group avatar of a named group in the phone glass pill', () => {
    glassOn.value = true;
    const app = open(false);
    expect(document.querySelectorAll('[data-unnamed-group-face]')).toHaveLength(0);
    unmount(app);
  });
});
