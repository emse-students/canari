// @vitest-environment happy-dom
/** THE "N succes" COUNTER on the Canari profile (owner, 2026-12-16): nothing before the first one, a link after. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
}));

import ProfileMinesweeperAchievementCount from './ProfileMinesweeperAchievementCount.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
async function render(self = false) {
  component = mount(ProfileMinesweeperAchievementCount, {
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
const link = () =>
  document.querySelector<HTMLAnchorElement>('[data-testid="minesweeper-achievement-count"]');
const at = '2026-12-15T10:00:00.000Z';

describe('the profile achievement counter', () => {
  it('counts each achievement once, whatever its tier, and links to the minesweeper profile', async () => {
    api.other.mockResolvedValue({
      earned: [
        { id: 'kachow', tier: 1, earnedAt: at, secret: false },
        { id: 'kachow', tier: 2, earnedAt: at, secret: false },
        { id: 'film', tier: 0, earnedAt: at, secret: false },
      ],
      lockedSecrets: 0,
      total: 36,
    });
    await render();
    expect(link()?.textContent?.trim()).toBe(m.minesweeper_ach_count_badge({ count: '2' }));
    expect(link()?.getAttribute('href')).toContain('/games/player/u1');
  });

  it('draws nothing before the first achievement', async () => {
    api.other.mockResolvedValue({ earned: [], lockedSecrets: 3, total: 36 });
    await render();
    expect(link()).toBeNull();
  });

  it('reads the own endpoint on one own profile', async () => {
    api.own.mockResolvedValue({ earned: [], lockedSecrets: 0, total: 36 });
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
  });

  it('draws nothing, and logs, when the load fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.other.mockRejectedValue(new Error('offline'));
    await render();
    expect(link()).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
