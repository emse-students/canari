// @vitest-environment happy-dom
/**
 * THE SYSTEM ACTOR'S FACE IS THE CANARI MARK, NEVER "CA" (owner, 2026-12-01): the "form still open"
 * question arrived with the initials of the word "Canari" because `Avatar` asked the network about
 * the sentinel `system` and fell through to its placeholder.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

const faces = vi.hoisted(() => ({
  resolveUserAvatarDisplay: vi.fn(() => Promise.resolve({ kind: 'none' })),
  releaseUserAvatarDisplay: vi.fn(),
}));
vi.mock('$lib/utils/userAvatarCache', () => faces);
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (_id: string, fallback?: string) => fallback ?? '',
  resolveUserDisplayName: () => Promise.resolve(null),
}));

import Avatar from './Avatar.svelte';

let component: ReturnType<typeof mount> | null = null;

async function render(userId: string, fallbackLabel = 'Canari') {
  component = mount(Avatar, { target: document.body, props: { userId, fallbackLabel } });
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('Avatar for the system actor', () => {
  it('draws the Canari mark, no initials, and asks nobody', async () => {
    await render('system');
    expect(document.querySelector('[data-system-actor-avatar]')).not.toBeNull();
    expect(document.querySelector('img')?.getAttribute('src')).toBe('/favicon.svg');
    expect(document.body.textContent).not.toContain('CA');
    expect(faces.resolveUserAvatarDisplay).not.toHaveBeenCalled();
  });

  it('still draws initials for a person', async () => {
    await render('3f2a9c10-aaaa-bbbb-cccc-000000000001', 'Camille Arnaud');
    expect(document.querySelector('[data-system-actor-avatar]')).toBeNull();
    expect(document.body.textContent).toContain('CA');
  });
});
