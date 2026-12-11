/**
 * WHAT A HAND DOES BESIDES OPENING CELLS (owner, 2026-12-10, after an attacker and defender review): a person flags
 * mines and taps cells that do nothing (a chord on a number not yet satisfied, a tap on an open blank); a program
 * that opens only what it computed safe does neither. Over 448 ranked wins of 15 players, the explicit flags and the
 * taps without effect were at least 0.118 of the moves of every game. Counted on the server's own replay of the log
 * (`verifySolve`'s `observe`), so the board each tap landed on is the one the player saw. A measurement for the
 * review list (`no_flags_or_chords`), never a refusal: docs/wiki/frontend/modules/minesweeper.md, "Cheat evidence".
 */
import { chordEffect, type WatchedBoard } from './cheat';
import type { MinesweeperMove } from './engine/game';
import { TRAVEL_MIN_MOVES } from './minesweeper.timings';

/** The moves of one game, and how many were explicit flags or taps that changed nothing. */
export interface MoveTally {
  moves: number;
  flags: number;
  idleTaps: number;
}

/** An empty tally, for one replay. */
export function createMoveTally(): MoveTally {
  return { moves: 0, flags: 0, idleTaps: 0 };
}

/**
 * Counts one move on `board` as it was BEFORE the move (the `observe` of `verifySolve`): a flag (setting or lifting
 * one), or a reveal on an open cell whose chord neither opens nor flags anything.
 */
export function tallyMove(tally: MoveTally, board: WatchedBoard, move: MinesweeperMove): void {
  tally.moves++;
  if (move.type === 'flag') tally.flags++;
  else if (chordEffect(board, move.y * board.width + move.x)?.kind === 'none') tally.idleTaps++;
}

/** The share of the moves that were flags or taps without effect; null under {@link TRAVEL_MIN_MOVES} moves. */
export function flagTapShare(tally: MoveTally): number | null {
  if (tally.moves < TRAVEL_MIN_MOVES) return null;
  return (tally.flags + tally.idleTaps) / tally.moves;
}
