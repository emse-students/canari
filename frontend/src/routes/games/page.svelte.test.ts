// @vitest-environment happy-dom
/**
 * THE GAMES PAGE (owner, 2026-11-10): "Jouer", the reader's own record, and the Minesweeper ranking
 * overall or per promo - the promo tab opening on the reader's own promo, and asking the server for
 * that promo alone.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  board: vi.fn(),
  me: vi.fn(),
  promos: vi.fn(),
  stats: vi.fn(),
  achievements: vi.fn(),
}));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMinesweeperLeaderboard: api.board,
  fetchMinesweeperMe: api.me,
  fetchMinesweeperPromos: api.promos,
  fetchMinesweeperPlayerProfile: api.stats,
  fetchMyMinesweeperAchievements: api.achievements,
}));
const training = vi.hoisted(() => ({ declare: vi.fn() }));
vi.mock('$lib/minesweeper/declareTraining', () => ({
  declareTrainingIfMissing: training.declare,
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u-1' }));
vi.mock('svelte/transition', () => ({
  fade: () => ({ duration: 0 }),
  fly: () => ({ duration: 0 }),
}));

import Page from './+page.svelte';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}
const entry = (rank: number, userId = `u${rank}`) => ({
  scoreId: `s${rank}`,
  rank,
  userId,
  displayName: `Player ${rank}`,
  durationMs: 60_000 + rank * 1000,
  moveCount: 80,
  verifiedAt: '2026-11-01T10:00:00Z',
});

beforeEach(() => {
  vi.clearAllMocks();
  setCurrentUserId('u-1');
  api.me.mockResolvedValue({ personalBestMs: 61_000, rank: 3 });
  api.promos.mockResolvedValue({
    promos: [
      { promo: 2027, players: 3 },
      { promo: 2026, players: 12 },
    ],
    mine: 2026,
  });
  api.achievements.mockResolvedValue({ earned: [], total: 36 });
  api.stats.mockResolvedValue({
    visible: true,
    self: true,
    totals: {
      countedWins: 3,
      wins: 3,
      minesFound: 450,
      cellsCleared: 1278,
      playTimeMs: 600_000,
      flagsPlaced: 10,
      guessesSurvived: 1,
      winsWithoutFlag: 0,
      fastestPace: 2.5,
    },
    played: 5,
    won: 3,
    lost: 2,
    winRate: 0.6,
    bestMs: 61_000,
    firstMs: 90_000,
    bestRank: 2,
    promo: 2026,
    promoRank: 1,
    rank: 3,
    recent: [],
  });
  api.board.mockImplementation(async (_limit: number, _offset: number, promo?: number) => ({
    entries: promo === undefined ? [entry(1), entry(2)] : [entry(1, 'u-1')],
    total: promo === undefined ? 2 : 1,
  }));
});
afterEach(async () => {
  (await import('$lib/utils/users/absentUsers')).forgetAbsentUsers();
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the games page', () => {
  it('checks, once on opening, that a training finished before its medal existed gets declared', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(training.declare).toHaveBeenCalledTimes(1);
  });

  it('shows Jouer, the reader record and the overall ranking first', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(document.body.textContent).toContain(m.games_play());
    // "Jouer" is a link to the game's own page, not a button opening a modal.
    const play = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(
      (a) => a.textContent?.trim() === m.games_play()
    );
    expect(play?.getAttribute('href')).toContain('/games/play');
    expect(document.querySelector('[data-testid="games-best"]')?.textContent).toContain('#3');
    expect(document.querySelectorAll('[data-testid="games-ranking"] li')).toHaveLength(2);
    expect(api.board).toHaveBeenCalledWith(25, 0, undefined);
  });

  it('opens the promo tab on the reader own promo and asks for that promo alone', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"], button')];
    tabs.find((b) => b.textContent?.trim() === m.games_tab_promo())?.click();
    await settle();
    expect(api.board).toHaveBeenLastCalledWith(25, 0, 2026);
    expect(document.querySelectorAll('[data-testid="games-ranking"] li')).toHaveLength(1);
  });

  it('does not repeat a player when the next page overlaps the first', async () => {
    api.board.mockResolvedValueOnce({ entries: [entry(1), entry(2)], total: 3 });
    component = mount(Page, { target: document.body });
    await settle();
    api.board.mockResolvedValueOnce({ entries: [entry(2), entry(3)], total: 3 });
    [...document.querySelectorAll<HTMLElement>('button')]
      .find((b) => b.textContent?.trim() === m.minesweeper_load_more())
      ?.click();
    await settle();
    expect(document.querySelectorAll('[data-testid="games-ranking"] li')).toHaveLength(3);
  });

  it('says so when no promo has a ranking yet', async () => {
    api.promos.mockResolvedValue({ promos: [], mine: null });
    component = mount(Page, { target: document.body });
    await settle();
    [...document.querySelectorAll<HTMLElement>('button, [role="tab"]')]
      .find((b) => b.textContent?.trim() === m.games_tab_promo())
      ?.click();
    await settle();
    expect(document.body.textContent).toContain(m.games_promo_none());
  });

  it('dates every record', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    const dates = [...document.querySelectorAll('[data-testid="games-date"]')];
    expect(dates).toHaveLength(2);
    expect(dates[0].textContent?.trim()).toMatch(/^\d{2}\/\d{2}\/26 \d{2}:\d{2}$/);
  });

  it('carries the Stats tab, which loads the reader record only when opened', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(api.stats).not.toHaveBeenCalled();
    [...document.querySelectorAll<HTMLElement>('button, [role="tab"]')]
      .find((b) => b.textContent?.trim() === m.minesweeper_tab_stats())
      ?.click();
    await settle();
    expect(api.stats).toHaveBeenCalledOnce();
    const stats = document.querySelector('[data-testid="games-stats"]')?.textContent ?? '';
    expect(stats).toContain('Parties classées');
    // No win rate on the screen (owner, 2026-12-26): one more lost game would lower it.
    expect(stats).not.toContain('60 %');
    expect(document.querySelector('[data-testid="games-ranking"]')).toBeNull();
  });

  it('makes the name area of every row a link to the player profile, and leaves the replay a separate control', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    const links = [
      ...document.querySelectorAll<HTMLAnchorElement>('[data-testid="games-player-link"]'),
    ];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      expect.stringContaining('/games/player/u1'),
      expect.stringContaining('/games/player/u2'),
    ]);
    // The link holds the rank, the name and the date, and no button nests in it.
    expect(links[0].textContent).toContain('Player 1');
    expect(links[0].textContent).toContain('#1');
    expect(links[0].querySelector('button, a')).toBeNull();
    const replay = document.querySelector<HTMLElement>(`a[href*="/games/replay/s1"]`);
    expect(replay).not.toBeNull();
    expect(links[0].contains(replay)).toBe(false);
  });

  it('draws a deleted account as plain text, never a dead link', async () => {
    const { noteAbsentUser } = await import('$lib/utils/users/absentUsers');
    noteAbsentUser('u2');
    component = mount(Page, { target: document.body });
    await settle();
    expect(document.querySelectorAll('[data-testid="games-player-link"]')).toHaveLength(1);
    expect(document.body.textContent).toContain('Player 2');
  });
});

describe('the Games page header on a narrow screen (production audit D5)', () => {
  it('never cuts the title: no truncation, and the buttons stack under it before sm', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    const title = [...document.querySelectorAll('h2')].find(
      (h) => h.textContent?.trim() === 'Démineur'
    )!;
    expect(title).toBeTruthy();
    expect(title.className).not.toContain('truncate');
    const card = title.closest('section')!;
    expect(card.className).toContain('flex-col');
    expect(card.className).toContain('sm:flex-row');
  });
});
