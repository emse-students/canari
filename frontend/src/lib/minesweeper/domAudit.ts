/**
 * A BOARD THAT SOMETHING ELSE DREW ON (owner, 2026-12-07). A cheater can lay an overlay of the safe cells on the
 * board, or recolour the cells, from a userscript or an extension. The game draws exactly one button per cell, with
 * only the attributes it sets, inside one grid; anything else in that subtree is not the game's.
 *
 * It is an EVIDENCE, never a verdict: browser extensions (translation, dark mode, correctors) also touch pages, so
 * a trace here never loses a game. It is sent with the win and a moderator reads it beside the replay
 * (`dom_tampered`, `minesweeper.review.ts`). The client's code is the cheater's to read, so a cheater who patches
 * it passes, and an overlay drawn outside the page (a second window, a phone) is out of reach by nature.
 */

/** The attributes the game itself sets on a cell. */
const OWN_CELL_ATTRIBUTES = new Set(['class', 'data-hint', 'aria-label', 'data-cell', 'type']);

/** Digs between two audits: one pass is O(cells), so not every dig. */
export const AUDIT_EVERY_DIGS = 10;

/** One mutation reduced to what the rule needs, so it is pure and a test needs no observer. */
export interface MutationFact {
  kind: 'added' | 'attribute';
  /** For `added`: the node is an element with no `data-cell` of its own and not inside a cell. */
  foreignElement?: boolean;
  /** For `attribute`: the target is a cell, and the attribute's name. */
  onCell?: boolean;
  attribute?: string;
}

/** Whether one mutation is not the game's own redraw. */
export function isForeignMutation(f: MutationFact): boolean {
  if (f.kind === 'added') return f.foreignElement === true;
  return f.onCell === true && !OWN_CELL_ATTRIBUTES.has(f.attribute ?? '');
}

function factOf(r: MutationRecord): MutationFact[] {
  if (r.type === 'attributes') {
    const t = r.target as Element;
    return [
      { kind: 'attribute', onCell: t.hasAttribute('data-cell'), attribute: r.attributeName ?? '' },
    ];
  }
  return [...r.addedNodes]
    .filter((n): n is Element => n.nodeType === 1)
    .map((el) => ({
      kind: 'added' as const,
      foreignElement: !el.hasAttribute('data-cell') && el.closest('[data-cell]') === null,
    }));
}

/**
 * Watches the layer that holds the grid for anything the game did not draw, and calls `onTamper` once per trace.
 * Returns the stop function. A browser without `MutationObserver` watches nothing.
 */
export function watchDom(layer: Element | null, onTamper: () => void): () => void {
  if (!layer || typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver((records) => {
    if (records.some((r) => factOf(r).some(isForeignMutation))) onTamper();
  });
  observer.observe(layer, {
    childList: true,
    subtree: true,
    attributes: true,
  });
  return () => observer.disconnect();
}

/**
 * The state of the board as it is NOW: exactly one `data-cell` button per cell in order, no inline style, at most
 * one element inside a cell (its icon), nothing else in the layer, and the topmost element over the middle of a few
 * cells is that cell. True when something is off.
 */
export function boardTampered(layer: Element | null, grid: Element | null, cells: number): boolean {
  if (!layer || !grid) return false;
  if (layer.children.length !== 1 || layer.children[0] !== grid) return true;
  if (grid.children.length !== cells) return true;
  for (let i = 0; i < cells; i++) {
    const cell = grid.children[i];
    if (cell.getAttribute('data-cell') !== String(i)) return true;
    if (cell.hasAttribute('style') || cell.children.length > 1) return true;
  }
  if (typeof document.elementsFromPoint !== 'function') return false;
  for (const i of [0, cells >> 1, cells - 1]) {
    const cell = grid.children[i] as HTMLElement | undefined;
    const r = cell?.getBoundingClientRect();
    if (!cell || !r || r.width === 0) continue;
    const top = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)[0];
    // Off screen (scrolled or zoomed out of view), the point hits the page, not the board: that says nothing.
    if (top && layer.contains(top) && top.closest('[data-cell]') !== cell) return true;
  }
  return false;
}
