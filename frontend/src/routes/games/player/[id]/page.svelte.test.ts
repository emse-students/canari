// @vitest-environment happy-dom
/**
 * THE MINESWEEPER PROFILE ROUTE (owner, 2026-12-17): the face and name, the ranking badge, the link on to the Canari
 * profile, the ONE figures component and the achievements; a profile the server will not show is a neutral message.
 */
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
// The face and the name are the shared components' own business (they read profiles): stubbed, only their presence matters here.
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/shared/UserName.svelte', () => ({ default: () => {} }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => state.me }));
const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn(), profile: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
  fetchMinesweeperPlayerProfile: api.profile,
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';

const profile = (self: boolean) => ({
  visible: true,
  self,
  won: 3,
  bestMs: 50_000,
  rank: 7,
  firstMs: 80_000,
  bestRank: 5,
  promo: null,
  promoRank: null,
  recent: [],
  totals: {
    countedWins: 3,
    wins: 3,
    minesFound: 450,
    cellsCleared: 1278,
    playTimeMs: 300_000,
    flagsPlaced: 4,
    guessesSurvived: 0,
    winsWithoutFlag: 1,
    fastestPace: 2.2,
  },
  ...(self ? { played: 6, lost: 3, winRate: 0.5 } : {}),
});

let app: ReturnType<typeof mount> | null = null;
async function open() {
  app = mount(Page, { target: document.body });
  for (let i = 0; i < 6; i++) {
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

/** The medals' fields of a view (the real api fills them in for an older server). */
const medals = { strip: [], chosen: false, masked: [], rarity: {} };

describe('the minesweeper profile page', () => {
  it("shows another player's header, figures and earned achievements, with no defeat anywhere", async () => {
    state.id = 'u-2';
    api.profile.mockResolvedValue(profile(false));
    api.other.mockResolvedValue({
      earned: [{ id: 'first_step', tier: 0, earnedAt: '2026-12-01T10:00:00Z', secret: false }],
      lockedSecrets: 3,
      total: 36,
      ...medals,
    });
    await open();
    expect(api.profile).toHaveBeenCalledWith('u-2');
    expect(api.other).toHaveBeenCalledWith('u-2');
    expect(document.body.textContent).toContain(m.minesweeper_player_title());
    expect(document.querySelector('[data-testid="player-header"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="player-rank-badge"]')?.textContent).toContain(
      '#7'
    );
    expect(
      document.querySelector('[data-testid="player-canari-link"]')?.getAttribute('href')
    ).toContain('/profile/u-2');
    expect(document.querySelector('[data-testid="player-record"]')).not.toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('Parties classées');
    expect(text).not.toContain('Perdues');
    // Another member sees the earned achievements only: no greyed condition, no locked placeholder.
    expect(document.querySelectorAll('[data-testid="minesweeper-achievements"] li')).toHaveLength(
      1
    );
  });

  it('reads the own achievements endpoint on one own id and shows the defeats the player alone sees', async () => {
    state.id = 'u-1';
    api.profile.mockResolvedValue(profile(true));
    api.own.mockResolvedValue({ earned: [], lockedSecrets: 2, total: 36, ...medals });
    await open();
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Perdues ou abandonnées');
  });

  it('says nothing about WHY when the server will not show a profile', async () => {
    state.id = 'u-3';
    api.profile.mockResolvedValue({ visible: false });
    await open();
    expect(document.querySelector('[data-testid="player-hidden"]')?.textContent).toContain(
      m.minesweeper_player_hidden()
    );
    expect(document.querySelector('[data-testid="player-header"]')).toBeNull();
    expect(api.other).not.toHaveBeenCalled();
  });

  it('says so when the profile cannot be loaded', async () => {
    state.id = 'u-4';
    api.profile.mockRejectedValue(new Error('500'));
    await open();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      m.minesweeper_player_failed()
    );
  });
});
