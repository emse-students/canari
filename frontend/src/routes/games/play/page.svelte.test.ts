// @vitest-environment happy-dom
/**
 * THE GAME ROUTE ASKS THE MODE (owner, 2026-11-28: "when I press Jouer, the ranked / unranked modal does not
 * appear"). The modal used to open only at the very first game on a device, so any player with a trace of
 * history pressed "Jouer" and landed on the board with a mode chosen for them. Arriving at `/games/play` IS
 * launching a game: the modal opens, whatever the device holds, on the stored mode.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

vi.mock('$lib/minesweeper/api', () => ({
  resendOwedDeclares: vi.fn().mockResolvedValue([]),
  startMinesweeperChallenge: vi.fn(),
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn().mockResolvedValue(undefined),
  formatDurationMs: (ms: number) => `${ms}ms`,
  MinesweeperBannedError: class extends Error {},
  MinesweeperUpdateRequiredError: class extends Error {},
}));

import Page from './+page.svelte';

afterAll(adoptTransitionAnimations());

let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  if (app) unmount(app, { outro: false });
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function open() {
  app = mount(Page, { target: document.body });
  flushSync();
  await tick();
}

const modal = () => document.querySelector<HTMLElement>('[data-testid="mode-modal"]');

describe('/games/play', () => {
  it('asks ranked or training on a device that has never played', async () => {
    await open();
    expect(modal()).not.toBeNull();
  });

  it('has a visually hidden h1 naming the page', async () => {
    await open();
    const h1 = document.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0].classList.contains('sr-only')).toBe(true);
    expect(h1[0].textContent?.trim()).not.toBe('');
  });

  it('Escape follows the Back link once the mode question is out of the way', async () => {
    await open();
    const link = document.querySelector<HTMLAnchorElement>('[data-back-link]')!;
    const clicked = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener('click', clicked);
    // The mode modal owns Escape while it is open: the page does not also leave.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(clicked).not.toHaveBeenCalled();
    // Pick a mode: the question is out of the way, the page answers Escape.
    document.querySelector<HTMLElement>('[data-testid="mode-play"]')!.click();
    flushSync();
    await vi.waitFor(() => expect(modal()).toBeNull());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('asks it again for a returning player, a stored mode and a level included, on the stored mode', async () => {
    localStorage.setItem('canari.minesweeper.unranked', '0');
    localStorage.setItem('canari.minesweeper.level', 'expert');
    await open();
    expect(modal()).not.toBeNull();
    expect(
      modal()!.querySelector('[data-mode][aria-checked="true"]')?.getAttribute('data-mode')
    ).toBe('ranked');
  });
});
