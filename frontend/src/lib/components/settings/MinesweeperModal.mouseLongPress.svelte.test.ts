// @vitest-environment happy-dom
/**
 * THE MOUSE LONG PRESS (owner, 2026-12-08). A left button held on a cell for the player's delay runs the
 * secondary action once (the opposite of the dig/flag mode), the click that ends it is swallowed, a drag
 * cancels it, and the right-click is what it was.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

vi.mock('$lib/minesweeper/trust', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/minesweeper/trust')>()),
  isTrustedEvent: () => true,
}));
vi.mock('$lib/minesweeper/api', () => ({
  resendOwedDeclares: vi.fn().mockResolvedValue([]),
  startMinesweeperChallenge: vi.fn().mockRejectedValue(new Error('no server in this test')),
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn().mockResolvedValue(undefined),
  formatDurationMs: (ms: number) => `${ms}ms`,
  MinesweeperBannedError: class extends Error {},
  MinesweeperUpdateRequiredError: class extends Error {},
}));

import MinesweeperModal from './MinesweeperModal.svelte';
import { flushMacrotask } from '../../../test/flush';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

afterAll(adoptTransitionAnimations());

const mounted: (() => void)[] = [];
beforeEach(() => {
  localStorage.clear();
  setCurrentUserId('alice');
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const cellEl = (i: number) => document.querySelector<HTMLElement>(`[data-cell="${i}"]`)!;
const hasFlag = (i: number) => cellEl(i).querySelector('svg') !== null;
const isRevealed = (i: number) => !cellEl(i).className.includes('ms-hidden');

/** Opens an unranked game and digs cell 0, so mines are placed; returns a still-hidden cell. */
async function startedGame(): Promise<number> {
  localStorage.setItem('canari.minesweeper.unranked', '1');
  const app = mount(MinesweeperModal, { target: document.body });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  await tick();
  cellEl(0).click();
  for (let i = 0; i < 8; i++) {
    await flushMacrotask();
    flushSync();
  }
  return [...document.querySelectorAll<HTMLElement>('[data-cell]')].findIndex(
    (c) =>
      !c.querySelector('svg') && c.textContent?.trim() === '' && c.className.includes('ms-hidden')
  );
}

const pointer = (
  type: string,
  i: number,
  init: { pointerType?: string; x?: number; button?: number } = {}
) =>
  cellEl(i).dispatchEvent(
    new PointerEvent(type, {
      pointerType: init.pointerType ?? 'mouse',
      pointerId: 1,
      clientX: init.x ?? 100,
      clientY: 100,
      button: init.button ?? 0,
      bubbles: true,
    })
  );

describe('a long left-click with the mouse', () => {
  it('flags in dig mode after the delay, once, and swallows the click that ends it', async () => {
    const target = await startedGame();
    expect(target).toBeGreaterThan(0);
    vi.useFakeTimers();
    pointer('pointerdown', target);
    vi.advanceTimersByTime(349);
    flushSync();
    expect(hasFlag(target)).toBe(false);
    vi.advanceTimersByTime(2);
    flushSync();
    expect(hasFlag(target)).toBe(true);
    pointer('pointerup', target);
    cellEl(target).click();
    flushSync();
    // The swallowed click did not run the primary action: the flag is still there, not toggled or dug.
    expect(hasFlag(target)).toBe(true);
    expect(isRevealed(target)).toBe(false);
  });

  it('a pen counts as a mouse', async () => {
    const target = await startedGame();
    vi.useFakeTimers();
    pointer('pointerdown', target, { pointerType: 'pen' });
    vi.advanceTimersByTime(400);
    flushSync();
    expect(hasFlag(target)).toBe(true);
  });

  it('a short click digs: the cell opens and no hold fires afterwards', async () => {
    const target = await startedGame();
    pointer('pointerdown', target);
    pointer('pointerup', target);
    cellEl(target).click();
    for (let i = 0; i < 4; i++) {
      await flushMacrotask();
      flushSync();
    }
    expect(isRevealed(target)).toBe(true);
  });

  it('a press that leaves the grid before the delay places no flag', async () => {
    const target = await startedGame();
    vi.useFakeTimers();
    pointer('pointerdown', target);
    vi.advanceTimersByTime(100);
    pointer('pointerleave', target);
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(hasFlag(target)).toBe(false);
  });

  it('a drag cancels the hold', async () => {
    const target = await startedGame();
    Element.prototype.setPointerCapture = () => {};
    vi.useFakeTimers();
    pointer('pointerdown', target);
    pointer('pointermove', target, { x: 160 });
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(hasFlag(target)).toBe(false);
  });

  it('a hold released off the grid does not swallow the next right-click', async () => {
    const target = await startedGame();
    vi.useFakeTimers();
    pointer('pointerdown', target);
    vi.advanceTimersByTime(400);
    pointer('pointerup', target);
    flushSync();
    expect(hasFlag(target)).toBe(true);
    // No click followed (released elsewhere); the next press must start clean.
    pointer('pointerdown', target, { button: 2 });
    cellEl(target).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
    flushSync();
    expect(hasFlag(target)).toBe(false);
  });
});

describe('the right-click is unchanged', () => {
  it('flags in dig mode', async () => {
    const target = await startedGame();
    cellEl(target).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
    flushSync();
    expect(hasFlag(target)).toBe(true);
  });
});
