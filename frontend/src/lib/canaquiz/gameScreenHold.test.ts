import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { GameScreenHold, gameNeedsScreen } from './gameScreenHold';

const player = { playerId: 'p', name: 'Z', answered: false, removed: false, result: null };

describe('gameNeedsScreen', () => {
  it.each([
    ['no state yet (the code screen)', null, false],
    ['a lobby', { status: 'lobby', me: null }, true],
    ['a question', { status: 'question', me: player }, true],
    ['a ranking', { status: 'ranking', me: player }, true],
    ['a finished game', { status: 'finished', me: player }, false],
    ['a removed player', { status: 'question', me: { ...player, removed: true } }, false],
  ] as const)('%s', (_name, game, wanted) => {
    expect(gameNeedsScreen(game as never)).toBe(wanted);
  });
});

describe('GameScreenHold', () => {
  const make = (visible = true) => {
    const screen = { hold: vi.fn().mockResolvedValue(undefined), release: vi.fn() };
    return { screen, hold: new GameScreenHold(screen, () => visible) };
  };

  it('holds once however often it is told, and releases once', () => {
    const { screen, hold } = make();
    hold.sync(true);
    hold.sync(true);
    expect(screen.hold).toHaveBeenCalledTimes(1);
    hold.sync(false);
    hold.sync(false);
    expect(screen.release).toHaveBeenCalledTimes(1);
  });

  it('never releases a hold it never took', () => {
    const { screen, hold } = make();
    hold.sync(false);
    expect(screen.release).not.toHaveBeenCalled();
  });

  it('asks again on a return to the page only while wanted and visible', () => {
    const wanting = make();
    wanting.hold.sync(true);
    wanting.hold.becameVisible();
    expect(wanting.screen.hold).toHaveBeenCalledTimes(2);

    const idle = make();
    idle.hold.becameVisible();
    expect(idle.screen.hold).not.toHaveBeenCalled();

    const hidden = make(false);
    hidden.hold.sync(true);
    hidden.hold.becameVisible();
    expect(hidden.screen.hold).toHaveBeenCalledTimes(1);
  });
});
