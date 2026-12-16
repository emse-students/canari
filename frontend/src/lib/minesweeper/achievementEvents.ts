/**
 * WHAT ONLY THE PHONE SEES, named as FACTS (owner, 2026-12-16): the server judges a won game from its replay, but a
 * game that ended in a loss, a cell tapped a hundred times, the tutorial and the old Settings entry never reach it. The
 * phone reports each as an EVENT (`declareMinesweeperAchievement`); the server maps the event to the achievement and
 * checks the challenge. This file only DECIDES which events a finished game owes - pure, so it is tested without a
 * board on screen - and names no achievement.
 */
import type { AchievementEvent } from './api';
import type { MinesweeperBoard } from './game';
import { Log } from '$lib/utils/Log';

/** Taps on one cell of a ranked game that count as the event. */
export const CELL_CLICKS_EVENT = 100;

/** Counts one tap on `index`; true exactly once, on the tap that reaches {@link CELL_CLICKS_EVENT}. */
export function noteCellClick(counts: Map<number, number>, index: number): boolean {
  const n = (counts.get(index) ?? 0) + 1;
  counts.set(index, n);
  return n === CELL_CLICKS_EVENT;
}

/** The cells that are not mines and not yet revealed: what is left to clear. */
export function safeCellsLeft(board: Pick<MinesweeperBoard, 'cells'>): number {
  let left = 0;
  for (const cell of board.cells) if (!cell.mine && cell.state !== 'revealed') left++;
  return left;
}

/** What the phone saw of a ranked game that was just LOST. */
export interface LossReading {
  /** The anti-cheat trap put the mine under the last dig: the game was not lost to bad luck. */
  trapped: boolean;
  /** Reveals played, the losing one included. */
  reveals: number;
  /** Safe cells still hidden just before the losing dig. */
  safeLeftBeforeDig: number;
}

/** The events a lost ranked game owes. A trapped game owes only the trap: it was not a loss the player played. */
export function lossEvents(reading: LossReading): AchievementEvent[] {
  if (reading.trapped) {
    Log.d('minesweeper', 'loss events: trapped game owes the trap only');
    return ['cheat_trap'];
  }
  const events: AchievementEvent[] = [];
  if (reading.reveals === 2) events.push('mine_on_second_move');
  if (reading.safeLeftBeforeDig === 1) events.push('one_safe_cell_loss');
  Log.d('minesweeper', `loss events: ${events.length} owed`);
  return events;
}
