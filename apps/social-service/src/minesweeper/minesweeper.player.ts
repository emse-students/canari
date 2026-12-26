/**
 * THE PURE PART OF A PLAYER'S MINESWEEPER PROFILE (owner, 2026-12-17; docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md):
 * the facts one verified win leaves, read back from its replay, and the shape of the answer.
 *
 * Every figure here is over RANKED WINS: the server never receives the moves of a lost game, so a total that covered
 * "everything played" would be a guess dressed as a count. The shape also decides what other members see: it holds no
 * defeat, no games played and no rate unless the caller is the player (`shapeProfile`).
 */
import {
  createAchievementTally,
  allMinesFlagged,
  observeAchievementMove,
} from './minesweeper.achievements';
import { createCheatWatch, watchReveal } from './cheat';
import { verifySolve, type GeneratorVersion, type MinesweeperMove } from './engine/game';
import { threeBv } from './minesweeper.figures';

/** What a win's replay says, the six facts migration 217 / 221 wrote at the submit and the flags of migration 231. */
export interface ReplayFacts {
  guessCount: number;
  flagActions: number;
  flagsPlaced: number;
  wastedMoves: number;
  wrongFlags: number;
  allMinesFlagged: boolean;
  hasEight: boolean;
  /** The board's 3BV (`threeBv`), null when the log is a single move (no board was placed before the last one). */
  bbbv: number | null;
}

/** The board a win was played on, as its challenge stored it. */
export interface BoardOfWin {
  seed: string;
  width: number;
  height: number;
  mineCount: number;
  generatorVersion: number;
}

/**
 * Replays a verified win and tallies what the submit tallies, with the SAME observers (one function per fact, shared
 * with `MinesweeperService.submit`). Null when the log no longer replays to a win: the caller logs it and leaves the
 * row as it is, never a guessed value.
 */
export function replayFacts(
  board: BoardOfWin,
  moves: ReadonlyArray<MinesweeperMove>
): ReplayFacts | null {
  const watch = createCheatWatch();
  const tally = createAchievementTally();
  let bbbv: number | null = null;
  const result = verifySolve(
    board.seed,
    moves,
    { width: board.width, height: board.height, mineCount: board.mineCount },
    board.generatorVersion as GeneratorVersion,
    (b, move) => {
      // Mines are placed by the first move: the board observed before the second one is the whole board.
      if (bbbv === null && b.minesPlaced) bbbv = threeBv(b);
      observeAchievementMove(tally, b, move);
      if (move.type === 'reveal') watchReveal(watch, b, move.y * b.width + move.x);
    }
  );
  if (!result.ok) return null;
  return {
    guessCount: watch.guesses,
    flagActions: tally.flagActions,
    flagsPlaced: tally.flagsPlaced,
    wastedMoves: tally.wastedMoves,
    wrongFlags: tally.wrongFlags,
    allMinesFlagged: allMinesFlagged(tally),
    hasEight: tally.hasEight,
    bbbv,
  };
}

/** The totals row `MinesweeperPlayerService` reads in ONE aggregate over the player's wins. */
export interface TotalsRow {
  won: number;
  /** Wins whose replay facts are known (`flagsPlaced` set). */
  counted: number;
  mines: number;
  cells: number;
  playMs: number;
  flags: number;
  guesses: number;
  noFlagWins: number;
  /** The best moves a second over one win, null without a win. */
  fastestPace: number | null;
}

/**
 * The totals a profile shows. `minesFound`, `cellsCleared`, `playTimeMs` and `fastestPace` come from every win (the
 * board size and the claimed time); `flagsPlaced`, `guessesSurvived` and `winsWithoutFlag` only from the `countedWins`
 * whose replay has been read, so the screen can say "over N of your M wins" instead of showing a total that looks
 * complete and is not.
 */
export interface PlayerTotals {
  /** Wins the three replay-derived figures cover; equal to `wins` once every replay has been read. */
  countedWins: number;
  wins: number;
  /** Mines on the boards of the won games: a win leaves every mine located and no safe cell closed. */
  minesFound: number;
  /** Safe cells opened over the won games (the board's cells less its mines). */
  cellsCleared: number;
  /** The claimed duration of the won games added up: never the time of a lost game, which would tell a defeat. */
  playTimeMs: number;
  /** Flags put on a board (set, never lifted) over the counted wins. */
  flagsPlaced: number;
  /** Openings the numbers could not tell safe, survived, over the counted wins. */
  guessesSurvived: number;
  /** Counted wins with no flag set or lifted and no chord that flagged ("Demineur pacifiste"). */
  winsWithoutFlag: number;
  /** The best pace of one win in moves a second, one decimal; null without a win. */
  fastestPace: number | null;
}

/** The arithmetic of {@link PlayerTotals}: integers as numbers (the driver returns bigint sums as text). */
export function totalsOf(row: TotalsRow): PlayerTotals {
  return {
    countedWins: row.counted,
    wins: row.won,
    minesFound: row.mines,
    cellsCleared: row.cells,
    playTimeMs: row.playMs,
    flagsPlaced: row.flags,
    guessesSurvived: row.guesses,
    winsWithoutFlag: row.noFlagWins,
    fastestPace: row.fastestPace === null ? null : Math.round(row.fastestPace * 10) / 10,
  };
}

/** What the record part of the profile holds (`MinesweeperService.rankedRecord`). */
export interface RankedRecord {
  won: number;
  bestMs: number | null;
  rank: number | null;
  firstMs: number | null;
  bestRank: number | null;
  promo: number | null;
  promoRank: number | null;
  recent: Array<{ scoreId: string; durationMs: number; moveCount: number; verifiedAt: string }>;
}

/** The games the player started, which only they are shown. No rate: one more lost game would lower it. */
export interface OwnLosses {
  played: number;
  lost: number;
}

/**
 * The ACHIEVEMENTS every member may see on a profile (owner, 2026-12-26): records only, built from wins and from the
 * runs of wins, so they say nothing of a defeat. The best streak is read over every started ranked game, but only the
 * number leaves the server.
 */
export interface PlayerRecords {
  bestStreak: number;
  /** The best 3BV a second of one win, one decimal; null before a win whose board has been measured. */
  bestBbbvPerSec: number | null;
}

/**
 * What only the PLAYER sees (owner, 2026-12-26). Records and bests, never a running mean: a median over the ten best
 * games cannot go down when one more game is played (docs/wiki/frontend/modules/minesweeper-stats.md).
 */
export interface OwnFigures {
  /** Wins in a row now; the screen shows it only from 2. */
  currentStreak: number;
  /** Median of the ten fastest wins, null under three wins. */
  medianBestMs: number | null;
  /** Median of the ten best 3BV a second, null under three measured wins. */
  medianBestBbbvPerSec: number | null;
  /** The best share of one win's clicks that were useful, a whole percent, null without a measured win. */
  cleanestWinPercent: number | null;
  /** The best share of a board a lost or left game cleared, a whole percent, null without a summary. */
  bestLossClearedPercent: number | null;
}

/**
 * The answer of `GET minesweeper/users/:userId/profile`. `visible: false` is the whole answer for a player the caller
 * may not see (banned, across the review cohort, or nothing won): one shape for all three, so it tells a banned player
 * from a player who never won to nobody.
 */
export type PlayerProfile =
  | { visible: false }
  | ({ visible: true; self: boolean; totals: PlayerTotals; records: PlayerRecords } & RankedRecord &
      Partial<OwnLosses> & { own?: OwnFigures });

/**
 * THE ONE PLACE THAT DECIDES WHAT OTHERS SEE: `losses` is given only for the player themselves, so another member's
 * answer has NO `played` or `lost` key at all (not a null: a key that is absent cannot be read out of the
 * payload), and every total in it is a win. The same holds for `own`, the figures only the player sees.
 */
export function shapeProfile(
  record: RankedRecord,
  totals: PlayerTotals,
  self: boolean,
  records: PlayerRecords,
  losses?: OwnLosses,
  own?: OwnFigures
): PlayerProfile {
  return {
    visible: true,
    self,
    ...record,
    totals,
    records,
    ...(self && losses ? losses : {}),
    ...(self && own ? { own } : {}),
  };
}
