// @vitest-environment happy-dom
/**
 * THE TRAP (owner, 2026-12-02): a ranked game judged a cheat loses on its next reveal, as an unlucky game does,
 * and nothing says why. Pinned: a burst of safe reveals no hand could make is lost, the same reveals at a human
 * pace are won, an unranked game is never watched, and the board the trap leaves has the same number of mines.
 * What the verdict is made of is `cheat.test.ts`; the trap itself is `trap.test.ts`.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { CHALLENGE, createBoard, revealCell } from '$lib/minesweeper/game';

const startChallenge = vi.hoisted(() => vi.fn());
const declare = vi.hoisted(() => vi.fn());
const resend = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
/** Whether the browser made the events of this test: the synthetic ones of a test never are, so the test says. */
const input = vi.hoisted(() => ({ trusted: true }));

vi.mock('$lib/minesweeper/trust', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/minesweeper/trust')>()),
  isTrustedEvent: () => input.trusted,
}));

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/toast.svelte')>()),
  showToast: toast,
}));
vi.mock('$lib/minesweeper/api', () => ({
  startMinesweeperChallenge: startChallenge,
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn().mockResolvedValue(undefined),
  declareMinesweeperAchievement: declare,
  resendOwedDeclares: resend,
  formatDurationMs: (ms: number) => `${ms}ms`,
  MinesweeperBannedError: class extends Error {},
  MinesweeperUpdateRequiredError: class extends Error {},
}));

vi.mock('$lib/minesweeper/trap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/minesweeper/trap')>();
  return { ...actual, springTrap: vi.fn(actual.springTrap) };
});

import { springTrap } from '$lib/minesweeper/trap';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import MinesweeperModal from './MinesweeperModal.svelte';
import { flushMacrotask } from '../../../test/flush';

afterAll(adoptTransitionAnimations());

const mounted: (() => void)[] = [];
/** The generator-1 board of the challenge: cheap, and the same one the game builds. */
const SEED = '8601e326fcef5ef936a1c69d6ab6ac41';
const FIRST = 0;
/** The challenge's own expiry: the modal hands it to every declaration, which settles a never-started game past it. */
const CHALLENGE_EXPIRES_AT = '2026-12-16T12:00:00.000Z';

beforeEach(() => {
  setCurrentUserId('alice');
  localStorage.clear();
  startChallenge.mockReset();
  declare.mockReset().mockResolvedValue([]);
  resend.mockReset().mockResolvedValue([]);
  toast.mockReset();
  startChallenge.mockResolvedValue({
    challengeId: 'c1',
    seed: SEED,
    generatorVersion: 1,
    expiresAt: CHALLENGE_EXPIRES_AT,
  });
  vi.mocked(springTrap).mockClear();
  input.trusted = true;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function openAndDig(unranked: boolean) {
  localStorage.setItem('canari.minesweeper.unranked', unranked ? '1' : '0');
  const app = mount(MinesweeperModal, { target: document.body });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  await tick();
  document.querySelector<HTMLButtonElement>(`[data-cell="${FIRST}"]`)!.click();
  for (let i = 0; i < 8; i++) {
    await flushMacrotask();
    flushSync();
  }
}

/** Safe cells of the challenge's board, far from the first click so each is an isolated reveal. */
function safeCells(count: number): number[] {
  const board = createBoard(CHALLENGE, SEED, 1);
  revealCell(board, FIRST % board.width, Math.floor(FIRST / board.width));
  return board.cells
    .map((c, i) => (!c.mine && c.state === 'hidden' ? i : -1))
    .filter((i) => i >= 0)
    .reverse()
    .slice(0, count);
}

const dig = (i: number) => document.querySelector<HTMLButtonElement>(`[data-cell="${i}"]`)!.click();
const lost = () => document.body.textContent?.includes('Boom') ?? false;

describe('MinesweeperModal - the trap', () => {
  it('loses a ranked game opened at a pace no hand holds, though every cell it opens is safe', async () => {
    await openAndDig(false);
    for (const i of safeCells(20)) {
      dig(i);
      flushSync();
    }
    expect(lost()).toBe(true);
    expect(springTrap).toHaveBeenCalled();
    // A trapped game owes the trap, with its challenge, and no other loss event.
    expect(declare.mock.calls).toEqual([['loss_note', 'c1', Date.parse(CHALLENGE_EXPIRES_AT)]]);
  });

  it('announces what the declaration unlocked: the banner shows the server label and art of an earned secret', async () => {
    declare.mockResolvedValue([
      {
        id: 'secret_x',
        tier: 0,
        label: 'Server label',
        art: '<svg data-testid="server-art"></svg>',
      },
    ]);
    await openAndDig(false);
    for (const i of safeCells(20)) {
      dig(i);
      flushSync();
    }
    await flushMacrotask();
    flushSync();
    const banner = document.querySelector('[data-testid="minesweeper-achievement-banner"]');
    expect(banner?.textContent).toContain('Server label');
    expect(banner?.querySelector('[data-testid="server-art"]')).not.toBeNull();
  });

  it('sends again what is owed when the game opens', async () => {
    await openAndDig(true);
    expect(resend).toHaveBeenCalled();
  });

  it('wins nothing and loses nothing at a human pace: the same safe cells, 150 ms apart', async () => {
    await openAndDig(false);
    let now = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    for (const i of safeCells(20)) {
      now += 150;
      dig(i);
      flushSync();
    }
    expect(lost()).toBe(false);
    expect(springTrap).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
  });

  it('loses a ranked game dug with no trusted input, even at a human pace (a script calling the game)', async () => {
    await openAndDig(false);
    // The digs below are the script's: the events they make are not the browser's.
    input.trusted = false;
    let now = 2_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    for (const i of safeCells(12)) {
      now += 2_000;
      dig(i);
      flushSync();
    }
    expect(lost()).toBe(true);
    expect(springTrap).toHaveBeenCalled();
  });

  it('never watches an unranked game: nothing is submitted, so nothing is judged', async () => {
    await openAndDig(true);
    // The board is the player's own, not the challenge's: whatever the burst opens, the trap is not set.
    for (let i = 1; i <= 20; i++) {
      dig(i * 7);
      flushSync();
    }
    expect(springTrap).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
  });

  it('counts the tap that starts the game: a hundred taps in all declare, not a hundred and one', async () => {
    await openAndDig(false);
    // openAndDig made tap 1 (the first dig, before any challenge existed); 99 more make the hundredth.
    for (let i = 0; i < 99; i++) dig(FIRST);
    flushSync();
    expect(declare.mock.calls.filter((c) => c[0] === 'cell_clicks_100')).toEqual([
      ['cell_clicks_100', 'c1', Date.parse(CHALLENGE_EXPIRES_AT)],
    ]);
  });

  it('announces a secret unlocked by the resend at open with one toast carrying its server label', async () => {
    resend.mockResolvedValue([
      { id: 'secret_x', tier: 0, label: 'Server label', art: '<svg></svg>' },
    ]);
    const app = mount(MinesweeperModal, { target: document.body });
    mounted.push(() => unmount(app, { outro: false }));
    flushSync();
    await flushMacrotask();
    flushSync();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toContain('Server label');
    expect(toast.mock.calls[0][1]).toBe('info');
  });

  it('says nothing at open when the resend unlocks nothing', async () => {
    await openAndDig(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it('declares the hundred taps on one cell of a ranked game once, with its challenge', async () => {
    await openAndDig(false);
    for (let i = 0; i < 120; i++) dig(FIRST);
    flushSync();
    expect(declare.mock.calls.filter((c) => c[0] === 'cell_clicks_100')).toEqual([
      ['cell_clicks_100', 'c1', Date.parse(CHALLENGE_EXPIRES_AT)],
    ]);
  });
});
