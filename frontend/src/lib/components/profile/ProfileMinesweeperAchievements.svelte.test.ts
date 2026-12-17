// @vitest-environment happy-dom
/**
 * THE MINESWEEPER PROFILE LIST (owner, 2026-12-16): every public achievement (earned in colour, the others greyed
 * with their condition), the earned secret ones, a placeholder that names nothing for each still locked, and the own
 * endpoint on one's own profile.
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
  const view = {
    earned: [
      { id: 'film', tier: 0, earnedAt: at, secret: false },
      {
        id: 'hidden_one',
        tier: 0,
        earnedAt: at,
        secret: true,
        label: 'Name from the server',
        art: '<svg></svg>',
      },
    ],
    lockedSecrets: 2,
    total: 36,
  };

  it("shows ANOTHER member the earned ones only: no greyed condition, no placeholder, never a 'not yet'", async () => {
    api.other.mockResolvedValue(view);
    await render();
    expect(api.other).toHaveBeenCalledWith('u1');
    expect(document.querySelectorAll('[data-testid="minesweeper-achievement"]')).toHaveLength(2);
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked-public"]')
    ).toHaveLength(0);
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked"]')
    ).toHaveLength(0);
    expect(document.body.textContent).toContain('Name from the server');
  });

  it("lists every public one, the earned secret one, and the locked secrets without a name, on the player's own list", async () => {
    api.own.mockResolvedValue(view);
    await render(true);
    // 1 public earned + 1 secret earned.
    expect(document.querySelectorAll('[data-testid="minesweeper-achievement"]')).toHaveLength(2);
    // The 26 other public ones stay visible, greyed.
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked-public"]')
    ).toHaveLength(26);
    const locked = document.querySelectorAll('[data-testid="minesweeper-achievement-locked"]');
    expect(locked).toHaveLength(2);
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_title());
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_hint());
    expect(locked[0].getAttribute('data-achievement')).toBeNull();
    expect(document.body.textContent).toContain('Name from the server');
  });

  it('reads the own endpoint on one own profile', async () => {
    api.own.mockResolvedValue({ earned: [], lockedSecrets: 0, total: 36 });
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).not.toBeNull();
  });

  it('says so, and logs, when the load fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.other.mockRejectedValue(new Error('offline'));
    await render();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      m.minesweeper_ach_profile_failed()
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
