// @vitest-environment happy-dom
/**
 * THE STATS TAB OF THE GAMES PAGE (moved from the game's leaderboard sheet, owner, 2026-11-13).
 * Pinned: it asks the server on mount, draws every figure the old sheet showed (played, won, lost,
 * win rate, rank and best rank, the record with its gain since the first win - and NO average or median -,
 * the chart, the dated latest wins, the ranked-only note, the achievements strip), and says so when the stats
 * cannot be loaded.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ stats: vi.fn(), achievements: vi.fn() }));
vi.mock('$lib/minesweeper/api', () => ({
  fetchMinesweeperStats: api.stats,
  fetchMyMinesweeperAchievements: api.achievements,
  formatDurationMs: (ms: number) => `${ms}ms`,
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import MinesweeperStats from './MinesweeperStats.svelte';

const STATS = {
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
  api.stats.mockReset().mockResolvedValue(STATS);
  api.achievements.mockReset().mockResolvedValue({ earned: [], total: 36 });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('MinesweeperStats', () => {
  it('asks once on mount and draws the whole record', async () => {
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(api.stats).toHaveBeenCalledOnce();
    const text = document.body.textContent ?? '';
    for (const part of [
      'Parties classées',
      'Victoires',
      'Perdues ou abandonnées',
      '25 %',
      'Rang #4',
      '41000ms',
      'meilleur : Rang #2',
      'Seules les parties classées',
    ]) {
      expect(text).toContain(part);
    }
    expect(
      document.querySelector('[role="img"][aria-label="Temps de vos dernières victoires"]')
    ).not.toBeNull();
    expect(document.querySelectorAll('ul > li')).toHaveLength(2);
  });

  it('leads with the record and what it gained since the first win, and shows no average', async () => {
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[data-testid="games-stats-record"]')?.textContent).toContain(
      '41000ms'
    );
    expect(document.querySelector('[data-testid="games-stats-gain"]')?.textContent).toContain(
      '-49000ms depuis tes débuts'
    );
    expect(document.body.textContent).not.toContain('Moyenne');
    expect(document.body.textContent).not.toContain('Médiane');
  });

  it('shows no gain when the record is the first win', async () => {
    api.stats.mockResolvedValue({ ...STATS, firstMs: 41000 });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[data-testid="games-stats-gain"]')).toBeNull();
  });

  it('draws the record bar in gold, and only that one', async () => {
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelectorAll('.bg-pic-gold')).toHaveLength(1);
  });

  it('says how many achievements are earned, and keeps the stats when that read fails', async () => {
    api.achievements.mockResolvedValue({
      earned: [{ id: 'first_step', tier: null, earnedAt: '2026-12-01T10:00:00Z', secret: false }],
      total: 35,
    });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(
      document.querySelector('[data-testid="games-stats-achievements"]')?.textContent
    ).toContain('1 sur 35');
    unmount(component);
    document.body.innerHTML = '';
    api.achievements.mockRejectedValue(new Error('500'));
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[data-testid="games-stats-achievements"]')).toBeNull();
    expect(document.querySelector('[data-testid="games-stats"]')).not.toBeNull();
  });

  it('names each strip badge, links the strip to the own profile, and draws no broken link without a user id', async () => {
    api.achievements.mockResolvedValue({
      earned: [{ id: 'first_step', tier: null, earnedAt: '2026-12-01T10:00:00Z', secret: false }],
      total: 35,
    });
    setCurrentUserId('alice');
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    const strip = document.querySelector('[data-testid="games-stats-achievements"]')!;
    expect(strip.querySelector('a')?.getAttribute('href')).toContain('/games/player/alice');
    expect(strip.querySelector('li[aria-label]')?.getAttribute('aria-label')).toBeTruthy();
    unmount(component);
    document.body.innerHTML = '';
    setCurrentUserId(null);
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(
      document.querySelector('[data-testid="games-stats-achievements"]')?.querySelector('a')
    ).toBeNull();
  });

  it('shows the rank inside the class, with the class year, and hides the tile without one', async () => {
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    const tiles = document.querySelector('[data-testid="games-stats"]')?.textContent ?? '';
    expect(tiles).toContain('Rang dans votre promo');
    expect(tiles).toContain('promo 2026');
    unmount(component);
    component = null;
    document.body.innerHTML = '';
    api.stats.mockResolvedValue({ ...STATS, promo: null, promoRank: null });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.body.textContent).not.toContain('Rang dans votre promo');
  });

  it('shows dashes for a player with no win and says there is nothing yet', async () => {
    api.stats.mockResolvedValue({
      ...STATS,
      won: 0,
      winRate: null,
      bestMs: null,
      firstMs: null,
      rank: null,
      bestRank: null,
      promo: null,
      promoRank: null,
      recent: [],
    });
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.body.textContent).toContain('Aucune partie classée gagnée');
  });

  it('says so when the stats cannot be loaded', async () => {
    api.stats.mockRejectedValue(new Error('500'));
    component = mount(MinesweeperStats, { target: document.body });
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Impossible de charger vos statistiques'
    );
  });
});
