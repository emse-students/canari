// @vitest-environment happy-dom
/**
 * A SEAT WHOSE USER HOLDS NO ACTIVE DEVICE IS LISTED, MUTED, AND NAMED AS SUCH (owner, 2026-11-19).
 * Never hidden - the person may come back (charter, principle 2) - and still removable.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/stores/user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/user')>()),
  fetchUserProfile: async (id: string) => ({ firstName: id, lastName: id, displayName: id }),
}));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  getUserDisplayNameSync: (id: string, fallback?: string) => fallback ?? id,
  resolveUserDisplayName: async () => null,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
}));

import ChatGroupPanel from './ChatGroupPanel.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

async function render(membersWithoutDevice: string[] | undefined, membersJoining: string[] = []) {
  const c = mount(ChatGroupPanel, {
    target: document.body,
    props: {
      effectiveDisplayName: 'Team',
      contactName: 'team',
      isGroupConversation: true,
      currentUserId: 'me',
      groupId: 'g1',
      groupMembers: ['me', 'beta', 'gone'],
      membersWithoutDevice,
      membersJoining,
      onClose: () => {},
      onRemoveMember: () => {},
    },
  });
  mounted.push(() => void unmount(c));
  for (let i = 0; i < 12; i++) await tick();
  flushSync();
}

const joiningFlag = () =>
  [...document.querySelectorAll<HTMLElement>('[data-member-joining]')].map(
    (e) => e.dataset.memberJoining
  );

const flagged = () =>
  [...document.querySelectorAll<HTMLElement>('[data-member-no-device]')].map(
    (e) => e.dataset.memberNoDevice
  );

describe('ChatGroupPanel - a seat with no active device', () => {
  it('marks only the seat the server named, and keeps its remove control', async () => {
    await render(['gone']);

    expect(flagged()).toEqual(['gone']);
    expect(document.querySelector('button[data-remove-member="gone"]')).not.toBeNull();
    expect(document.querySelector('button[data-remove-member="beta"]')).not.toBeNull();
  });

  it('labels a member whose Welcome is not opened without muting it', async () => {
    await render(['gone'], ['beta']);

    expect(joiningFlag()).toEqual(['beta']);
    expect(flagged()).toEqual(['gone']);
    const remove = document.querySelector('button[data-remove-member="beta"]');
    expect(remove?.getAttribute('aria-describedby')).toBe('member-state-beta');
  });

  it('marks nobody when the answer names no such seat (an older server)', async () => {
    await render(undefined);

    expect(flagged()).toEqual([]);
  });
});
