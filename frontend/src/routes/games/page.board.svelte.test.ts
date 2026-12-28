// @vitest-environment happy-dom
/**
 * THE RANKING OPENS FAST (owner question, 2026-12-26): the overall board is asked for at mount, in parallel with the
 * record and the promos, and a revisit draws the kept page at once. A page kept in memory is dropped by a win or a
 * moderation action, and a failed refresh says so instead of hiding behind the old page.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ board: vi.fn(), me: vi.fn(), promos: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMinesweeperLeaderboard: api.board,
  fetchMinesweeperMe: api.me,
  fetchMinesweeperPromos: api.promos,
}));
vi.mock('$lib/minesweeper/declareTraining', () => ({ declareTrainingIfMissing: vi.fn() }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u-1' }));
vi.mock('svelte/transition', () => ({
  fade: () => ({ duration: 0 }),
  fly: () => ({ duration: 0 }),
}));

import Page from './+page.svelte';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { invalidateBoards } from '$lib/minesweeper/boardCache';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}
const entry = (rank: number, name = `Player ${rank}`) => ({
  scoreId: `s${rank}`,
  rank,
  userId: `u${rank}`,
  displayName: name,
  durationMs: 60_000 + rank * 1000,
  moveCount: 80,
  verifiedAt: '2026-11-01T10:00:00Z',
});
const rows = () => [...document.querySelectorAll('[data-testid="games-ranking"] li')];

beforeEach(() => {
  vi.clearAllMocks();
  invalidateBoards('test setup');
  setCurrentUserId('u-1');
  api.me.mockResolvedValue({ personalBestMs: null, rank: null });
  api.promos.mockResolvedValue({ promos: [{ promo: 2026, players: 4 }], mine: 2026 });
  api.board.mockResolvedValue({ entries: [entry(1), entry(2)], total: 2 });
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the games page ranking speed', () => {
  it('asks for the overall board before the promos have answered', async () => {
    let releasePromos!: (v: unknown) => void;
    api.promos.mockReturnValue(new Promise((r) => (releasePromos = r)));
    component = mount(Page, { target: document.body });
    await settle();
    // The promos are still pending, and the board request is already out.
    expect(api.board).toHaveBeenCalledWith(25, 0, undefined);
    expect(rows()).toHaveLength(2);
    releasePromos({ promos: [], mine: null });
    await settle();
    expect(api.board).toHaveBeenCalledTimes(1);
  });

  it('loads the promo board once the list arrives when the promo tab was opened first', async () => {
    let releasePromos!: (v: unknown) => void;
    api.promos.mockReturnValue(new Promise((r) => (releasePromos = r)));
    component = mount(Page, { target: document.body });
    await settle();
    [...document.querySelectorAll<HTMLElement>('button, [role="tab"]')]
      .find((b) => b.textContent?.trim() === m.games_tab_promo())
      ?.click();
    await settle();
    expect(api.board).toHaveBeenCalledTimes(1);
    releasePromos({ promos: [{ promo: 2026, players: 4 }], mine: 2026 });
    await settle();
    expect(api.board).toHaveBeenLastCalledWith(25, 0, 2026);
  });

  it('draws the kept page at once on a revisit, then replaces it with the fresh answer', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    unmount(component);
    component = null;
    document.body.innerHTML = '';

    let release!: (v: unknown) => void;
    api.board.mockReturnValue(new Promise((r) => (release = r)));
    component = mount(Page, { target: document.body });
    flushSync();
    // No awaiting: the kept rows are in the very first render, before any answer.
    expect(rows()).toHaveLength(2);
    expect(document.body.textContent).toContain('Player 1');
    release({ entries: [entry(1, 'Fresh one')], total: 1 });
    await settle();
    expect(rows()).toHaveLength(1);
    expect(document.body.textContent).toContain('Fresh one');
  });

  it('keeps the shown copy and says so when the refresh fails', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    unmount(component);
    component = null;
    document.body.innerHTML = '';

    api.board.mockRejectedValue(new Error('offline'));
    component = mount(Page, { target: document.body });
    await settle();
    expect(rows()).toHaveLength(2);
    expect(document.querySelector('[data-testid="games-refresh-failed"]')).not.toBeNull();
  });

  it('does not show a page that was dropped by a win or a moderation action', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    unmount(component);
    component = null;
    document.body.innerHTML = '';

    invalidateBoards('test: own win');
    api.board.mockReturnValue(new Promise(() => {}));
    component = mount(Page, { target: document.body });
    flushSync();
    expect(rows()).toHaveLength(0);
  });

  it('does not keep an answer that was in flight when the copy was invalidated', async () => {
    let release!: (v: unknown) => void;
    api.board.mockReturnValueOnce(new Promise((r) => (release = r)));
    component = mount(Page, { target: document.body });
    await settle();
    invalidateBoards('test: win while loading');
    release({ entries: [entry(1)], total: 1 });
    await settle();
    unmount(component);
    component = null;
    document.body.innerHTML = '';

    api.board.mockReturnValue(new Promise(() => {}));
    component = mount(Page, { target: document.body });
    flushSync();
    expect(rows()).toHaveLength(0);
  });
});
