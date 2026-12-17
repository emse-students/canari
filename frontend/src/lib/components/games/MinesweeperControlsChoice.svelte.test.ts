// @vitest-environment happy-dom
/** The first choice of gestures names the two keys for a mouse or a touchpad, never for a finger (owner, 2026-12-17). */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperControlsChoice from './MinesweeperControlsChoice.svelte';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const open = (touch: boolean) => {
  const app = mount(MinesweeperControlsChoice, {
    target: document.body,
    props: { touch, onChoose: () => {} },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
};

describe('the keys line', () => {
  it('is shown with a mouse, in the game words', () => {
    open(false);
    expect(document.querySelector('[data-testid="controls-keys"]')?.textContent).toBe(
      'Au clavier : A creuse, Z pose un drapeau, sur la case sous la souris.'
    );
  });

  it('is not shown on a touch device', () => {
    open(true);
    expect(document.querySelector('[data-testid="controls-keys"]')).toBeNull();
  });
});
