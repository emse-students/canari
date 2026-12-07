// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { boardTampered, isForeignMutation, watchDom } from './domAudit';

/** A layer holding one grid of `n` cells, built the way the game draws them. */
function board(n: number) {
  const layer = document.createElement('div');
  const grid = document.createElement('div');
  for (let i = 0; i < n; i++) {
    const b = document.createElement('button');
    b.setAttribute('data-cell', String(i));
    grid.appendChild(b);
  }
  layer.appendChild(grid);
  document.body.appendChild(layer);
  return { layer, grid };
}

describe('the rule on one mutation', () => {
  it("lets the game's own redraw through", () => {
    expect(isForeignMutation({ kind: 'attribute', onCell: true, attribute: 'class' })).toBe(false);
    expect(isForeignMutation({ kind: 'attribute', onCell: true, attribute: 'aria-label' })).toBe(
      false
    );
    expect(isForeignMutation({ kind: 'added', foreignElement: false })).toBe(false);
  });
  it('accuses an inline style on a cell, or an element the game did not add', () => {
    expect(isForeignMutation({ kind: 'attribute', onCell: true, attribute: 'style' })).toBe(true);
    expect(isForeignMutation({ kind: 'added', foreignElement: true })).toBe(true);
  });
  it('never accuses an attribute of something that is not a cell', () => {
    expect(isForeignMutation({ kind: 'attribute', onCell: false, attribute: 'style' })).toBe(false);
  });
});

describe('the board as it is now', () => {
  it('is clean when it holds one button per cell, in order', () => {
    const { layer, grid } = board(6);
    expect(boardTampered(layer, grid, 6)).toBe(false);
  });
  it('is tampered by an extra element in the layer, a missing cell, a style or a child', () => {
    let { layer, grid } = board(6);
    layer.appendChild(document.createElement('div'));
    expect(boardTampered(layer, grid, 6)).toBe(true);

    ({ layer, grid } = board(6));
    grid.removeChild(grid.children[2]);
    expect(boardTampered(layer, grid, 6)).toBe(true);

    ({ layer, grid } = board(6));
    grid.children[1].setAttribute('style', 'background: lime');
    expect(boardTampered(layer, grid, 6)).toBe(true);

    ({ layer, grid } = board(6));
    grid.children[1].append(document.createElement('i'), document.createElement('i'));
    expect(boardTampered(layer, grid, 6)).toBe(true);
  });
  it('says nothing when there is no board yet', () => {
    expect(boardTampered(null, null, 6)).toBe(false);
  });
});

describe('watching the layer', () => {
  it('reports an element dropped on the board, and not a cell redrawn', async () => {
    const { layer, grid } = board(4);
    let traces = 0;
    const stop = watchDom(layer, () => traces++);
    grid.children[0].setAttribute('class', 'ms-hidden');
    await Promise.resolve();
    expect(traces).toBe(0);
    layer.appendChild(document.createElement('canvas'));
    await new Promise((r) => setTimeout(r, 0));
    expect(traces).toBe(1);
    stop();
  });
});
