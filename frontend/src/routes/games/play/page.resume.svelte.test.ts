// @vitest-environment happy-dom
/**
 * A GAME IN PROGRESS SURVIVES A WHITE SCREEN (owner, Android 1.12.3, 2026-12-25): the page resumes the board that
 * was saved, in place of asking the mode, and a render error shows a reload instead of a blank page.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { createBoard, revealCell } from '$lib/minesweeper/game';
import { saveInProgress, snapshotGame, loadInProgress } from '$lib/minesweeper/inProgress';

vi.mock('$lib/minesweeper/api', () => ({
  resendOwedDeclares: vi.fn().mockResolvedValue([]),
  startMinesweeperChallenge: vi.fn(),
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn().mockResolvedValue(undefined),
  formatDurationMs: (ms: number) => `${ms}ms`,
  MinesweeperBannedError: class extends Error {},
  MinesweeperUpdateRequiredError: class extends Error {},
}));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<object>()),
  currentUserId: () => 'user-a',
}));

import Page from './+page.svelte';

afterAll(adoptTransitionAnimations());

let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  if (app) unmount(app, { outro: false });
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function saveGame() {
  const board = createBoard({ width: 9, height: 9, mineCount: 10 }, null, 1);
  revealCell(board, 4, 4);
  saveInProgress(
    'user-a',
    snapshotGame(board, {
      moves: [{ type: 'reveal', x: 4, y: 4, t: 0 }],
      challengeId: null,
      challengeUntil: null,
      rankedMode: false,
      startedAtMs: Date.now() - 3000,
      nowMs: Date.now(),
    })
  );
  return board;
}

describe('/games/play resume', () => {
  it('puts the saved board back instead of asking the mode', async () => {
    const board = saveGame();
    app = mount(Page, { target: document.body });
    flushSync();
    await tick();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="mode-modal"]')).toBeNull());
    expect(document.querySelectorAll('[data-cell]')).toHaveLength(81);
    // The game is still in progress, so the record is still kept after the resume.
    expect(loadInProgress('user-a', Date.now())).not.toBeNull();
    expect(board.revealedCount).toBeGreaterThan(0);
  });

  it('survives leaving the page (Back, the gesture) and coming back, a move later included', async () => {
    const saved = saveGame();
    app = mount(Page, { target: document.body });
    flushSync();
    await tick();
    // A move on the resumed board is written at once.
    const safe = saved.cells.findIndex((c) => c.state === 'hidden' && !c.mine);
    const hidden = document.querySelector<HTMLElement>(`[data-cell="${safe}"]`)!;
    hidden.click();
    flushSync();
    await tick();
    const kept = loadInProgress('user-a', Date.now());
    expect(kept?.moves.length).toBe(2);
    const movesBefore = kept!.moves.length;
    // Leave: the page is destroyed, the record stays.
    unmount(app, { outro: false });
    app = null;
    document.body.innerHTML = '';
    expect(loadInProgress('user-a', Date.now())?.moves.length).toBe(movesBefore);
    // Come back: the same game, no mode question.
    app = mount(Page, { target: document.body });
    flushSync();
    await tick();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="mode-modal"]')).toBeNull());
    expect(document.querySelectorAll('[data-cell]')).toHaveLength(81);
    expect(loadInProgress('user-a', Date.now())?.moves.length).toBe(movesBefore);
  });

  it('asks the mode when nothing was saved', async () => {
    app = mount(Page, { target: document.body });
    flushSync();
    await tick();
    expect(document.querySelector('[data-testid="mode-modal"]')).not.toBeNull();
  });
});
