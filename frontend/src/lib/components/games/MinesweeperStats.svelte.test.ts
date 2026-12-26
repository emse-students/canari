// @vitest-environment happy-dom
/**
 * THE STATS TAB OF THE GAMES PAGE (owner, 2026-12-17: it draws the same figures as the player page). Pinned: it asks
 * the server for the CALLER'S OWN profile on mount, draws the figures component (with the games played and the
 * losses only the player is shown), the achievements strip linked to the own player page, and says so when the profile
 * cannot be loaded.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ profile: vi.fn(), achievements: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMinesweeperPlayerProfile: api.profile,
  fetchMyMinesweeperAchievements: api.achievements,
  formatDurationMs: (ms: number) => `${ms}ms`,
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import MinesweeperStats from './MinesweeperStats.svelte';

const PROFILE = {
  visible: true,
  self: true,
  played: 8,
  won: 2,
  lost: 6,
  winRate: 0.25,
  bestMs: 41000,
  firstMs: 90000,
  rank: 4,
  bestRank: 2,
  promo: 2026,
  promoRank: 1,
  recent: [
    { scoreId: 'a', durationMs: 41000, moveCount: 90, verifiedAt: '2026-11-01T10:00:00Z' },
    { scoreId: 'b', durationMs: 59000, moveCount: 95, verifiedAt: '2026-11-02T10:00:00Z' },
  ],
  totals: {
    countedWins: 2,
    wins: 2,
    minesFound: 300,
    cellsCleared: 852,
    playTimeMs: 100000,
    flagsPlaced: 9,
    guessesSurvived: 0,
    winsWithoutFlag: 1,
    fastestPace: 2.4,
  },
  records: { bestStreak: 2, bestBbbvPerSec: 3.1 },
  own: {
    currentStreak: 0,
    medianBestMs: null,
    medianBestBbbvPerSec: null,
    cleanestWinPercent: null,
    bestLossClearedPercent: 64,
  },
};

let component: ReturnType<typeof mount> | null = null;
async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

beforeEach(() => {
  setCurrentUserId('alice');
  api.profile.mockReset().mockResolvedValue(PROFILE);
  api.achievements.mockReset().mockResolvedValue({ earned: [], total: 36 });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  setCurrentUserId(null);
  vi.restoreAllMocks();
});

describe('MinesweeperStats', () => {
  it('asks for the own profile once on mount and draws the whole record, defeats included for the player', async () => {
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(api.profile).toHaveBeenCalledOnce();
    expect(api.profile).toHaveBeenCalledWith('alice');
    const text = document.body.textContent ?? '';
    for (const part of [
      'Parties classées',
      'Victoires',
      'Perdues ou abandonnées',
      'Plus grande avancée',
      '64 %',
      'Meilleure série',
      'Rang #4',
      '41000ms',
      'meilleur : Rang #2',
      'Mines trouvées',
      'Drapeaux posés',
    ]) {
      expect(text).toContain(part);
    }
    // No win rate: one more lost game would lower it (owner, 2026-12-26).
    expect(text).not.toContain('25 %');
    expect(text).not.toContain('de victoires');
    expect(
      document.querySelector('[role="img"][aria-label="Temps de tes dernières victoires"]')
    ).not.toBeNull();
  });

  it('says how many achievements are earned, and keeps the figures when that read fails', async () => {
    api.achievements.mockResolvedValue({
      earned: [{ id: 'first_step', tier: 0, earnedAt: '2026-12-01T10:00:00Z', secret: false }],
      total: 36,
    });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(
      document.querySelector('[data-testid="games-stats-achievements"]')?.textContent
    ).toContain('1 sur 36');
    unmount(component);
    document.body.innerHTML = '';
    api.achievements.mockRejectedValue(new Error('500'));
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[data-testid="games-stats-achievements"]')).toBeNull();
    expect(document.querySelector('[data-testid="games-stats"]')).not.toBeNull();
  });

  it('names each strip badge and links the strip to the own player page', async () => {
    api.achievements.mockResolvedValue({
      earned: [{ id: 'first_step', tier: 0, earnedAt: '2026-12-01T10:00:00Z', secret: false }],
      total: 36,
    });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    const strip = document.querySelector('[data-testid="games-stats-achievements"]')!;
    expect(strip.querySelector('a')?.getAttribute('href')).toContain('/games/player/alice');
    expect(strip.querySelector('li[aria-label]')?.getAttribute('aria-label')).toBeTruthy();
  });

  it('says there is nothing yet for a player with no win', async () => {
    api.profile.mockResolvedValue({ ...PROFILE, won: 0, bestMs: null, recent: [] });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.body.textContent).toContain('Aucune partie classée gagnée');
    expect(document.querySelector('[data-testid="player-record"]')).toBeNull();
  });

  it('says so when the profile cannot be loaded, and when there is no signed-in account', async () => {
    api.profile.mockRejectedValue(new Error('500'));
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Impossible de charger tes statistiques'
    );
    unmount(component);
    document.body.innerHTML = '';
    setCurrentUserId(null);
    api.profile.mockClear();
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(api.profile).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});
