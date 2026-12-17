// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FLAG_PRIMARY_STORAGE_KEY,
  cellKeyAction,
  cellKeyTarget,
  createPointerTrail,
  loadFlagPrimary,
  saveFlagPrimary,
} from './controls';

describe('the stored gestures', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('is unknown until the player chooses, so the tutorial can ask', () => {
    expect(loadFlagPrimary()).toBeNull();
  });

  it('keeps the choice under the key the game reads', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    saveFlagPrimary(true);
    expect(localStorage.getItem(FLAG_PRIMARY_STORAGE_KEY)).toBe('1');
    expect(loadFlagPrimary()).toBe(true);
    saveFlagPrimary(false);
    expect(loadFlagPrimary()).toBe(false);
  });

  it('treats an unreadable value as no choice', () => {
    localStorage.setItem(FLAG_PRIMARY_STORAGE_KEY, 'maybe');
    expect(loadFlagPrimary()).toBeNull();
  });
});

describe('the keys A and Z', () => {
  const key = (k: string, init: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });

  it('reads the letter on the keycap, in either case', () => {
    expect(cellKeyAction(key('a'))).toBe('dig');
    expect(cellKeyAction(key('A'))).toBe('dig');
    expect(cellKeyAction(key('z'))).toBe('flag');
    expect(cellKeyAction(key('Z'))).toBe('flag');
    expect(cellKeyAction(key('x'))).toBeNull();
    // `code` is the physical key: on AZERTY the key at KeyQ prints A, and A is what counts.
    expect(cellKeyAction(key('a', { code: 'KeyQ' }))).toBe('dig');
  });

  it('ignores a repeat, a shortcut and an event another handler took', () => {
    expect(cellKeyAction(key('a', { repeat: true }))).toBeNull();
    expect(cellKeyAction(key('a', { ctrlKey: true }))).toBeNull();
    expect(cellKeyAction(key('a', { altKey: true }))).toBeNull();
    expect(cellKeyAction(key('a', { metaKey: true }))).toBeNull();
    const taken = key('a');
    taken.preventDefault();
    expect(cellKeyAction(taken)).toBeNull();
  });

  it('ignores a key typed in a text field', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const input = document.createElement('input');
    document.body.append(input);
    const e = key('a');
    input.dispatchEvent(e);
    Object.defineProperty(e, 'target', { value: input });
    expect(cellKeyAction(e)).toBeNull();
    input.remove();
  });

  describe('the cell under the mouse', () => {
    const move = (trail: ReturnType<typeof createPointerTrail>, pointerType: string) =>
      trail.note(new PointerEvent('pointermove', { pointerType, clientX: 7, clientY: 9 }));
    const grid = () => {
      const g = document.createElement('div');
      const c = document.createElement('button');
      c.dataset.cell = '12';
      g.append(c);
      document.body.append(g);
      return { g, c };
    };
    afterEach(() => (document.body.innerHTML = ''));

    it('is resolved at key time from the last mouse position, inside the grid', () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const { g, c } = grid();
      const trail = createPointerTrail();
      const at = vi.spyOn(document, 'elementFromPoint').mockReturnValue(c);
      move(trail, 'mouse');
      expect(trail.cellUnder(g)).toBe(12);
      expect(at).toHaveBeenCalledWith(7, 9);
      // The mouse did not move but the board did: the answer follows the DOM now.
      at.mockReturnValue(null);
      expect(trail.cellUnder(g)).toBeNull();
      // A cell of another grid is not this grid's.
      at.mockReturnValue(c);
      expect(trail.cellUnder(document.createElement('div'))).toBeNull();
    });

    it('is nothing before any pointer, or when a touch was the last', () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const { g, c } = grid();
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(c);
      const trail = createPointerTrail();
      expect(trail.cellUnder(g)).toBeNull();
      move(trail, 'mouse');
      move(trail, 'touch');
      expect(trail.cellUnder(g)).toBeNull();
    });

    it('is nothing once the mouse left the window, until it comes back', () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const { g, c } = grid();
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(c);
      const trail = createPointerTrail();
      const stop = trail.attach();
      const over = () =>
        window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse' }));
      over();
      expect(trail.cellUnder(g)).toBe(12);
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      expect(trail.cellUnder(g)).toBeNull();
      over();
      expect(trail.cellUnder(g)).toBe(12);
      stop();
    });

    it('cellKeyTarget pairs the action with the cell, or is null', () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const { g, c } = grid();
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(c);
      const trail = createPointerTrail();
      move(trail, 'mouse');
      expect(cellKeyTarget(key('z'), trail, g)).toEqual({ action: 'flag', index: 12 });
      expect(cellKeyTarget(key('q'), trail, g)).toBeNull();
    });
  });
});
