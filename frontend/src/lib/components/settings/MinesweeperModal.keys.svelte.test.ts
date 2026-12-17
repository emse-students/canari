// @vitest-environment happy-dom
/**
 * THE KEYS (owner, 2026-12-17): A digs and Z flags the cell under the mouse, whatever the short press does, through
 * the actions the clicks run. Nothing acts with no mouse over a cell, with a touch pointer last, or under the settings panel.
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

/** A real mouse over cell `i` (null: over nothing); the cell is resolved at key time. */
const hover = (i: number | null, pointerType = 'mouse') => {
  window.dispatchEvent(
    new PointerEvent('pointermove', { pointerType, clientX: 5, clientY: 6, bubbles: true })
  );
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(i === null ? null : cellEl(i));
};
const press = async (key: string, init: KeyboardEventInit = {}) => {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  );
  for (let i = 0; i < 4; i++) {
    await flushMacrotask();
    flushSync();
  }
};

describe('the keys of the game', () => {
  it('Z flags and A digs the cell under the mouse, in dig mode and in flag mode', async () => {
    for (const flagPrimary of ['0', '1']) {
      localStorage.setItem('canari.minesweeper.flagPrimary', flagPrimary);
      const target = await startedGame();
      hover(target);
      await press('z');
      expect(hasFlag(target), `flag, flagPrimary=${flagPrimary}`).toBe(true);
      await press('z');
      expect(hasFlag(target), `unflag, flagPrimary=${flagPrimary}`).toBe(false);
      await press('A');
      expect(isRevealed(target), `dig, flagPrimary=${flagPrimary}`).toBe(true);
      while (mounted.length) mounted.pop()!();
      document.body.innerHTML = '';
      vi.restoreAllMocks();
      vi.spyOn(console, 'debug').mockImplementation(() => {});
    }
  });

  it('the first key of a game digs, even Z, as a right click does', async () => {
    localStorage.setItem('canari.minesweeper.unranked', '1');
    const app = mount(MinesweeperModal, { target: document.body });
    mounted.push(() => unmount(app, { outro: false }));
    flushSync();
    await tick();
    hover(0);
    await press('z');
    expect(isRevealed(0)).toBe(true);
  });

  it('does nothing with no mouse over a cell, a touch pointer last, a repeat or a shortcut', async () => {
    const target = await startedGame();
    hover(null);
    await press('z');
    hover(target, 'touch');
    await press('z');
    hover(target);
    await press('z', { repeat: true });
    await press('z', { ctrlKey: true });
    expect(hasFlag(target)).toBe(false);
    expect(isRevealed(target)).toBe(false);
  });

  it('does nothing under the settings panel, which names the keys for a mouse', async () => {
    const target = await startedGame();
    document.querySelector<HTMLElement>('[aria-label="Réglages"]')!.click();
    flushSync();
    await tick();
    expect(document.querySelector('[data-testid="minesweeper-keys-hint"]')?.textContent).toContain(
      'A creuse, Z pose un drapeau'
    );
    hover(target);
    await press('z');
    expect(hasFlag(target)).toBe(false);
  });
});
