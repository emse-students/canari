// @vitest-environment happy-dom
/** THE MINESWEEPER PROFILE ROUTE (owner, 2026-12-16): the full list of the player in the URL, own endpoint on one's own id. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const state = vi.hoisted(() => ({ id: 'u-2', me: 'u-1' }));
vi.mock('$app/state', () => ({
  page: {
    get params() {
      return { id: state.id };
    },
    url: new URL('http://localhost/games/player/u-2'),
    state: {},
  },
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => state.me }));
const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';

let app: ReturnType<typeof mount> | null = null;
async function open() {
  app = mount(Page, { target: document.body });
  for (let i = 0; i < 4; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('the minesweeper profile page', () => {
  it("reads another player's public list and titles the page", async () => {
    state.id = 'u-2';
    api.other.mockResolvedValue({ earned: [], lockedSecrets: 0, total: 36 });
    await open();
    expect(api.other).toHaveBeenCalledWith('u-2');
    expect(document.body.textContent).toContain(m.minesweeper_ach_profile_title());
  });

  it('reads the own endpoint on one own id', async () => {
    state.id = 'u-1';
    api.own.mockResolvedValue({ earned: [], lockedSecrets: 0, total: 36 });
    await open();
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
  });
});
