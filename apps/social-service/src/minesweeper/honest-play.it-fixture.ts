import { analyse } from './cheat';
import { CHALLENGE, createBoard, revealCell, type GeneratorVersion } from './engine/game';
import type { TimedMove } from './minesweeper.timings';

/**
 * THE LOGS A MINESWEEPER SPEC SUBMITS (owner, 2026-12-02). Before the evidence of a cheat (`cheat.ts`) any log
 * that cleared the board was a good fixture, so specs opened every safe cell in reading order - which is
 * exactly what a cheater's loop does, and is now refused. An HONEST log opens only what the numbers tell
 * safe, so no reveal of it is a guess.
 */

/**
 * The time of move `n` when moves average `gapMs` apart but, as a hand's do, never evenly: the gap of each move
 * is between half and one and a half times the mean, by a hash of its index (white to the eye of `cheat.ts`, and
 * the same every run). A fixed gap is a metronome, and a sawtooth such as the golden ratio's is one frequency:
 * both are refused.
 */
export function handTime(n: number, gapMs: number): number {
  let t = 0;
  for (let i = 1; i <= n; i++)
    t += Math.round(gapMs * (0.5 + (Math.imul(i, 2654435761) >>> 0) / 4294967296));
  return t;
}

/**
 * What a hand pays per cell of distance in the honest logs (owner, 2026-12-11: a time that does not follow distance is
 * refused, `TRAVEL_SLOPE_FLOOR_MS`): over 448 ranked wins the slope was 112 ms a cell at the least, 318 at the median.
 */
export const HAND_MS_PER_CELL = 200;

/**
 * A log that clears the board of `seed`: the first click, then each cell the numbers tell safe, a hand's gap apart
 * (`handTime`'s jitter around `gapMs`) plus {@link HAND_MS_PER_CELL} for every cell the hand travels.
 */
export function honestWin(
  seed: string,
  generator: GeneratorVersion,
  first: [number, number],
  gapMs = 400
): TimedMove[] {
  const board = createBoard(CHALLENGE, seed, generator);
  revealCell(board, first[0], first[1]);
  const moves: TimedMove[] = [{ type: 'reveal', x: first[0], y: first[1], t: 0 }];
  while (board.status === 'playing') {
    const told = analyse(board);
    const index = board.cells.findIndex((c, i) => c.state === 'hidden' && told.toldSafe(i));
    if (index < 0) throw new Error(`honestWin: nothing is told safe after ${moves.length} moves`);
    const [x, y] = [index % board.width, Math.floor(index / board.width)];
    revealCell(board, x, y);
    moves.push({ type: 'reveal', x, y, t: nextHandTime(moves, x, y, gapMs) });
  }
  return moves;
}

/** When a hand makes its next move on (`x`, `y`): `handTime`'s jitter around `gapMs`, plus the distance travelled. */
function nextHandTime(moves: readonly TimedMove[], x: number, y: number, gapMs: number): number {
  const last = moves[moves.length - 1];
  const n = moves.length;
  const travel = Math.round(HAND_MS_PER_CELL * Math.hypot(x - last.x, y - last.y));
  return last.t + handTime(n, gapMs) - handTime(n - 1, gapMs) + travel;
}

/** The cheat of the console loop, slowed past the pace test: every safe cell, in reading order. */
export function readingOrderCheat(
  seed: string,
  generator: GeneratorVersion,
  first: [number, number],
  gapMs = 400
): TimedMove[] {
  const board = createBoard(CHALLENGE, seed, generator);
  revealCell(board, first[0], first[1]);
  const moves: TimedMove[] = [{ type: 'reveal', x: first[0], y: first[1], t: 0 }];
  board.cells.forEach((cell, i) => {
    if (!cell.mine) {
      const [x, y] = [i % board.width, Math.floor(i / board.width)];
      moves.push({ type: 'reveal', x, y, t: nextHandTime(moves, x, y, gapMs) });
    }
  });
  return moves;
}
