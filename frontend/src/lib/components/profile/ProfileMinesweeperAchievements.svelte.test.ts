// @vitest-environment happy-dom
/**
 * THE PROFILE ACHIEVEMENTS (owner, 2026-12-15): earned ones by family, locked secrets as a placeholder that names
 * nothing, the own endpoint on one's own profile, and no section until something is earned.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
}));

import ProfileMinesweeperAchievements from './ProfileMinesweeperAchievements.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
async function render(self = false) {
  component = mount(ProfileMinesweeperAchievements, {
    target: document.body,
    props: { userId: 'u1', self },
  });
  for (let i = 0; i < 4; i++) {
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
const at = '2026-12-15T10:00:00.000Z';

describe('the profile minesweeper achievements', () => {
  it('lists the earned ones by family and the locked secrets without a name', async () => {
    api.other.mockResolvedValue({
      earned: [
        { id: 'pacifist', tier: 0, earnedAt: at, secret: false },
        {
          id: 'hidden_one',
          tier: 0,
          earnedAt: at,
          secret: true,
          label: 'Name from the server',
          criterion: 'Criterion from the server',
        },
      ],
      lockedSecrets: 2,
    });
    await render();
    expect(api.other).toHaveBeenCalledWith('u1');
    expect(document.querySelectorAll('[data-testid="minesweeper-achievement"]')).toHaveLength(2);
    const locked = document.querySelectorAll('[data-testid="minesweeper-achievement-locked"]');
    expect(locked).toHaveLength(2);
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_title());
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_hint());
    expect(locked[0].getAttribute('data-achievement')).toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).toContain(m.minesweeper_ach_family_fun());
    expect(text).toContain(m.minesweeper_ach_secret_tag());
    // A secret not earned yet is never named.
    expect(text).toContain('Name from the server');
    expect(text).toContain('Criterion from the server');
  });

  it('reads the own endpoint on one own profile', async () => {
    api.own.mockResolvedValue({
      earned: [{ id: 'centurion', tier: 0, earnedAt: at, secret: false }],
      lockedSecrets: 0,
    });
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).not.toBeNull();
  });

  it('draws no section until something is earned', async () => {
    api.other.mockResolvedValue({ earned: [], lockedSecrets: 4 });
    await render();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).toBeNull();
  });

  it('draws nothing, and logs, when the load fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.other.mockRejectedValue(new Error('offline'));
    await render();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
