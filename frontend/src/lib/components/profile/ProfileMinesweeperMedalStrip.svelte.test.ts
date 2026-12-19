// @vitest-environment happy-dom
/** THE STRIP OF FIVE on the Canari profile (owner, 2026-12-19): nothing before the first medal, a link after, in the server's order. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
}));

import ProfileMinesweeperMedalStrip from './ProfileMinesweeperMedalStrip.svelte';

let component: ReturnType<typeof mount> | null = null;
async function render(self = false) {
  component = mount(ProfileMinesweeperMedalStrip, {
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
const base = { lockedSecrets: 8, total: 37, chosen: false, masked: [], rarity: {} };
const ids = () =>
  [...document.querySelectorAll('[data-testid="medal-strip"] li')].map((li) =>
    li.getAttribute('data-achievement')
  );

describe('the profile medal strip', () => {
  it("draws the server's strip in its order, each medal once at its highest tier, and links to the shelf", async () => {
    api.other.mockResolvedValue({
      ...base,
      earned: [
        { id: 'film', tier: 0, earnedAt: at, secret: false },
        { id: 'kachow', tier: 1, earnedAt: at, secret: false },
        { id: 'kachow', tier: 3, earnedAt: at, secret: false },
      ],
      strip: ['kachow', 'film'],
    });
    await render();
    expect(api.other).toHaveBeenCalledWith('u1');
    expect(ids()).toEqual(['kachow', 'film']);
    const rings = [
      ...document.querySelectorAll('[data-testid="minesweeper-achievement-badge"]'),
    ].map((b) => b.getAttribute('data-ring'));
    expect(rings).toEqual(['gold', 'unique']);
    expect(document.querySelector('a')?.getAttribute('href')).toContain('/games/player/u1');
  });

  it('draws nothing when the strip is empty', async () => {
    api.other.mockResolvedValue({ ...base, earned: [], strip: [] });
    await render();
    expect(document.querySelector('[data-testid="profile-medal-strip"]')).toBeNull();
  });

  it('reads the own endpoint on one own profile, and logs and draws nothing when the load fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.own.mockRejectedValue(new Error('offline'));
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="profile-medal-strip"]')).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
