/**
 * MINESWEEPER ACHIEVEMENTS, THE JUDGE (owner, 2026-12-15 and 2026-12-16, charter principle 3: your attention is not
 * for sale; `docs/wiki/decisions/2026-12-16/`).
 *
 * Pure: no Nest, no SQL. Three jobs, each reading what the SERVER saw and nothing the client said:
 *  1. {@link observeAchievementMove} tallies a game's move log while `verifySolve` replays it (the board as the
 *     player saw it, before each move), giving the {@link WinFacts} stored on the score row;
 *  2. {@link derivedAchievements} folds the facts of a player's SURVIVING ranked wins and of their started-and-lost
 *     ranked games into the set of achievements they hold. A function of durable rows only, so the award is
 *     idempotent and a removed score revokes exactly what only it justified (`MinesweeperAchievementsService.reconcile`);
 *  3. the catalogue of ids, kinds and thresholds, one place, tunable.
 */
import { chordEffect } from './cheat';
import type { MinesweeperBoard, MinesweeperMove } from './engine/game';

/**
 * HOW A ROW IS JUSTIFIED, which decides how it is kept and revoked:
 *  - `win`: a pure function of the surviving verified wins; credited to the win that crossed it (its `scoreId`, which
 *    moves to another win when the first is removed);
 *  - `event`: the standing of a moment (a rank, a record), awarded where it is known and kept by its win's foreign key;
 *  - `history`: a pure function of the whole record of games, wins and losses (no single win holds it up, `scoreId`
 *    NULL), revoked when what justified it is gone;
 *  - `declared`: the phone says it happened (a lost game's cause, a tutorial); the server checks the referenced
 *    ranked challenge, never revokes (nobody gains anything by faking these);
 *  - `meta`: a function of the other rows ("every tier at gold", "every other one").
 */
type AchievementKind = 'win' | 'event' | 'history' | 'declared' | 'meta';

/** One catalogue entry: `tiers` is 0 for an achievement with no tiers. */
interface AchievementDef {
  id: string;
  kind: AchievementKind;
  tiers: number;
  secret: boolean;
  /**
   * When the entry joined the catalogue, for the meta "any%" only: a holder of the meta earned before this instant is
   * not asked for it ({@link derivedAchievements}), so growing the catalogue takes the meta from nobody.
   */
  since?: Date;
}

const def = (
  id: string,
  kind: AchievementKind,
  tiers = 0,
  secret = false,
  since?: Date
): AchievementDef => ({
  id,
  kind,
  tiers,
  secret,
  since,
});

/** "You'll be back" joined the catalogue with the release carrying migration 231 (owner, 2026-12-17); no deploy precedes it. */
const YOULLBEBACK_SINCE = new Date('2026-12-19T00:00:00Z');

/** The whole catalogue, in the order of the families of the app (the owner's list of 2026-12-16). */
export const CATALOGUE: readonly AchievementDef[] = [
  def('pic_sings', 'declared'),
  def('first_step', 'win'),
  def('kachow', 'win', 3),
  def('ban', 'win', 0, true),
  def('film', 'win'),
  def('director', 'win'),
  def('paris', 'win', 0, true),
  def('gamble', 'win', 3),
  def('force', 'win'),
  def('mission', 'win'),
  def('eyes', 'win'),
  def('magritte', 'win'),
  def('infinity', 'win', 3),
  def('back', 'event'),
  def('youllbeback', 'event', 0, false, YOULLBEBACK_SINCE),
  def('topgun', 'event'),
  def('highlander', 'event'),
  def('king', 'event'),
  def('brain', 'history', 3),
  def('boudier', 'history'),
  def('groundhog', 'history'),
  def('rotk', 'history'),
  def('peak', 'history'),
  def('chief', 'declared', 0, true),
  def('midi', 'win', 0, true),
  def('super8', 'win', 0, true),
  def('og', 'declared', 0, true),
  def('tchao', 'declared', 0, true),
  def('lounes', 'declared', 0, true),
  def('trap', 'declared', 0, true),
  def('cheer', 'history'),
  def('believe', 'history'),
  def('phoenix', 'history'),
  def('chill', 'history'),
  def('granny', 'history'),
  def('goldmine', 'meta'),
  def('anypct', 'meta'),
];

const BY_ID = new Map(CATALOGUE.map((d) => [d.id, d]));

/** The stable ids of the achievements. A client names them through Paraglide; a renamed label never moves an id. */
type AchievementId = string;

/** The catalogue entry of `id`, or undefined for an id this build does not know. */
export function achievementDef(id: string): AchievementDef | undefined {
  return BY_ID.get(id);
}

/** The SECRET achievements: until earned, a client learns only HOW MANY are still locked, never a name. */
export const SECRET_ACHIEVEMENT_IDS: readonly string[] = CATALOGUE.filter((d) => d.secret).map(
  (d) => d.id
);

/** Whether `id` is secret until earned. */
export function isSecretAchievement(id: string): boolean {
  return BY_ID.get(id)?.secret === true;
}

/**
 * The longest a ranked win is accepted at (the submit DTO's `claimedDurationMs` and `t`, `movePacking.ts`): ONE constant
 * so that nothing judges a game "over" before a win could still arrive. Six hours: a long honest game is never refused
 * (`docs/wiki/decisions/2026-12-16/minesweeper-long-wins-are-accepted.md`).
 */
export const ACCEPTED_WIN_MS = 6 * 3_600_000;

/** The ids a phone may DECLARE (`kind: 'declared'`). */
export const DECLARABLE_IDS: readonly string[] = CATALOGUE.filter((d) => d.kind === 'declared').map(
  (d) => d.id
);
/**
 * The declarable ids whose cause is a LOST game (the second click was a mine, one safe cell left, the anti-cheat trap):
 * a challenge that was already submitted, rejected or won cannot be declared for them.
 */
export const LOSS_CAUSE_IDS: readonly string[] = ['tchao', 'lounes', 'trap'];
/**
 * The events a phone sends, mapped to the achievement each declares. The wire carries the EVENT, never the id, and the
 * trap one has a neutral name: the client source then names no secret id.
 */
export const DECLARE_EVENTS: Readonly<Record<string, string>> = {
  tutorial_done: 'pic_sings',
  legacy_entry: 'og',
  cell_clicks_100: 'chief',
  mine_on_second_move: 'tchao',
  one_safe_cell_loss: 'lounes',
  loss_note: 'trap',
};
/** The declarable ids that need no ranked challenge: the tutorial and the old Settings entry, played outside a game. */
export const DECLARABLE_WITHOUT_CHALLENGE: readonly string[] = ['pic_sings', 'og'];

/** One earned achievement: the id and its tier (0 for an achievement with no tiers). */
export interface AchievementKey {
  id: AchievementId;
  tier: number;
}

/** "Gamble !": guesses survived (`cheat.ts`'s `analyse`), counted ACROSS games. Tiers 1, 2, 3 at these totals. */
export const GAMBLE_TIERS: readonly number[] = [1, 5, 15];
/** "Ka-tchow !": time of ONE ranked win, ms, "under" (strict): bronze 10 min, silver 5 min, gold 3 min. */
export const SPEED_TIERS_MS: readonly number[] = [600_000, 300_000, 180_000];
/**
 * "Enjoy ton ban": under this (strict), a time no hand reaches. The fewest moves of 662 ranked wins was 327 and the
 * anti-cheat refuses above 3.5 moves a second, so under 90 s at most 315 moves fit: unreachable, and it blocked "Any%".
 * 120 s allows 420 (owner, 2026-12-17; the fastest win then was 145 s).
 */
export const BAN_UNDER_MS = 120_000;
/** "Demineur : le film" and "Director's cut": a ranked win that lasted at least this long. */
const FILM_MS = 3_600_000;
const DIRECTOR_MS = 7_200_000;
/** "Vers l'infini et au-dela" tiers: ranked wins. */
const INFINITY_TIERS: readonly number[] = [10, 50, 100];
/** "Temps de cerveau disponible" tiers and "Boudier tier": cumulated ranked play time, hours. */
const BRAIN_TIERS_H: readonly number[] = [1, 10, 50];
const BOUDIER_H = 100;
const HOUR_MS = 3_600_000;
/** "Un jour sans fin", "Le Retour du Roi", "Le Pic de forme": in one Paris day, games, play time, wins. */
const GROUNDHOG_GAMES = 10;
const ROTK_MS = 4 * HOUR_MS;
const PEAK_WINS = 3;
/** The losses in a row of "Tu peux le faire", "Je crois en toi", and the one "Mine de rien" rises from. */
const CHEER_STREAK = 10;
const BELIEVE_STREAK = 20;
const PHOENIX_STREAK = 10;
/** Lost ranked games in total: "On n'est pas bien la ?" and "Meme ma grand-mere peut faire mieux". */
const CHILL_LOSSES = 100;
const GRANNY_LOSSES = 1000;
/** The longest a lost game may count as play time (separate from when a game is judged lost: {@link ACCEPTED_WIN_MS}). */
const LOSS_SPAN_CAP_MS = 2 * HOUR_MS;
/** "Il est 5 heures": a win submitted from this hour (inclusive) to that one (exclusive), Paris, witnessed. */
const PARIS_FROM_HOUR = 3;
const PARIS_UNTIL_HOUR = 5;
/** The zone every hour and every day of the achievements is read in. */
const ACHIEVEMENT_ZONE = 'Europe/Paris';
/** First of a promo or of the whole ranking needs at least this many ranked players: first of one is no place. */
export const PROMO_FIRST_MIN_PLAYERS = 2;
/** "Top Gun": a place in the first N of the general ranking. */
export const TOPGUN_RANK = 10;

/** What the server saw of one verified ranked win; the columns of `minesweeper_scores` the judge reads. */
export interface WinFacts {
  scoreId: string;
  durationMs: number;
  verifiedAt: Date;
  /** When the game began: the first dig the server heard, else the end minus the duration. Orders games. */
  startedAt: Date;
  /** Whether the server saw the game begin; the time-of-day ones are judged only then, at the time of the submit. */
  witnessed: boolean | null;
  guessCount: number | null;
  flagActions: number | null;
  wastedMoves: number | null;
  /** Flags the player set on a cell that was not a mine; null for a score written before the column. */
  wrongFlags: number | null;
  /** Whether every mine was flagged by the player before the winning move; null before the column. */
  allMinesFlagged: boolean | null;
  /** Whether the board held a safe cell showing 8 ("Super 8"); null for a score written before the column (unknown). */
  hasEight: boolean | null;
  /**
   * The silent catch-up of a game's own award leaves THAT game out of what it credits: it stays a boundary of the
   * runs and spans (it began, and a win breaks a streak) but earns nothing and counts for nothing.
   */
  excluded?: boolean;
}

/** A ranked challenge the player started and never won. */
export interface LossFacts {
  /** The first dig the server heard (`playedAt`). */
  startedAt: Date;
  /** See {@link WinFacts.excluded}: a boundary only. */
  excluded?: boolean;
}

/** What one replay counts, move by move. */
interface AchievementTally {
  flagActions: number;
  /** Flags the player PUT on the board: a flag set on a hidden cell, and the mines a chord flagged. Lifts are not counted. */
  flagsPlaced: number;
  /** "Mission : Impossible" is "no useless click": see {@link observeAchievementMove}. */
  wastedMoves: number;
  /** Flags set on a hidden cell that is not a mine. */
  wrongFlags: number;
  /** Mines flagged and mines on the board, as of the last move's board (before it): see {@link allMinesFlagged}. */
  flaggedMines: number;
  mineCount: number;
  /** A safe cell with eight mine neighbours was on the board ("Super 8"): sticky, the layout is fixed once placed. */
  hasEight: boolean;
}

/** An empty tally, for one replay. */
export function createAchievementTally(): AchievementTally {
  return {
    flagActions: 0,
    flagsPlaced: 0,
    wastedMoves: 0,
    wrongFlags: 0,
    flaggedMines: 0,
    mineCount: 0,
    hasEight: false,
  };
}

/**
 * Whether the player flagged every mine. The engine flags the rest by itself at the win, so the answer is read on the
 * board BEFORE the last move (the winning reveal places no flag): `observeAchievementMove` keeps the count current.
 */
export function allMinesFlagged(tally: AchievementTally): boolean {
  return tally.mineCount > 0 && tally.flaggedMines === tally.mineCount;
}

/**
 * Counts one move, on `board` as it was BEFORE the move (the `observe` of `verifySolve`). Logs nothing: it runs a
 * few hundred times a game; the verdict is logged once, where the facts are stored.
 *
 * "Useless click": a tap on an open cell that opens and flags nothing (a blank, a number not yet satisfied), a dig on
 * a flagged cell, a flag on an open cell, a flag LIFTED, and a flag set on a cell that is not a mine.
 */
export function observeAchievementMove(
  tally: AchievementTally,
  board: MinesweeperBoard,
  move: MinesweeperMove
): void {
  let flagged = 0;
  for (const c of board.cells) {
    if (c.mine && c.state === 'flagged') flagged++;
    // Mines are placed by the first move, so every later board carries the final numbers, hidden cells included.
    if (board.minesPlaced && !c.mine && c.adjacent === 8) tally.hasEight = true;
  }
  tally.flaggedMines = flagged;
  tally.mineCount = board.mineCount;
  const index = move.y * board.width + move.x;
  const cell = board.cells[index];
  if (!cell) return;
  if (move.type === 'flag') {
    tally.flagActions++;
    if (cell.state === 'hidden') tally.flagsPlaced++;
    if (cell.state === 'revealed') tally.wastedMoves++;
    else if (cell.state === 'flagged') tally.wastedMoves++;
    else if (board.minesPlaced && !cell.mine) {
      tally.wastedMoves++;
      tally.wrongFlags++;
    }
    return;
  }
  if (cell.state === 'flagged') {
    tally.wastedMoves++;
    return;
  }
  if (cell.state === 'hidden') return;
  const chord = chordEffect(board, index);
  if (chord?.kind === 'flags') {
    tally.flagActions++;
    tally.flagsPlaced += chord.placed;
  } else if (chord?.kind !== 'opens') tally.wastedMoves++;
}

const clock = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: ACHIEVEMENT_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(at)
    .split(':')
    .map((n) => Number.parseInt(n, 10));

/** The hour (0-23) of `at` in {@link ACHIEVEMENT_ZONE}. */
export function parisHour(at: Date): number {
  return clock(at)[0];
}

/** The minute (0-59) of `at` in {@link ACHIEVEMENT_ZONE}. */
function parisMinute(at: Date): number {
  return clock(at)[1];
}

/** The calendar day of `at` in {@link ACHIEVEMENT_ZONE}, `YYYY-MM-DD`. */
export function parisDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ACHIEVEMENT_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** An earned achievement and the score whose win earned it (null for one no single win holds up). */
export interface Derived extends AchievementKey {
  scoreId: string | null;
}

/** One ranked game in the order it began: a win, or a loss judged final. */
interface Game {
  outcome: 'win' | 'loss';
  startedAt: Date;
  /** The play time it counts: a win's duration, a loss's {@link lossSpan}. */
  spanMs: number;
  /** The Paris day it counts on: the day a win was verified, the day a loss began. */
  day: string;
  scoreId: string | null;
  /** A boundary only: it breaks or extends nothing it was not already part of, and counts for nothing. */
  excluded: boolean;
}

/**
 * THE PLAY TIME OF A LOSS (owner, 2026-12-16: "whichever can be justified", the choice is written down here and in
 * `docs/wiki/decisions/2026-12-16/`). The server never hears a loss end, so a lost or abandoned game counts the span
 * from its first dig to the first dig of the player's NEXT ranked game, never more than {@link LOSS_SPAN_CAP_MS}. A player plays one game at a time, so that span is the most the game can have lasted, and the
 * sum over all games can never exceed the wall clock: starting games to farm time gains nothing.
 */
function lossSpan(start: Date, next: Date | undefined): number {
  const gap = next ? next.getTime() - start.getTime() : LOSS_SPAN_CAP_MS;
  return Math.max(0, Math.min(gap, LOSS_SPAN_CAP_MS));
}

/**
 * The games of a player in the order they began. A loss is judged only once FINAL: another game began after it, or
 * {@link ACCEPTED_WIN_MS} has passed since its first dig (`now`), the longest a win is still accepted at; a game
 * still being played is neither won nor lost, so no badge is awarded for a loss that a later win would undo.
 */
function gamesOf(wins: readonly WinFacts[], losses: readonly LossFacts[], now: Date): Game[] {
  const starts = [
    ...wins.map((w) => ({ at: w.startedAt, win: w, excluded: w.excluded === true })),
    ...losses.map((l) => ({
      at: l.startedAt,
      win: null as WinFacts | null,
      excluded: l.excluded === true,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const games: Game[] = [];
  starts.forEach((s, i) => {
    if (s.win) {
      games.push({
        outcome: 'win',
        startedAt: s.at,
        spanMs: s.win.durationMs,
        day: parisDay(s.win.verifiedAt),
        scoreId: s.win.scoreId,
        excluded: s.excluded,
      });
      return;
    }
    const next = starts[i + 1]?.at;
    if (!next && now.getTime() - s.at.getTime() < ACCEPTED_WIN_MS) return;
    games.push({
      outcome: 'loss',
      startedAt: s.at,
      spanMs: lossSpan(s.at, next),
      day: parisDay(s.at),
      scoreId: null,
      excluded: s.excluded,
    });
  });
  return games;
}

/**
 * The achievements a player's SURVIVING ranked wins and final losses justify, each with the score that earned it
 * (null for a `history` or `meta` one). A function of the rows alone: call it again after a score is removed and it
 * answers what the rest still holds. `event` and `declared` rows cannot be derived: `held` names the ones the player
 * holds (as `id:tier`) so the `meta` achievements see them.
 *
 * `wins` in any order; the earliest win to justify an achievement is its source, so a removal moves the credit to
 * the next one that justifies it rather than revoking it.
 *
 * `metaEarnedAt` is when the player earned "any%" (null if they hold it not): the meta is judged against the
 * catalogue of that date, so a later addition never takes it away, while a removed score still does.
 */
export function derivedAchievements(
  wins: readonly WinFacts[],
  losses: readonly LossFacts[] = [],
  now: Date = new Date(),
  held: ReadonlySet<string> = new Set(),
  metaEarnedAt: Date | null = null
): Derived[] {
  const ordered = wins
    .filter((w) => w.excluded !== true)
    .sort((a, b) => a.verifiedAt.getTime() - b.verifiedAt.getTime());
  const out = new Map<string, Derived>();
  const grant = (id: string, tier: number, scoreId: string | null): void => {
    const key = `${id}:${tier}`;
    if (!out.has(key)) out.set(key, { id, tier, scoreId });
  };

  let guesses = 0;
  ordered.forEach((win, n) => {
    if (n === 0) grant('first_step', 0, win.scoreId);
    SPEED_TIERS_MS.forEach((limit, i) => {
      if (win.durationMs < limit) grant('kachow', i + 1, win.scoreId);
    });
    if (win.durationMs < BAN_UNDER_MS) grant('ban', 0, win.scoreId);
    if (win.durationMs >= FILM_MS) grant('film', 0, win.scoreId);
    if (win.durationMs >= DIRECTOR_MS) grant('director', 0, win.scoreId);
    // Known only when the facts were recorded (null is unknown, never "none").
    if (win.flagActions === 0) grant('force', 0, win.scoreId);
    if (win.wastedMoves === 0) grant('mission', 0, win.scoreId);
    if (win.allMinesFlagged === true) grant('eyes', 0, win.scoreId);
    if (win.wrongFlags !== null && win.wrongFlags > 0) grant('magritte', 0, win.scoreId);
    if (win.hasEight === true) grant('super8', 0, win.scoreId);
    if (win.witnessed === true) {
      const hour = parisHour(win.verifiedAt);
      if (hour >= PARIS_FROM_HOUR && hour < PARIS_UNTIL_HOUR) grant('paris', 0, win.scoreId);
      if (hour === 12 && parisMinute(win.verifiedAt) === 0) grant('midi', 0, win.scoreId);
    }
    guesses += win.guessCount ?? 0;
    GAMBLE_TIERS.forEach((need, i) => {
      if (guesses >= need) grant('gamble', i + 1, win.scoreId);
    });
    INFINITY_TIERS.forEach((need, i) => {
      if (n + 1 >= need) grant('infinity', i + 1, win.scoreId);
    });
  });

  // History: the record of every game, in the order they began.
  const games = gamesOf(wins, losses, now);
  let playMs = 0;
  let lossesTotal = 0;
  let streak = 0;
  const perDay = new Map<string, { games: number; wins: number; ms: number }>();
  for (const g of games) {
    if (g.excluded) {
      // A boundary: an excluded win still ENDS a run of losses (without being credited for it), nothing else counts.
      if (g.outcome === 'win') streak = 0;
      continue;
    }
    playMs += g.spanMs;
    const d = perDay.get(g.day) ?? { games: 0, wins: 0, ms: 0 };
    d.games++;
    d.ms += g.spanMs;
    if (g.outcome === 'win') d.wins++;
    perDay.set(g.day, d);
    if (g.outcome === 'loss') {
      lossesTotal++;
      streak++;
      if (streak >= CHEER_STREAK) grant('cheer', 0, null);
      if (streak >= BELIEVE_STREAK) grant('believe', 0, null);
    } else {
      if (streak >= PHOENIX_STREAK) grant('phoenix', 0, g.scoreId);
      streak = 0;
    }
  }
  BRAIN_TIERS_H.forEach((h, i) => {
    if (playMs >= h * HOUR_MS) grant('brain', i + 1, null);
  });
  if (playMs >= BOUDIER_H * HOUR_MS) grant('boudier', 0, null);
  if (lossesTotal >= CHILL_LOSSES) grant('chill', 0, null);
  if (lossesTotal >= GRANNY_LOSSES) grant('granny', 0, null);
  for (const d of perDay.values()) {
    if (d.games >= GROUNDHOG_GAMES) grant('groundhog', 0, null);
    if (d.ms >= ROTK_MS) grant('rotk', 0, null);
    if (d.wins >= PEAK_WINS) grant('peak', 0, null);
  }

  // Meta: a function of everything above and of the events and declarations held.
  const have = new Set([...out.keys(), ...held]);
  const tiered = CATALOGUE.filter((d) => d.tiers > 0);
  if (tiered.every((d) => have.has(`${d.id}:${d.tiers}`))) grant('goldmine', 0, null);
  const everyOther = CATALOGUE.filter(
    (d) =>
      d.id !== 'anypct' &&
      (metaEarnedAt === null ||
        d.since === undefined ||
        d.since.getTime() <= metaEarnedAt.getTime())
  ).every((d) =>
    d.tiers > 0
      ? have.has(`${d.id}:${d.tiers}`)
      : have.has(`${d.id}:0`) || (d.id === 'goldmine' && out.has('goldmine:0'))
  );
  if (everyOther) grant('anypct', 0, null);
  return [...out.values()];
}

/** `id:tier`, the identity of an achievement of one player (the table's primary key without the player). */
export function achievementKey(a: AchievementKey): string {
  return `${a.id}:${a.tier}`;
}
