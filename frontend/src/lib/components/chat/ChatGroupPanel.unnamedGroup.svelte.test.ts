// @vitest-environment happy-dom
/**
 * The group panel's avatar draws the members' faces for an unnamed group (owner, 2026-12-09): the
 * flag the page resolved reaches the ONE avatar component.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/utils/chat/groupTreeMembers', () => ({
  unnamedGroupFaceIds: vi.fn(() => ['ann', 'bob']),
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
}));
vi.mock('$lib/notifications/preferencesApi', () => ({
  fetchNotificationPreferences: vi.fn(async () => ({
    disabled: [],
    unknownDisabled: [],
    groupLevels: {},
    groupCalls: {},
  })),
  saveDisabledCategories: vi.fn(),
  saveGroupNotificationLevel: vi.fn(),
}));

import ChatGroupPanel from './ChatGroupPanel.svelte';

const G = '0b9f3d7e-1111-4222-8333-444455556666';
const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

async function render(unnamedGroup: boolean) {
  const c = mount(ChatGroupPanel, {
    target: document.body,
    props: {
      effectiveDisplayName: 'Ann, Bob',
      contactName: 'team',
      groupId: G,
      isGroupConversation: true,
      unnamedGroup,
      currentUserId: 'me',
      groupMembers: ['me', 'ann', 'bob'],
      onClose: () => {},
    },
  });
  mounted.push(() => void unmount(c));
  await tick();
  await Promise.resolve();
  await tick();
  flushSync();
}

describe('ChatGroupPanel on an unnamed group', () => {
  it('draws the members faces', async () => {
    await render(true);
    expect(document.querySelectorAll('[data-unnamed-group-face]').length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the group avatar of a named group', async () => {
    await render(false);
    expect(document.querySelectorAll('[data-unnamed-group-face]')).toHaveLength(0);
  });
});
