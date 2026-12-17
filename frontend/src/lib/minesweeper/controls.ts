/**
 * THE TWO GESTURES, shared by the game and the tutorial (owner, 2026-11-27: *"laisser a l'utilisateur decider
 * la premiere fois ce qu'il prefere -> synchroniser avec les parametres pour la suite du jeu"*). A short press
 * (a left click) does one action and a long press (a right click) the other; `flagPrimary` says which: false,
 * the short press digs; true, it flags. ONE storage key, so the choice made in the tutorial is the game's.
 */

export const FLAG_PRIMARY_STORAGE_KEY = 'canari.minesweeper.flagPrimary';

/** The stored choice, or null when the player never made one (the tutorial then asks). */
export function loadFlagPrimary(): boolean | null {
  if (typeof localStorage === 'undefined') return null;
  const stored = localStorage.getItem(FLAG_PRIMARY_STORAGE_KEY);
  return stored === '1' ? true : stored === '0' ? false : null;
}

export function saveFlagPrimary(flagPrimary: boolean): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(FLAG_PRIMARY_STORAGE_KEY, flagPrimary ? '1' : '0');
  console.debug('[minesweeper-controls] short press now', flagPrimary ? 'flags' : 'digs');
}

/**
 * Whether this device is played with a finger (a long press) rather than a mouse (a right click), to NAME
 * the gestures; both work everywhere.
 */
export function playedByTouch(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/**
 * THE KEYS (owner, 2026-12-17: a click on a laptop touchpad is tiresome): `A` digs and `Z` flags the cell UNDER THE
 * MOUSE POINTER, always, whatever `flagPrimary` says. The key is the letter printed on the keycap (`e.key`,
 * case-insensitive), so it is the same two keys on AZERTY and QWERTY. A key does exactly what the click on that
 * cell does: the game and the tutorial route it to the SAME action functions their clicks use.
 */
export type CellKeyAction = 'dig' | 'flag';

/** The action of a key press, or null when it is no key of the game, or must be ignored (a repeat, a shortcut, a text field). */
export function cellKeyAction(e: KeyboardEvent): CellKeyAction | null {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return null;
  const key = e.key.toLowerCase();
  if (key !== 'a' && key !== 'z') return null;
  const t = e.target;
  if (
    t instanceof HTMLElement &&
    (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
  ) {
    console.debug('[minesweeper-controls] key ignored: a text field has the focus');
    return null;
  }
  return key === 'a' ? 'dig' : 'flag';
}

/** Where the pointer last was, and what kind it was: a key acts only on a MOUSE that is over a cell. */
export interface PointerTrail {
  /** Remembers a pointer event (`pointermove` or `pointerdown`). */
  note(e: PointerEvent): void;
  /** The index (`data-cell`) of the cell under the last mouse position inside `within`, or null. Resolved now, not at the last move. */
  cellUnder(within: Element | null): number | null;
  /** Listens at the window; returns the stop function. */
  attach(): () => void;
}

/** A fresh trail. */
export function createPointerTrail(): PointerTrail {
  let last: { x: number; y: number; type: string } | null = null;
  const trail: PointerTrail = {
    note(e) {
      last = { x: e.clientX, y: e.clientY, type: e.pointerType };
    },
    cellUnder(within) {
      if (!last || last.type !== 'mouse' || !within || typeof document === 'undefined') return null;
      // At key time, so a zoom or a scroll under a still mouse is read right.
      const cell = document.elementFromPoint(last.x, last.y)?.closest<HTMLElement>('[data-cell]');
      if (!cell || !within.contains(cell)) return null;
      const index = Number(cell.dataset.cell);
      return Number.isInteger(index) ? index : null;
    },
    attach() {
      const note = (e: Event) => trail.note(e as PointerEvent);
      // A mouse gone from the window is over no cell, even when the grid touches the edge.
      const leave = () => {
        last = null;
      };
      const root = document.documentElement;
      window.addEventListener('pointermove', note, { capture: true, passive: true });
      window.addEventListener('pointerdown', note, { capture: true, passive: true });
      root.addEventListener('pointerleave', leave, { passive: true });
      return () => {
        window.removeEventListener('pointermove', note, { capture: true });
        window.removeEventListener('pointerdown', note, { capture: true });
        root.removeEventListener('pointerleave', leave);
      };
    },
  };
  return trail;
}

/**
 * The cell and the action of a key press over `within` (the grid), or null. `e.preventDefault()` is the caller's, only
 * once it acts: a key that does nothing stays the browser's.
 */
export function cellKeyTarget(
  e: KeyboardEvent,
  trail: PointerTrail,
  within: Element | null
): { action: CellKeyAction; index: number } | null {
  const action = cellKeyAction(e);
  if (action === null) return null;
  const index = trail.cellUnder(within);
  if (index === null) {
    console.debug('[minesweeper-controls] key ignored: no mouse over a cell', { action });
    return null;
  }
  return { action, index };
}
