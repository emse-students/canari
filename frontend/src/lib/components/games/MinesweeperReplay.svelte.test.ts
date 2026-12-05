// @vitest-environment happy-dom
/**
 * THE MODERATOR'S REPLAY VIEWER (owner, 2026-11-17). Pinned: it says what it is doing while the game
 * loads, tells "none was kept" (a 404) from a failure, shows the board after the move the scrubber is
 * on, and starts over from the end rather than sitting still. The board itself is `replay.test.ts`'s.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const api = vi.hoisted(() => ({ fetchReplay: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMinesweeperReplay: api.fetchReplay,
  formatDurationMs: (ms: number) => `${ms}ms`,
}));

import MinesweeperReplay from './MinesweeperReplay.svelte';

afterAll(adoptTransitionAnimations());

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  api.fetchReplay.mockReset();
});

/** A small generator-1 game: dig the middle, flag a corner, take the flag off, dig again. */
const GAME = {
  scoreId: 's1',
  userId: 'alice',
  displayName: 'Alice',
  durationMs: 3000,
  verifiedAt: '2026-11-17T10:00:00Z',
  seed: 'abc',
  generatorVersion: 1 as const,
  config: { width: 8, height: 8, mineCount: 6 },
  moves: [
    { type: 'reveal' as const, x: 4, y: 4, t: 0 },
    { type: 'flag' as const, x: 0, y: 0, t: 1000 },
    { type: 'flag' as const, x: 0, y: 0, t: 2000 },
    { type: 'reveal' as const, x: 4, y: 4, t: 3000 },
  ],
};

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
};
async function open() {
  const app = mount(MinesweeperReplay, {
    target: document.body,
    props: { scoreId: 's1' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  await settle();
}
const text = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim();
const scrub = (ms: number) => {
  const range = document.querySelector<HTMLInputElement>('input[type="range"]')!;
  range.value = String(ms);
  range.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
};
const flagged = () => document.querySelector('[data-cell="0"] svg') !== null;

describe('MinesweeperReplay', () => {
  it('says it is loading, then shows the game: its length, generator and moves', async () => {
    api.fetchReplay.mockReturnValue(new Promise(() => {}));
    await open();
    expect(document.body.textContent).toContain('Chargement de la partie');

    api.fetchReplay.mockResolvedValue(GAME);
    document.body.innerHTML = '';
    await open();
    expect(api.fetchReplay).toHaveBeenCalledWith('s1');
    expect(text('replay-summary')).toBe('3000ms - générateur 1 - 4 coups');
    expect(text('replay-count')).toBe('Coup 0 / 4');
    expect(document.querySelectorAll('[data-cell]')).toHaveLength(64);
  });

  it('tells a moderator a game the server did not see begin, and says nothing otherwise', async () => {
    api.fetchReplay.mockResolvedValue({ ...GAME, witnessed: false });
    await open();
    expect(document.querySelector('[data-testid="replay-unwitnessed"]')?.textContent).toContain(
      "n'a pas vu"
    );

    for (const witnessed of [true, null, undefined]) {
      document.body.innerHTML = '';
      api.fetchReplay.mockResolvedValue({ ...GAME, witnessed });
      await open();
      expect(document.querySelector('[data-testid="replay-unwitnessed"]')).toBeNull();
    }
  });

  it('shows the board after the move the scrubber is on, forwards and backwards', async () => {
    api.fetchReplay.mockResolvedValue(GAME);
    await open();
    scrub(1500);
    expect(text('replay-count')).toBe('Coup 2 / 4');
    expect(flagged()).toBe(true);
    expect(text('replay-last')).toContain('Drapeau en 1,1 à 1000ms');
    scrub(2500);
    expect(text('replay-count')).toBe('Coup 3 / 4');
    expect(flagged()).toBe(false);
    scrub(500);
    expect(text('replay-count')).toBe('Coup 1 / 4');
    scrub(0);
    expect(text('replay-count')).toBe('Coup 1 / 4');
  });

  it('restarts to the first move with the restart button', async () => {
    api.fetchReplay.mockResolvedValue(GAME);
    await open();
    scrub(3000);
    expect(text('replay-count')).toBe('Coup 4 / 4');
    document.querySelector<HTMLButtonElement>('button[aria-label="Revenir au début"]')!.click();
    flushSync();
    expect(text('replay-clock')).toBe('0ms');
    expect(text('replay-count')).toBe('Coup 1 / 4');
  });

  it('says the game is not available for a 404 (removed, hidden, or never recorded), as an answer and not as a failure', async () => {
    api.fetchReplay.mockRejectedValue(new ApiRefusalError(404, null, 'not found'));
    await open();
    expect(document.body.textContent).toContain("Cette partie n'est pas disponible");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('says it could not load for any other failure', async () => {
    api.fetchReplay.mockRejectedValue(new Error('network'));
    await open();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Impossible de charger la partie'
    );
  });

  it("follows the device's animation setting, as the game does", async () => {
    localStorage.setItem(
      'canari.minesweeper.settings',
      JSON.stringify({ doubleTapZoom: true, longPressMs: 350, haptics: false, animations: 'off' })
    );
    api.fetchReplay.mockResolvedValue(GAME);
    await open();
    expect(document.querySelector('[data-testid="replay-root"]')?.getAttribute('style')).toContain(
      '--ms-anim: 0'
    );
    localStorage.clear();
  });

  describe('zooming and panning the board as a spectator', () => {
    const sizes = { width: 400, height: 600 };
    const proto = HTMLElement.prototype;
    const originals = ['clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight'].map(
      (key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const
    );
    let observed: (() => void) | null = null;
    beforeEach(() => {
      // The stage is 400 x 600; the board layer is 8 cells of 28 px plus gaps: 231 px square.
      const dims: Record<string, () => number> = {
        clientWidth: () => sizes.width,
        clientHeight: () => sizes.height,
        offsetWidth: () => 231,
        offsetHeight: () => 231,
      };
      for (const [key, get] of Object.entries(dims))
        Object.defineProperty(proto, key, { configurable: true, get });
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            observed = cb;
          }
          observe() {}
          disconnect() {}
        }
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      observed = null;
      for (const [key, desc] of originals) {
        if (desc) Object.defineProperty(proto, key, desc);
        else delete (proto as unknown as Record<string, unknown>)[key];
      }
    });

    const layer = () =>
      document.querySelector<HTMLElement>('[data-testid="replay-stage"] > div') as HTMLElement;
    const stage = () => document.querySelector<HTMLElement>('[data-testid="replay-stage"]')!;
    /** A wheel event at a point (happy-dom's WheelEvent ignores the coordinates of its init). */
    const wheel = (deltaY: number, x = 200, y = 200) => {
      const e = new WheelEvent('wheel', { deltaY, cancelable: true });
      Object.defineProperties(e, { clientX: { value: x }, clientY: { value: y } });
      stage().dispatchEvent(e);
    };
    const scaleOf = () => Number(/scale\(([\d.]+)\)/.exec(layer().style.transform)?.[1]);

    it('draws the board at the game cell size, inside a transformed layer, and fits it to the stage', async () => {
      api.fetchReplay.mockResolvedValue(GAME);
      await open();
      observed?.();
      flushSync();
      const board = document.querySelector<HTMLElement>('[data-testid="replay-board"]')!;
      expect(board.className).toContain('[--ms-cell:1.75rem]');
      // Fitted: the 231 px board fills the 400 px wide stage, less the 8 px insets (scale (400-16)/231).
      expect(scaleOf()).toBeCloseTo(384 / 231, 2);
    });

    it('refits when the stage changes (a rotation) while the view is still the automatic fit', async () => {
      api.fetchReplay.mockResolvedValue(GAME);
      await open();
      observed?.();
      flushSync();
      const portrait = scaleOf();
      sizes.width = 800;
      sizes.height = 300;
      observed?.();
      flushSync();
      // Landscape: the height (300 - 16) now limits the 231 px board.
      expect(scaleOf()).toBeCloseTo(284 / 231, 2);
      expect(scaleOf()).not.toBeCloseTo(portrait, 2);
      sizes.width = 400;
      sizes.height = 600;
    });

    it('zooms with the wheel around the pointer, and never past the game bounds', async () => {
      api.fetchReplay.mockResolvedValue(GAME);
      await open();
      observed?.();
      flushSync();
      const fit = scaleOf();
      wheel(-200, 100, 100);
      flushSync();
      expect(scaleOf()).toBeGreaterThan(fit);
      for (let i = 0; i < 40; i++) wheel(-400, 100, 100);
      flushSync();
      expect(scaleOf()).toBe(3);
    });

    it('pans with a drag, and no input plays a move: the clock, the count and the cells stay as they were', async () => {
      api.fetchReplay.mockResolvedValue(GAME);
      await open();
      observed?.();
      flushSync();
      scrub(1500);
      const before = document.querySelector('[data-testid="replay-board"]')!.innerHTML;
      wheel(-300);
      flushSync();
      const moved = layer().style.transform;
      const pointer = (type: string, x: number, y: number) =>
        stage().dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            pointerType: 'mouse',
            clientX: x,
            clientY: y,
            button: 0,
            bubbles: true,
          })
        );
      // A drag over a cell, a click on a cell, and a right click: none of them reaches the engine.
      stage().setPointerCapture = () => {};
      pointer('pointerdown', 200, 200);
      pointer('pointermove', 150, 120);
      pointer('pointerup', 150, 120);
      flushSync();
      expect(layer().style.transform).not.toBe(moved);
      document.querySelector<HTMLElement>('[data-cell="1"]')!.click();
      document
        .querySelector<HTMLElement>('[data-cell="2"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      flushSync();
      expect(text('replay-count')).toBe('Coup 2 / 4');
      expect(document.querySelector('[data-testid="replay-board"]')!.innerHTML).toBe(before);
    });
  });
});
