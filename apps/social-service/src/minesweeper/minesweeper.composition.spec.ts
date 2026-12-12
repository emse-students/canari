/**
 * WHAT A HAND DOES BESIDES OPENING CELLS (owner, 2026-12-10): explicit flags and taps that change nothing, the share
 * a solver driving the board never has. What these cases are built to catch: a chord that opens or flags counted as
 * a tap in vain (it is a real move), a dig counted at all, and a short game measured.
 */
import type { WatchedBoard } from './cheat';
import { createMoveTally, flagTapShare, tallyMove } from './minesweeper.composition';
import { TRAVEL_MIN_MOVES } from './minesweeper.timings';

type State = 'hidden' | 'revealed' | 'flagged';

/** A 3 x 3 board: the centre is a `1`, the top row as given, the rest open blanks. */
const board = (top: [State, State, State], centre = 1): WatchedBoard => ({
  width: 3,
  height: 3,
  mineCount: 1,
  cells: [
    ...top.map((state) => ({ state, adjacent: 0 })),
    { state: 'revealed', adjacent: 0 },
    { state: 'revealed', adjacent: centre },
    { state: 'revealed', adjacent: 0 },
    { state: 'revealed', adjacent: 0 },
    { state: 'revealed', adjacent: 0 },
    { state: 'revealed', adjacent: 0 },
  ],
});

const tap = { type: 'reveal' as const, x: 1, y: 1 };

describe('tallyMove', () => {
  it('counts every flag, set or lifted', () => {
    const tally = createMoveTally();
    tallyMove(tally, board(['hidden', 'hidden', 'hidden']), { type: 'flag', x: 0, y: 0 });
    tallyMove(tally, board(['flagged', 'hidden', 'hidden']), { type: 'flag', x: 0, y: 0 });
    expect(tally).toEqual({ moves: 2, flags: 2, idleTaps: 0 });
  });

  it('never counts a dig of a hidden cell', () => {
    const tally = createMoveTally();
    tallyMove(tally, board(['hidden', 'hidden', 'hidden']), { type: 'reveal', x: 0, y: 0 });
    expect(tally).toEqual({ moves: 1, flags: 0, idleTaps: 0 });
  });

  it('never counts a chord that opens (flags make the count) or one that flags (hidden make the lack)', () => {
    const tally = createMoveTally();
    tallyMove(tally, board(['flagged', 'hidden', 'hidden']), tap);
    tallyMove(tally, board(['revealed', 'hidden', 'revealed']), tap);
    expect(tally.idleTaps).toBe(0);
  });

  it('counts a tap on an open blank, and on a number that can neither open nor flag', () => {
    const tally = createMoveTally();
    tallyMove(tally, board(['hidden', 'hidden', 'hidden']), { type: 'reveal', x: 0, y: 2 });
    tallyMove(tally, board(['hidden', 'hidden', 'hidden']), tap);
    // Its flag already placed and nothing hidden left: the chord has nothing to do.
    tallyMove(tally, board(['flagged', 'revealed', 'revealed']), tap);
    expect(tally).toEqual({ moves: 3, flags: 0, idleTaps: 3 });
  });
});

describe('flagTapShare', () => {
  it('is null under the minimum number of moves, a share from it', () => {
    expect(flagTapShare({ moves: TRAVEL_MIN_MOVES - 1, flags: 0, idleTaps: 0 })).toBeNull();
    expect(flagTapShare({ moves: TRAVEL_MIN_MOVES, flags: 6, idleTaps: 4 })).toBeCloseTo(0.1, 9);
  });
});
