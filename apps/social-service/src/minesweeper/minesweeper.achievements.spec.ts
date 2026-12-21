/**
 * MINESWEEPER ACHIEVEMENTS (owner, 2026-12-16 catalogue, charter principle 3).
 *
 * What these cases are built to catch, in the order a regression would hurt:
 *  - an achievement the server did not verify (a NULL fact, an unwitnessed night, a threshold's edge);
 *  - a declaration accepted for a challenge that is not the caller's, or never started;
 *  - an award that is not idempotent, or that survives the removal of the only win that justified it;
 *  - a locked secret leaking its name, its art or its count to the client, or a banned player's list still showing;
 *  - a failed award turning a recorded win into an error.
 * The SQL (insert, standings) needs a real PostgreSQL and none is available to this suite: the in-memory manager
 * below interprets only the statement shapes the service issues, so it proves the LOGIC, not the SQL text.
 */
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { CHALLENGE, createBoard, revealCell, toggleFlag, verifySolve } from './engine/game';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { honestWin } from './honest-play.it-fixture';
import {
  ACCEPTED_WIN_MS,
  CATALOGUE,
  DECLARE_EVENTS,
  GAMBLE_TIERS,
  SECRET_ACHIEVEMENT_IDS,
  SPEED_TIERS_MS,
  allMinesFlagged,
  createAchievementTally,
  derivedAchievements,
  isSecretAchievement,
  observeAchievementMove,
  parisHour,
  type LossFacts,
  type WinFacts,
} from './minesweeper.achievements';
import { SECRET_ART } from './minesweeper.achievements.art';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { describeUnlocked, localeOf, secretText } from './minesweeper.achievements.texts';

let errorSpy: jest.SpyInstance;
beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});

const NOW = new Date('2027-01-01T00:00:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;

/** A win; `n` places it on 2026-12-01 at 12:0n UTC (13:0n in Paris) unless `verifiedAt` is given. */
const win = (n: number, over: Partial<WinFacts> = {}): WinFacts => {
  const durationMs = over.durationMs ?? 700_000;
  const verifiedAt = over.verifiedAt ?? new Date(Date.UTC(2026, 11, 1, 12, n));
  return {
    scoreId: `s${n}`,
    durationMs,
    verifiedAt,
    startedAt: new Date(verifiedAt.getTime() - durationMs),
    witnessed: true,
    guessCount: 0,
    flagActions: 3,
    wastedMoves: 2,
    wrongFlags: 0,
    allMinesFlagged: false,
    hasEight: false,
    ...over,
  };
};
const loss = (startedAt: Date): LossFacts => ({ startedAt });
const keys = (
  wins: WinFacts[],
  losses: LossFacts[] = [],
  held: string[] = [],
  metaEarnedAt: Date | null = null,
  addedAt: ReadonlyMap<string, Date> = new Map([['youllbeback', new Date('2026-12-18T09:00:00Z')]])
) =>
  derivedAchievements(wins, losses, NOW, new Set(held), metaEarnedAt, addedAt)
    .map((d) => `${d.id}:${d.tier}`)
    .sort();
/** `count` lost games, one every `gapMs`, from `from`. */
const losses = (count: number, from: Date, gapMs: number): LossFacts[] =>
  Array.from({ length: count }, (_, i) => loss(new Date(from.getTime() + i * gapMs)));
const OLD = new Date('2026-06-01T10:00:00Z');

describe('the replay tally', () => {
  /** A board after its first click, with the cells of each kind found by scanning. */
  function started() {
    const board = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    revealCell(board, 9, 16);
    const at = (i: number) => ({ x: i % board.width, y: Math.floor(i / board.width) });
    return { board, at };
  }

  it('counts nothing for an honest log (no flag, no idle tap)', () => {
    const tally = createAchievementTally();
    const log = honestWin('8601e326fcef5ef936a1c69d6ab6ac41', 2, [9, 16]);
    const result = verifySolve(
      '8601e326fcef5ef936a1c69d6ab6ac41',
      log,
      CHALLENGE,
      2,
      (board, move) => observeAchievementMove(tally, board, move)
    );
    expect(result.ok).toBe(true);
    expect(tally).toMatchObject({ flagActions: 0, wastedMoves: 0, wrongFlags: 0 });
  });

  it('a flag on a hidden mine is a flag action, not a wasted move', () => {
    const { board, at } = started();
    const i = board.cells.findIndex((c) => c.mine && c.state === 'hidden');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'flag', ...at(i) });
    expect(tally).toMatchObject({ flagActions: 1, flagsPlaced: 1, wastedMoves: 0 });
  });

  it('a flag on a safe cell, a lifted flag and a flag on an open cell are wasted', () => {
    const { board, at } = started();
    const safe = board.cells.findIndex((c) => !c.mine && c.state === 'hidden');
    const open = board.cells.findIndex((c) => c.state === 'revealed');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'flag', ...at(safe) });
    toggleFlag(board, at(safe).x, at(safe).y);
    observeAchievementMove(tally, board, { type: 'flag', ...at(safe) });
    observeAchievementMove(tally, board, { type: 'flag', ...at(open) });
    // Only the first flag was PUT: the second lifts it, the third lands on an open cell.
    expect(tally).toMatchObject({ flagActions: 3, flagsPlaced: 1, wastedMoves: 3, wrongFlags: 1 });
  });

  it('a dig on a flagged cell and a chord that does nothing are wasted', () => {
    const { board, at } = started();
    const hidden = board.cells.findIndex((c) => c.state === 'hidden');
    toggleFlag(board, at(hidden).x, at(hidden).y);
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(hidden) });
    // A blank opens nothing around it: a chord with no effect.
    const blank = board.cells.findIndex((c) => c.state === 'revealed' && c.adjacent === 0);
    observeAchievementMove(tally, board, { type: 'reveal', ...at(blank) });
    expect(tally).toMatchObject({ flagActions: 0, wastedMoves: 2 });
  });

  it('a dig on a hidden cell is useful, a chord that flags counts as a flag action', () => {
    const { board, at } = started();
    const hidden = board.cells.findIndex((c) => c.state === 'hidden');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(hidden) });
    expect(tally).toMatchObject({ flagActions: 0, wastedMoves: 0 });
    // Open the board until a revealed number has exactly as many hidden neighbours as mines: a chord that flags.
    const winning = honestWin('8601e326fcef5ef936a1c69d6ab6ac41', 2, [9, 16]);
    const play = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    let chorded: ReturnType<typeof createAchievementTally> | null = null;
    for (const m of winning) {
      revealCell(play, m.x, m.y);
      const i = play.cells.findIndex((c, k) => {
        if (c.state !== 'revealed' || c.adjacent === 0) return false;
        const around = [-1, 0, 1].flatMap((dy) =>
          [-1, 0, 1].map((dx) => ({
            x: (k % play.width) + dx,
            y: Math.floor(k / play.width) + dy,
          }))
        );
        const hid = around.filter(
          (p) =>
            p.x >= 0 &&
            p.y >= 0 &&
            p.x < play.width &&
            p.y < play.height &&
            play.cells[p.y * play.width + p.x].state === 'hidden'
        ).length;
        return hid === c.adjacent;
      });
      if (i >= 0) {
        const t = createAchievementTally();
        observeAchievementMove(t, play, { type: 'reveal', ...at(i) });
        chorded = t;
        break;
      }
    }
    // The chord put as many flags as the number had hidden neighbours (every one of them a mine).
    expect(chorded).toMatchObject({ flagActions: 1, wastedMoves: 0 });
    expect((chorded as unknown as { flagsPlaced: number }).flagsPlaced).toBeGreaterThanOrEqual(1);
  });

  it('"Super 8" is seen on any board that holds a safe cell with eight mine neighbours, and only then', () => {
    const { board, at } = started();
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(tally.hasEight).toBe(false);
    // A MINE showing 8 is no "8": the number is a safe cell's.
    const mine = board.cells.findIndex((c) => c.mine);
    board.cells[mine].adjacent = 8;
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(tally.hasEight).toBe(false);
    const safe = board.cells.findIndex((c) => !c.mine && c.state === 'hidden');
    board.cells[safe].adjacent = 8;
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(tally.hasEight).toBe(true);
    // Sticky: a later board that no longer shows it does not take it back.
    board.cells[safe].adjacent = 1;
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(tally.hasEight).toBe(true);
  });

  it('reads "every mine flagged" on the board BEFORE the move, and a partial set is not enough', () => {
    const { board, at } = started();
    const mines = board.cells.map((c, i) => (c.mine ? i : -1)).filter((i) => i >= 0);
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(allMinesFlagged(tally)).toBe(false);
    for (const i of mines.slice(1)) toggleFlag(board, at(i).x, at(i).y);
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(allMinesFlagged(tally)).toBe(false);
    toggleFlag(board, at(mines[0]).x, at(mines[0]).y);
    observeAchievementMove(tally, board, { type: 'reveal', ...at(0) });
    expect(allMinesFlagged(tally)).toBe(true);
    expect(tally.wrongFlags).toBe(0);
  });
});

describe('the judge', () => {
  it('earns only the first step from an unremarkable win, and a NULL fact never earns', () => {
    expect(keys([win(1)])).toEqual(['first_step:0']);
    const unknown = win(1, {
      flagActions: null,
      wastedMoves: null,
      wrongFlags: null,
      allMinesFlagged: null,
      hasEight: null,
      guessCount: null,
    });
    expect(keys([unknown])).toEqual(['first_step:0']);
  });

  it('judges the time tiers strictly: the limit itself earns nothing', () => {
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[0] })])).not.toContain('kachow:1');
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[0] - 1 })])).toContain('kachow:1');
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[2] - 1 })])).toEqual(
      expect.arrayContaining(['kachow:1', 'kachow:2', 'kachow:3'])
    );
  });

  it('"Enjoy ton ban" is under 120 seconds (90 s was unreachable at 3.5 moves a second)', () => {
    expect(keys([win(1, { durationMs: 120_000 })])).not.toContain('ban:0');
    expect(keys([win(1, { durationMs: 119_999 })])).toContain('ban:0');
    // The old limit is inside the new one: 100 s earns it now.
    expect(keys([win(1, { durationMs: 100_000 })])).toContain('ban:0');
  });

  it('"Super 8" needs a recorded eight on the board: false and NULL earn nothing', () => {
    expect(keys([win(1, { hasEight: true })])).toContain('super8:0');
    expect(keys([win(1, { hasEight: false })])).not.toContain('super8:0');
    expect(keys([win(1, { hasEight: null })])).not.toContain('super8:0');
  });

  it('"Super 8" is credited to the win that held the eight', () => {
    const got = derivedAchievements([win(1), win(2, { hasEight: true })], [], NOW);
    expect(got.find((d) => d.id === 'super8')?.scoreId).toBe('s2');
  });

  it("the long games: one hour is a film, two hours a director's cut", () => {
    expect(keys([win(1, { durationMs: HOUR - 1 })])).not.toContain('film:0');
    expect(keys([win(1, { durationMs: HOUR })])).toContain('film:0');
    expect(keys([win(1, { durationMs: HOUR })])).not.toContain('director:0');
    expect(keys([win(1, { durationMs: 2 * HOUR })])).toEqual(
      expect.arrayContaining(['film:0', 'director:0'])
    );
  });

  it('"Il est 5 heures" is 03:00-05:00 in Paris on a witnessed game, "Le Pic du Midi" 12:00-12:01', () => {
    const at = (h: number, m = 0) => win(1, { verifiedAt: new Date(Date.UTC(2026, 11, 1, h, m)) });
    // Winter: Paris is UTC+1.
    expect(parisHour(at(2).verifiedAt)).toBe(3);
    expect(keys([at(2)])).toContain('paris:0');
    expect(keys([at(3, 59)])).toContain('paris:0');
    expect(keys([at(4)])).not.toContain('paris:0');
    expect(keys([at(1, 59)])).not.toContain('paris:0');
    expect(keys([win(1, { verifiedAt: at(2).verifiedAt, witnessed: false })])).not.toContain(
      'paris:0'
    );
    expect(keys([at(11, 0)])).toContain('midi:0');
    expect(keys([at(11, 1)])).not.toContain('midi:0');
    expect(keys([win(1, { verifiedAt: at(11, 0).verifiedAt, witnessed: null })])).not.toContain(
      'midi:0'
    );
  });

  it('"Gamble" is counted across games, at 1, 5 and 15 guesses', () => {
    expect(GAMBLE_TIERS).toEqual([1, 5, 15]);
    const wins = [win(1, { guessCount: 4 }), win(2, { guessCount: 1 }), win(3, { guessCount: 10 })];
    // Ten guesses in all was gold; it is silver now.
    expect(keys(wins.slice(0, 2).concat(win(3, { guessCount: 5 })))).not.toContain('gamble:3');
    expect(keys(wins.slice(0, 1))).toContain('gamble:1');
    expect(keys(wins.slice(0, 1))).not.toContain('gamble:2');
    expect(keys(wins.slice(0, 2))).toContain('gamble:2');
    expect(keys(wins)).toContain('gamble:3');
  });

  it('the flag ones need a recorded value', () => {
    expect(keys([win(1, { flagActions: 0 })])).toContain('force:0');
    expect(keys([win(1, { wastedMoves: 0 })])).toContain('mission:0');
    expect(keys([win(1, { allMinesFlagged: true })])).toContain('eyes:0');
    expect(keys([win(1, { wrongFlags: 1 })])).toContain('magritte:0');
    expect(keys([win(1, { wrongFlags: 0 })])).not.toContain('magritte:0');
  });

  it('"Vers l\'infini" needs ten wins, not nine', () => {
    const wins = Array.from({ length: 10 }, (_, i) => win(i + 1));
    expect(keys(wins.slice(0, 9))).not.toContain('infinity:1');
    expect(keys(wins)).toContain('infinity:1');
    expect(keys(wins)).not.toContain('infinity:2');
  });

  it('credits the EARLIEST win that justifies an achievement', () => {
    const d = derivedAchievements(
      [win(2, { durationMs: 100_000 }), win(1, { durationMs: 100_000 })],
      [],
      NOW
    );
    expect(d.find((x) => x.id === 'kachow' && x.tier === 3)?.scoreId).toBe('s1');
  });

  describe('the losses', () => {
    it('ten lost games in a row earn "Tu peux le faire", twenty "Je crois en toi", nine nothing', () => {
      expect(keys([], losses(9, OLD, 10 * MIN))).not.toContain('cheer:0');
      expect(keys([], losses(10, OLD, 10 * MIN))).toContain('cheer:0');
      expect(keys([], losses(19, OLD, 10 * MIN))).not.toContain('believe:0');
      expect(keys([], losses(20, OLD, 10 * MIN))).toContain('believe:0');
    });

    it('a win in the middle resets the run, in the order the games BEGAN', () => {
      const first = losses(9, OLD, 10 * MIN);
      const between = win(1, {
        verifiedAt: new Date(OLD.getTime() + 95 * MIN),
        durationMs: 5 * MIN,
      });
      const after = losses(9, new Date(OLD.getTime() + 100 * MIN), 10 * MIN);
      expect(keys([between], [...first, ...after])).not.toContain('cheer:0');
      expect(keys([], [...first, ...after])).toContain('cheer:0');
    });

    it('"Mine de rien" is a win right after ten losses in a row, credited to that win', () => {
      const run = losses(10, OLD, 10 * MIN);
      const winAt = win(1, {
        verifiedAt: new Date(OLD.getTime() + 110 * MIN),
        durationMs: 5 * MIN,
      });
      expect(keys([winAt], run)).toContain('phoenix:0');
      expect(derivedAchievements([winAt], run, NOW).find((d) => d.id === 'phoenix')?.scoreId).toBe(
        's1'
      );
      expect(keys([winAt], run.slice(1))).not.toContain('phoenix:0');
    });

    it('a game is judged lost only once a later game began or the accepted win length has passed', () => {
      const started = new Date(NOW.getTime() - 2 * HOUR - 10 * MIN);
      const prior = losses(9, OLD, 10 * MIN);
      // Running for 2 h 10: a win can still arrive (it is accepted up to 6 h), so no tenth loss yet.
      expect(keys([], [...prior, loss(started)])).not.toContain('cheer:0');
      // Past the accepted window, with no later game: lost.
      const old = new Date(NOW.getTime() - ACCEPTED_WIN_MS - MIN);
      expect(keys([], [...prior, loss(old)])).toContain('cheer:0');
    });

    it('a game still being played is not a loss yet; one another game followed is', () => {
      const recent = [loss(new Date(NOW.getTime() - 30 * MIN))];
      expect(keys([], [...losses(9, OLD, 10 * MIN), ...recent])).not.toContain('cheer:0');
      const next = win(1, { verifiedAt: new Date(NOW.getTime() - 5 * MIN), durationMs: 2 * MIN });
      expect(keys([next], [...losses(9, OLD, 10 * MIN), ...recent])).toContain('cheer:0');
    });

    it('a hundred lost games earn "On n\'est pas bien la", a thousand "Meme ma grand-mere"', () => {
      expect(keys([], losses(99, OLD, 5 * MIN))).not.toContain('chill:0');
      expect(keys([], losses(100, OLD, 5 * MIN))).toContain('chill:0');
      expect(keys([], losses(999, OLD, 5 * MIN))).not.toContain('granny:0');
      expect(keys([], losses(1000, OLD, 5 * MIN))).toContain('granny:0');
    });
  });

  describe('the play time', () => {
    it('counts a loss for the span to the next game, never more than two hours', () => {
      const lost = loss(OLD);
      const after = (gap: number) =>
        win(1, { verifiedAt: new Date(OLD.getTime() + gap + 10 * MIN), durationMs: 10 * MIN });
      // 30 minutes of loss + a ten minute win: under the first hour.
      expect(keys([after(30 * MIN)], [lost])).not.toContain('brain:1');
      // A loss followed 12 hours later counts the cap (2 h), not 12 h.
      expect(keys([after(12 * HOUR)], [lost])).toContain('brain:1');
      expect(keys([after(12 * HOUR)], [lost])).not.toContain('brain:2');
    });

    it('an excluded game is a boundary: it caps the span of the loss before it and credits nothing itself', () => {
      const lost = loss(OLD);
      // The excluded win began ten minutes after the loss: the loss lasted ten minutes, not the two-hour cap.
      const boundary = win(1, {
        verifiedAt: new Date(OLD.getTime() + 20 * MIN),
        durationMs: 10 * MIN,
        excluded: true,
      });
      expect(keys([boundary], [lost])).not.toContain('brain:1');
      expect(keys([boundary], [lost])).not.toContain('first_step:0');
      // Left out altogether, the same loss would have spanned the cap and over-credited.
      expect(keys([], [lost])).toContain('brain:1');
    });

    it('an excluded win still ends a run of losses, so a late win inside a run never merges two runs', () => {
      const before = losses(5, OLD, 10 * MIN);
      const after = losses(5, new Date(OLD.getTime() + 100 * MIN), 10 * MIN);
      const inside = win(1, {
        verifiedAt: new Date(OLD.getTime() + 95 * MIN),
        durationMs: 5 * MIN,
        excluded: true,
      });
      expect(keys([inside], [...before, ...after])).not.toContain('cheer:0');
      expect(keys([], [...before, ...after])).toContain('cheer:0');
    });

    it('wins add up to the tiers, and a hundred hours is "Boudier tier"', () => {
      const wins = [
        win(1, { durationMs: HOUR }),
        win(2, { durationMs: HOUR, verifiedAt: new Date(OLD) }),
      ];
      expect(keys(wins)).toContain('brain:1');
      const long = Array.from({ length: 50 }, (_, i) =>
        win(i, { durationMs: 2 * HOUR, verifiedAt: new Date(OLD.getTime() + i * 3 * HOUR) })
      );
      expect(keys(long)).toContain('boudier:0');
      expect(keys(long.slice(0, 49))).not.toContain('boudier:0');
    });
  });

  describe('the same Paris day', () => {
    const day = (h: number, m = 0) => new Date(Date.UTC(2026, 5, 10, h, m));
    it('ten games in a day, but not across the Paris midnight', () => {
      const same = losses(10, day(8), 20 * MIN);
      expect(keys([], same)).toContain('groundhog:0');
      // 22:30 UTC is 00:30 Paris the next day.
      const split = [...losses(5, day(20), 20 * MIN), ...losses(5, day(22, 30), 20 * MIN)];
      expect(keys([], split)).not.toContain('groundhog:0');
    });

    it('four hours in a day, and three wins in a day', () => {
      const two = [
        win(1, { durationMs: 2 * HOUR, verifiedAt: day(10) }),
        win(2, { durationMs: 2 * HOUR, verifiedAt: day(14) }),
      ];
      expect(keys(two)).toContain('rotk:0');
      expect(keys(two)).not.toContain('peak:0');
      const three = [1, 2, 3].map((n) => win(n, { durationMs: 5 * MIN, verifiedAt: day(8 + n) }));
      expect(keys(three)).toContain('peak:0');
      expect(keys(three.slice(0, 2))).not.toContain('peak:0');
    });
  });

  describe('the last two', () => {
    const everyTop = CATALOGUE.filter((d) => d.tiers > 0).map((d) => `${d.id}:${d.tiers}`);
    const everyOther = CATALOGUE.filter((d) => d.id !== 'anypct' && d.id !== 'goldmine').map((d) =>
      d.tiers > 0 ? `${d.id}:${d.tiers}` : `${d.id}:0`
    );
    it('"Mine d\'or" is every tiered achievement at its gold', () => {
      expect(keys([], [], everyTop)).toContain('goldmine:0');
      expect(keys([], [], everyTop.slice(1))).not.toContain('goldmine:0');
    });

    it('"Any%" is every other achievement, and one short is not enough', () => {
      expect(keys([], [], everyOther)).toContain('anypct:0');
      expect(keys([], [], everyOther.slice(1))).not.toContain('anypct:0');
    });

    it('"Any%" held before "You\'ll be back" existed does not ask for it, and a newcomer to the meta does', () => {
      const lacking = everyOther.filter((id) => id !== 'youllbeback:0');
      const before = new Date('2026-12-10T10:00:00Z');
      expect(keys([], [], lacking, before)).toContain('anypct:0');
      // Nobody holds it yet: the whole catalogue, the newcomer included, is asked for.
      expect(keys([], [], lacking, null)).not.toContain('anypct:0');
      // Earned after the entry joined (2026-12-18 in this table): it is asked for, whatever day that was.
      expect(keys([], [], lacking, new Date('2026-12-20T10:00:00Z'))).not.toContain('anypct:0');
      expect(keys([], [], lacking, new Date('2026-12-18T08:59:00Z'))).toContain('anypct:0');
    });

    it('"Any%" is still revoked when what it counted goes (a removed score), whatever its date', () => {
      const before = new Date('2026-12-10T10:00:00Z');
      const lacking = everyOther.filter((id) => id !== 'youllbeback:0' && id !== 'topgun:0');
      expect(keys([], [], lacking, before)).not.toContain('anypct:0');
    });
  });

  it('the secret ones are the nine of the owner and only those', () => {
    expect([...SECRET_ACHIEVEMENT_IDS].sort()).toEqual(
      ['ban', 'chief', 'lounes', 'midi', 'og', 'paris', 'super8', 'tchao', 'trap'].sort()
    );
    expect(isSecretAchievement('kachow')).toBe(false);
    expect(CATALOGUE).toHaveLength(37);
  });
});

interface Standing {
  best_score_id?: string | null;
  players: number;
  ahead: number;
  not_behind: number;
}

/**
 * An in-memory stand-in for the statement shapes the service issues, and the finders. A transaction is a
 * numbered session: the advisory-lock statement takes a per-player mutex that the session holds until its
 * transaction function ends (as `pg_advisory_xact_lock` does), and every statement is journaled with its session so a
 * spec can tell whether two transactions interleaved. The event queries are told apart by their `ach:x` comment tag.
 */
function build(
  opts: {
    banned?: Set<string>;
    overall?: Standing;
    promo?: Standing;
    back?: boolean;
  } = {}
) {
  const scoreRows = new Map<string, MinesweeperScore>();
  const challengeRows = new Map<string, MinesweeperChallenge>();
  const rows = new Map<string, MinesweeperAchievement>();
  const k = (u: string, a: string, t: number) => `${u}|${a}|${t}`;
  const queries: string[] = [];
  const journal: string[] = [];
  const failOn = { find: false };
  /** Per-player mutex: the tail of the chain of sessions waiting for the lock. */
  const lockTails = new Map<string, Promise<void>>();
  let sessions = 0;

  const makeEm = (session: string, release: Array<() => void>, held: Set<string>) => {
    const em = {
      find: async (entity: unknown, { where }: { where: { userId: string } }) => {
        journal.push(`${session}:find`);
        if (failOn.find) throw new Error('database down');
        // Yield, as a real round trip does: this is where an unlocked interleaving would happen.
        await Promise.resolve();
        if (entity === MinesweeperScore)
          return [...scoreRows.values()].filter((s) => s.userId === where.userId);
        if (entity === MinesweeperChallenge)
          return [...challengeRows.values()].filter((c) => c.userId === where.userId);
        return [...rows.values()].filter((r) => r.userId === where.userId);
      },
      findOne: async (
        entity: unknown,
        { where }: { where: { id?: string; challengeId?: string } }
      ) => {
        if (entity === MinesweeperScore)
          return [...scoreRows.values()].find((s) => s.challengeId === where.challengeId) ?? null;
        return challengeRows.get(where.id as string) ?? null;
      },
      query: async (sql: string, params: unknown[] = []) => {
        queries.push(sql);
        if (sql.includes('pg_advisory_xact_lock')) {
          const key = params[0] as string;
          if (held.has(key)) return [];
          const previous = lockTails.get(key) ?? Promise.resolve();
          let free!: () => void;
          lockTails.set(
            key,
            new Promise<void>((resolve) => {
              free = resolve;
            })
          );
          await previous;
          held.add(key);
          release.push(free);
          journal.push(`${session}:lock`);
          return [];
        }
        journal.push(`${session}:query`);
        await Promise.resolve();
        if (sql.includes('INSERT INTO minesweeper_achievements')) {
          const [userId, id, tier, scoreId, at] = params as [
            string,
            string,
            number,
            string | null,
            Date | null | undefined,
          ];
          if (rows.has(k(userId, id, tier))) return [];
          rows.set(k(userId, id, tier), {
            userId,
            achievement: id,
            tier,
            scoreId,
            earnedAt: at ?? new Date('2026-12-15T10:00:00Z'),
          } as MinesweeperAchievement);
          return [{ achievement: id }];
        }
        if (sql.includes('UPDATE minesweeper_achievements SET "scoreId"')) {
          const [u, a, t, sid] = params as [string, string, number, string];
          const row = rows.get(k(u, a, t));
          if (row) row.scoreId = sid;
          return [];
        }
        if (sql.includes('DELETE FROM minesweeper_achievements')) {
          const [u, a, t] = params as [string, string, number];
          rows.delete(k(u, a, t));
          return [];
        }
        // The epochs of the catalogue (a holder of the meta only): none in this fake, every entry is old.
        if (sql.includes('FROM minesweeper_catalogue_epochs')) return [];
        // The current-standing events (a settle) are judged on the stored scores, which this fake does not hold.
        if (sql.includes('/* ach:current-best */')) return [];
        if (sql.includes('/* ach:back */')) return opts.back ? [{ id: params[1] }] : [];
        if (sql.includes('/* ach:overall */'))
          return opts.overall
            ? [{ ...opts.overall, best_score_id: opts.overall.best_score_id ?? params[1] }]
            : [];
        if (sql.includes('/* ach:promo */'))
          return opts.promo
            ? [{ ...opts.promo, best_score_id: opts.promo.best_score_id ?? params[1] }]
            : [];
        if (sql.includes('FROM minesweeper_bans'))
          return opts.banned?.has(params[0] as string) ? [{ '?column?': 1 }] : [];
        throw new Error(`unexpected sql ${sql}`);
      },
    };
    return em;
  };
  /** A session that is never a transaction (a lock taken on it is never released). */
  const manager = {
    ...makeEm('m', [], new Set()),
    transaction: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      const session = `t${++sessions}`;
      const release: Array<() => void> = [];
      try {
        return await fn(makeEm(session, release, new Set()));
      } finally {
        for (const r of release) r();
      }
    },
  };
  const repo = {
    manager,
    find: async ({ where }: { where: { userId: string; achievement?: string } }) =>
      [...rows.values()].filter(
        (r) =>
          r.userId === where.userId &&
          (where.achievement === undefined || r.achievement === where.achievement)
      ),
  };
  const service = new MinesweeperAchievementsService(
    repo as unknown as Repository<MinesweeperAchievement>
  );
  const addScore = (n: number, over: Partial<MinesweeperScore> = {}, userId = 'u1') => {
    const w = win(n, { durationMs: over.durationMs });
    const s = {
      id: `s${n}`,
      challengeId: `c${n}`,
      userId,
      durationMs: w.durationMs,
      verifiedAt: w.verifiedAt,
      witnessed: true,
      guessCount: 0,
      flagActions: 3,
      wastedMoves: 2,
      wrongFlags: 0,
      allMinesFlagged: false,
      hasEight: false,
      ...over,
    } as MinesweeperScore;
    scoreRows.set(s.id, s);
    challengeRows.set(`c${n}`, {
      id: `c${n}`,
      userId,
      playedAt: w.startedAt,
      status: 'submitted',
    } as MinesweeperChallenge);
    return s;
  };
  const addChallenge = (id: string, over: Partial<MinesweeperChallenge> = {}, userId = 'u1') => {
    const c = {
      id,
      userId,
      playedAt: new Date('2026-06-01T10:00:00Z'),
      status: 'expired',
      ...over,
    } as MinesweeperChallenge;
    challengeRows.set(id, c);
    return c;
  };
  /** The database's `ON DELETE SET NULL`: a removed score leaves the rows it credited, credited to nothing. */
  const removeScore = (id: string) => {
    scoreRows.delete(id);
    for (const row of rows.values()) if (row.scoreId === id) row.scoreId = null;
  };
  return {
    service,
    scoreRows,
    rows,
    queries,
    journal,
    addScore,
    addChallenge,
    challengeRows,
    failOn,
    manager,
    removeScore,
  };
}

const ids = (list: Array<{ id: string; tier: number }>) =>
  list.map((a) => `${a.id}:${a.tier}`).sort();

describe('the award', () => {
  it('is idempotent: the second pass inserts nothing and announces nothing', async () => {
    const { service, addScore, rows } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    const first = await service.reconcile('u1');
    expect(ids(first)).toEqual([
      'ban:0',
      'first_step:0',
      'force:0',
      'kachow:1',
      'kachow:2',
      'kachow:3',
    ]);
    const size = rows.size;
    expect(await service.reconcile('u1')).toEqual([]);
    expect(rows.size).toBe(size);
  });

  it('announces only what the new win adds', async () => {
    const { service, addScore } = build();
    addScore(1, { guessCount: 1 });
    expect(ids(await service.judgeNewWin('u1', 's1'))).toEqual(['first_step:0', 'gamble:1']);
    addScore(2, { guessCount: 0, durationMs: 100_000 });
    const second = ids(await service.judgeNewWin('u1', 's2'));
    expect(second).toEqual(expect.arrayContaining(['kachow:1', 'kachow:2', 'kachow:3']));
    expect(second).not.toContain('first_step:0');
  });

  it('credits older wins silently: the banner of a new win names only what that win earned', async () => {
    const { service, addScore, rows } = build();
    // Two wins that predate the achievements: no row holds anything yet.
    addScore(1, { guessCount: 1 });
    addScore(2, { guessCount: 1 });
    addScore(3, { guessCount: 0, durationMs: 100_000 });
    const announced = ids(await service.judgeNewWin('u1', 's3'));
    expect(announced).toEqual(expect.arrayContaining(['kachow:1', 'kachow:2', 'kachow:3']));
    expect(announced).not.toContain('first_step:0');
    expect(announced).not.toContain('gamble:1');
    // The older credit is held all the same, credited to its own win.
    expect(rows.get('u1|first_step|0')?.scoreId).toBe('s1');
    expect(rows.has('u1|gamble|1')).toBe(true);
  });

  it('a win judged inside a run of losses over-credits nothing, so nothing is revoked after it', async () => {
    const { service, addScore, addChallenge, rows } = build();
    const warn = Logger.prototype.warn as unknown as jest.Mock;
    warn.mockClear();
    for (let i = 0; i < 5; i++) {
      addChallenge(`b${i}`, { playedAt: new Date(Date.UTC(2026, 11, 1, 11, i * 5)) });
      addChallenge(`a${i}`, { playedAt: new Date(Date.UTC(2026, 11, 1, 12, 10 + i * 5)) });
    }
    addScore(1, { durationMs: 700_000 });
    await service.judgeNewWin('u1', 's1');
    expect(rows.has('u1|cheer|0')).toBe(false);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('revoked'))).toEqual([]);
  });

  it('dates a caught-up credit by the win that earned it, not by the day of the read', async () => {
    const { service, addScore, rows } = build();
    const october = addScore(1, { verifiedAt: new Date('2026-10-05T09:00:00Z') });
    await service.view('u1', undefined, 'fr', true);
    expect(rows.get('u1|first_step|0')?.earnedAt.toISOString()).toBe(
      october.verifiedAt.toISOString()
    );
  });

  it('a declaration announces only what its own game earned, older credits stay silent', async () => {
    const { service, addScore, addChallenge, rows } = build();
    addScore(1, { guessCount: 1 });
    for (let i = 0; i < 9; i++) {
      addChallenge(`l${i}`, { playedAt: new Date(Date.UTC(2026, 5, 1, 10 + i, 0)) });
    }
    // The tenth loss is the declared game: it is what earns "cheer", the older win's credits are silent.
    addChallenge('l9', { playedAt: new Date(Date.UTC(2026, 5, 1, 19, 0)) });
    const announced = ids(await service.declare('u1', 'tchao', 'l9'));
    expect(announced).toContain('tchao:0');
    expect(announced).toContain('cheer:0');
    expect(announced).not.toContain('first_step:0');
    expect(rows.has('u1|first_step|0')).toBe(true);
  });

  it('a read of the player own achievements credits the older wins without any game', async () => {
    const { service, addScore } = build();
    addScore(1, { guessCount: 1 });
    addScore(2, { durationMs: 100_000 });
    // A plain read changes nothing; the player's own read settles first.
    expect((await service.view('u1')).earned).toEqual([]);
    const own = (await service.view('u1', undefined, 'fr', true)).earned.map((e) => e.id);
    expect(own).toEqual(expect.arrayContaining(['first_step', 'gamble', 'kachow']));
    // And a second one finds nothing new (idempotent).
    const again = (await service.view('u1', undefined, 'fr', true)).earned.map((e) => e.id);
    expect(again.sort()).toEqual(own.sort());
  });

  it('a removed score revokes what only it justified and keeps what another still does', async () => {
    const { service, addScore, rows, removeScore } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    addScore(2, { durationMs: 250_000, flagActions: 3 });
    await service.reconcile('u1');
    expect(rows.has('u1|kachow|3')).toBe(true);
    expect(rows.has('u1|force|0')).toBe(true);
    removeScore('s1');
    await service.reconcile('u1');
    expect(rows.has('u1|kachow|3')).toBe(false);
    expect(rows.has('u1|force|0')).toBe(false);
    // s2 (250 s) still justifies bronze and silver.
    expect(rows.get('u1|kachow|2')?.scoreId).toBe('s2');
    expect(rows.get('u1|kachow|1')?.scoreId).toBe('s2');
  });

  it('keeps `earnedAt` when the credited score is removed and another win still justifies it', async () => {
    const { service, addScore, rows, removeScore } = build();
    addScore(1, { durationMs: 100_000 });
    addScore(2, { durationMs: 250_000 });
    await service.reconcile('u1');
    rows.get('u1|kachow|1')!.earnedAt = new Date('2026-11-01T08:00:00Z');
    removeScore('s1');
    expect(rows.get('u1|kachow|1')?.scoreId).toBeNull();
    await service.reconcile('u1');
    expect(rows.get('u1|kachow|1')?.scoreId).toBe('s2');
    expect(rows.get('u1|kachow|1')?.earnedAt.toISOString()).toBe('2026-11-01T08:00:00.000Z');
  });

  it('counts the lost games of the challenges table, and a rejected or unstarted one is no loss', async () => {
    const { service, addChallenge, rows } = build();
    for (let i = 0; i < 9; i++) {
      addChallenge(`l${i}`, { playedAt: new Date(Date.UTC(2026, 5, 1, 10 + i, 0)) });
    }
    addChallenge('rej', { status: 'rejected', playedAt: new Date(Date.UTC(2026, 5, 1, 9, 0)) });
    addChallenge('never', { playedAt: null });
    await service.reconcile('u1');
    expect(rows.has('u1|cheer|0')).toBe(false);
    addChallenge('l9', { playedAt: new Date(Date.UTC(2026, 5, 1, 19, 0)) });
    await service.reconcile('u1');
    expect(rows.has('u1|cheer|0')).toBe(true);
  });

  it('a history achievement is revoked when what justified it is gone', async () => {
    const { service, addChallenge, challengeRows, rows } = build();
    for (let i = 0; i < 10; i++) {
      addChallenge(`l${i}`, { playedAt: new Date(Date.UTC(2026, 5, 1, 10 + i)) });
    }
    await service.reconcile('u1');
    expect(rows.has('u1|cheer|0')).toBe(true);
    challengeRows.delete('l0');
    await service.reconcile('u1');
    expect(rows.has('u1|cheer|0')).toBe(false);
  });

  it('a gold "Gamble" held at 10 guesses is revoked by the next reconcile, silently, and silver stays', async () => {
    const { service, addScore, rows } = build();
    addScore(1, { guessCount: 12 });
    const stamp = new Date('2026-12-10T10:00:00Z');
    for (const tier of [1, 2, 3])
      rows.set(`u1|gamble|${tier}`, {
        userId: 'u1',
        achievement: 'gamble',
        tier,
        scoreId: 's1',
        earnedAt: stamp,
      } as MinesweeperAchievement);
    const warn = Logger.prototype.warn as unknown as jest.Mock;
    warn.mockClear();
    const unlocked = await service.reconcile('u1');
    expect(ids(unlocked)).not.toContain('gamble:3');
    expect(rows.has('u1|gamble|3')).toBe(false);
    expect(rows.has('u1|gamble|2')).toBe(true);
    expect(rows.get('u1|gamble|2')?.earnedAt).toBe(stamp);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(
      expect.arrayContaining([expect.stringMatching(/revoked user=u1 id=gamble tier=3/)])
    );
  });

  it('a failure of the award never fails the win', async () => {
    const { service, addScore, failOn } = build();
    addScore(1);
    failOn.find = true;
    await expect(service.judgeNewWin('u1', 's1')).resolves.toEqual([]);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('reconciles inside the given transaction manager', async () => {
    const { service, addScore, manager } = build();
    addScore(1, { durationMs: 100_000 });
    const spy = jest.spyOn(manager, 'query');
    await service.reconcile('u1', manager as never);
    expect(spy).toHaveBeenCalled();
  });
});

describe('the rank events', () => {
  it('"I will be back" is a win that beats the player\'s own earlier best', async () => {
    const { service, addScore, rows } = build({ back: true });
    addScore(1);
    addScore(2, { durationMs: 500_000 });
    expect(ids(await service.judgeNewWin('u1', 's2'))).toContain('back:0');
    expect(rows.get('u1|back|0')?.scoreId).toBe('s2');
    const none = build();
    none.addScore(1);
    expect(ids(await none.service.judgeNewWin('u1', 's1'))).not.toContain('back:0');
  });

  it('"Top Gun" is the first ten, credited to the best score of that moment', async () => {
    const { service, addScore, rows } = build({
      overall: { players: 30, ahead: 9, not_behind: 5, best_score_id: undefined },
    });
    addScore(1);
    expect(ids(await service.judgeNewWin('u1', 's1'))).toContain('topgun:0');
    expect(rows.get('u1|topgun|0')?.scoreId).toBe('s1');
    const eleven = build({ overall: { players: 30, ahead: 10, not_behind: 5 } });
    eleven.addScore(1);
    expect(ids(await eleven.service.judgeNewWin('u1', 's1'))).not.toContain('topgun:0');
  });

  it('"Je suis le roi du monde" needs the first place and a rival', async () => {
    for (const [overall, wanted] of [
      [{ players: 3, ahead: 0, not_behind: 0 }, true],
      [{ players: 3, ahead: 0, not_behind: 1 }, false],
      [{ players: 1, ahead: 0, not_behind: 0 }, false],
    ] as const) {
      const { service, addScore } = build({ overall });
      addScore(1);
      expect(ids(await service.judgeNewWin('u1', 's1')).includes('king:0')).toBe(wanted);
    }
  });

  it('"Il ne peut en rester qu\'un" is the first of the promo, with a rival', async () => {
    for (const [promo, wanted] of [
      [{ players: 3, ahead: 0, not_behind: 0 }, true],
      [{ players: 3, ahead: 0, not_behind: 2 }, false],
      [{ players: 1, ahead: 0, not_behind: 0 }, false],
    ] as const) {
      const { service, addScore } = build({ promo });
      addScore(1);
      expect(ids(await service.judgeNewWin('u1', 's1')).includes('highlander:0')).toBe(wanted);
    }
  });

  it('an event is kept by derivation and ended only by the removal of its own score', async () => {
    const { service, addScore, rows, removeScore } = build({
      promo: { players: 3, ahead: 0, not_behind: 0 },
    });
    addScore(1);
    await service.judgeNewWin('u1', 's1');
    await service.reconcile('u1');
    expect(rows.has('u1|highlander|0')).toBe(true);
    // Judged again (a retry): already earned, announced nothing.
    expect(ids(await service.judgeNewWin('u1', 's1'))).not.toContain('highlander:0');
    removeScore('s1');
    await service.reconcile('u1');
    expect(rows.has('u1|highlander|0')).toBe(false);
  });
});

describe('the rank events of a win that is not the best', () => {
  it('grants "Top Gun" and "Il ne peut en rester qu\'un" only on the win that is the player\'s best then', async () => {
    const { service, addScore, rows } = build({
      overall: { players: 3, ahead: 0, not_behind: 1, best_score_id: 's1' },
      promo: { players: 3, ahead: 0, not_behind: 0, best_score_id: 's1' },
    });
    addScore(2);
    // The standing says the best is s1: s2 is a slower win of the same player.
    await service.judgeNewWin('u1', 's2');
    expect(rows.has('u1|topgun|0')).toBe(false);
    expect(rows.has('u1|highlander|0')).toBe(false);
  });
});

describe('the accepted win length', () => {
  it('is six hours, the value the submit DTO and the move packing bound', () => {
    expect(ACCEPTED_WIN_MS).toBe(21_600_000);
    expect(DECLARE_EVENTS.loss_note).toBe('trap');
  });

  it('a game running at 2 h 10 with a declare in between, then won at 5 h, is never a loss and nothing is revoked', async () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const { service, addChallenge, scoreRows, challengeRows, rows, queries } = build();
    // Nine finished losses: a tenth would earn "Tu peux le faire" (the run of ten).
    for (let i = 0; i < 9; i++) {
      addChallenge(`l${i}`, { playedAt: new Date(start.getTime() - (10 - i) * 20 * MIN) });
    }
    addChallenge('run', { playedAt: start, status: 'played' });
    jest.useFakeTimers({ now: new Date(start.getTime() + 2 * HOUR + 10 * MIN) });
    try {
      // The declare reconciles: the game is 2 h 10 old and undecided, never the tenth loss.
      await service.declare('u1', 'chief', 'run');
      expect(rows.has('u1|cheer|0')).toBe(false);
      jest.setSystemTime(new Date(start.getTime() + 5 * HOUR));
      scoreRows.set('sw', {
        id: 'sw',
        challengeId: 'run',
        userId: 'u1',
        durationMs: 5 * HOUR,
        verifiedAt: new Date(start.getTime() + 5 * HOUR),
        witnessed: true,
        guessCount: 0,
        flagActions: 3,
        wastedMoves: 2,
        wrongFlags: 0,
        allMinesFlagged: false,
        hasEight: false,
      } as MinesweeperScore);
      (challengeRows.get('run') as MinesweeperChallenge).status = 'submitted';
      await service.judgeNewWin('u1', 'sw');
    } finally {
      jest.useRealTimers();
    }
    expect(rows.has('u1|cheer|0')).toBe(false);
    expect(rows.has('u1|chief|0')).toBe(true);
    expect(queries.some((q) => q.includes('DELETE FROM minesweeper_achievements'))).toBe(false);
  });
});

describe('the declarations of the phone', () => {
  it('answers at once for an id already held: no read of the challenge, no lock', async () => {
    const { service, addChallenge, queries } = build();
    addChallenge('c9');
    await service.declare('u1', 'chief', 'c9');
    const before = queries.length;
    expect(await service.declare('u1', 'chief', 'ghost')).toEqual([]);
    expect(queries.length).toBe(before);
  });

  it('refuses a loss cause on a challenge that was submitted, rejected or won, but not "chief"', async () => {
    const { service, addChallenge, addScore } = build();
    addChallenge('sub', { status: 'submitted' });
    addChallenge('rej', { status: 'rejected' });
    addScore(5);
    for (const c of ['sub', 'rej', 'c5']) {
      for (const id of ['tchao', 'lounes', 'trap']) {
        await expect(service.declare('u1', id, c)).rejects.toBeInstanceOf(BadRequestException);
      }
    }
    expect(ids(await service.declare('u1', 'chief', 'sub'))).toContain('chief:0');
  });

  it('earns a declared achievement for a started challenge of the caller, and is idempotent', async () => {
    const { service, addChallenge, rows } = build();
    addChallenge('c9');
    expect(ids(await service.declare('u1', 'tchao', 'c9'))).toContain('tchao:0');
    expect(rows.get('u1|tchao|0')?.scoreId).toBeNull();
    expect(await service.declare('u1', 'tchao', 'c9')).toEqual([]);
  });

  it("refuses an id the phone may not declare, a missing challenge, a stranger's and an unstarted one", async () => {
    const { service, addChallenge, rows } = build();
    addChallenge('mine');
    addChallenge('theirs', {}, 'u2');
    addChallenge('idle', { playedAt: null });
    await expect(service.declare('u1', 'kachow', 'mine')).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.declare('u1', 'tchao')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.declare('u1', 'tchao', 'ghost')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.declare('u1', 'tchao', 'theirs')).rejects.toBeInstanceOf(
      NotFoundException
    );
    // The unstarted one is a TYPED, retryable 409 (the first-dig ping may still be on its way), never a verdict.
    const early = await service.declare('u1', 'tchao', 'idle').catch((e: unknown) => e);
    expect(early).toBeInstanceOf(ConflictException);
    expect((early as ConflictException).getResponse()).toMatchObject({
      code: 'challenge_not_started',
    });
    expect(rows.size).toBe(0);
  });

  it('the tutorial and the old Settings entry need no challenge', async () => {
    const { service } = build();
    expect(ids(await service.declare('u1', 'pic_sings'))).toEqual(['pic_sings:0']);
    expect(ids(await service.declare('u1', 'og'))).toEqual(['og:0']);
  });

  it('a declaration is never revoked by a reconcile', async () => {
    const { service, addChallenge, rows } = build();
    addChallenge('c9');
    await service.declare('u1', 'lounes', 'c9');
    await service.reconcile('u1');
    expect(rows.has('u1|lounes|0')).toBe(true);
  });
});

describe('what a client may read', () => {
  it('lists only what is earned, counts the locked secrets and the total, never naming them', async () => {
    const { service, addScore } = build();
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    const view = await service.view('u1');
    expect(view.earned.map((e) => e.id)).toContain('ban');
    expect(view.earned.find((e) => e.id === 'ban')?.secret).toBe(true);
    expect(view.earned.find((e) => e.id === 'kachow')?.secret).toBe(false);
    expect(view.lockedSecrets).toBe(SECRET_ACHIEVEMENT_IDS.length - 1);
    expect(view.total).toBe(CATALOGUE.length);
    expect(Object.keys(view).sort()).toEqual(['earned', 'lockedSecrets', 'total']);
  });

  it("an EARNED secret carries its name and its art in the caller's language, a locked one never does", async () => {
    const { service, addScore } = build();
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    const fr = await service.view('u1', undefined, 'fr');
    const en = await service.view('u1', undefined, 'en');
    expect(fr.earned.find((e) => e.id === 'ban')).toMatchObject({
      label: 'Enjoy ton ban',
      art: SECRET_ART.ban,
    });
    expect(en.earned.find((e) => e.id === 'ban')?.label).toBe('Enjoy your ban');
    // A public achievement has no server text: the client names and draws it.
    expect(fr.earned.find((e) => e.id === 'kachow')).not.toHaveProperty('label');
    expect(fr.earned.find((e) => e.id === 'kachow')).not.toHaveProperty('art');
    expect(fr.earned.find((e) => e.id === 'ban')).not.toHaveProperty('criterion');
    const json = JSON.stringify(fr);
    for (const locked of ['Tchao Pantin', 'Lounès', 'Bah alors', 'OG', 'chief']) {
      expect(json).not.toContain(locked);
    }
  });

  it('a player with nothing earned shows every secret as locked and nothing else', async () => {
    const { service } = build();
    expect(await service.view('u1')).toEqual({
      earned: [],
      lockedSecrets: SECRET_ACHIEVEMENT_IDS.length,
      total: CATALOGUE.length,
    });
  });

  it('another member sees the achievements that tell of defeats too: earned and funny (owner, 2026-12-17); only the numbers stay hidden', async () => {
    const { service, rows } = build();
    for (const id of ['cheer', 'phoenix', 'chill', 'granny', 'tchao', 'first_step']) {
      rows.set(`u1|${id}|0`, {
        userId: 'u1',
        achievement: id,
        tier: 0,
        scoreId: null,
        earnedAt: new Date(),
      } as never);
    }
    const own = (await service.view('u1', 'u1')).earned.map((e) => e.id);
    expect(own).toEqual(expect.arrayContaining(['cheer', 'phoenix', 'chill', 'granny', 'tchao']));
    expect((await service.view('u1', 'viewer')).earned.map((e) => e.id).sort()).toEqual(
      ['chill', 'cheer', 'first_step', 'granny', 'phoenix', 'tchao'].sort()
    );
  });

  it('a banned player shows nothing, and the unban restores it (rows are kept)', async () => {
    const banned = new Set<string>();
    const { service, addScore, rows } = build({ banned });
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    banned.add('u1');
    expect((await service.view('u1', 'viewer')).earned).toEqual([]);
    expect(rows.size).toBeGreaterThan(0);
    banned.delete('u1');
    expect((await service.view('u1', 'viewer')).earned.length).toBeGreaterThan(0);
  });
});

describe('the two writers of a player never interleave', () => {
  /** The sessions that touched the database, in order, with consecutive statements of one session merged. */
  const sessionsOf = (journal: string[]) =>
    journal.map((e) => e.split(':')[0]).filter((t, i, all) => i === 0 || all[i - 1] !== t);

  it('takes the player lock as the FIRST statement of the award transaction', async () => {
    const { service, addScore, journal } = build();
    addScore(1, { durationMs: 100_000 });
    await service.judgeNewWin('u1', 's1');
    expect(journal[0]).toBe('t1:lock');
  });

  it('two concurrent awards run one after the other, never statement by statement', async () => {
    const { service, addScore, journal, rows } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    await Promise.all([service.judgeNewWin('u1', 's1'), service.reconcile('u1')]);
    expect(sessionsOf(journal)).toEqual(['t1', 't2']);
    // The second one found everything inserted by the first and added nothing.
    expect(rows.size).toBe(6);
  });

  it('a removal that holds the lock keeps an award out until it commits', async () => {
    const { service, addScore, journal, manager, removeScore, rows } = build();
    addScore(1, { durationMs: 100_000 });
    await service.reconcile('u1');
    expect(rows.get('u1|kachow|3')?.scoreId).toBe('s1');
    journal.length = 0;
    // The moderator's transaction, as MinesweeperService.removeScore runs it.
    const removal = manager.transaction(async (em) => {
      await service.lockPlayer('u1', em as never);
      await Promise.resolve();
      removeScore('s1');
      await service.reconcile('u1', em as never);
    });
    const award = service.judgeNewWin('u1', 's1');
    await Promise.all([removal, award]);
    // The award read the scores AFTER the removal: it credited nothing to the removed score.
    expect(sessionsOf(journal)).toEqual(['t2', 't3']);
    for (const row of rows.values()) expect(row.scoreId).not.toBe('s1');
  });
});

describe('the text of the secret achievements', () => {
  it('has a name and an art, in both languages, for every secret achievement', () => {
    for (const id of SECRET_ACHIEVEMENT_IDS) {
      for (const locale of ['fr', 'en'] as const) {
        const text = secretText(id, locale);
        expect(text?.label).toBeTruthy();
        expect(text?.art).toContain('<svg');
      }
    }
    expect(secretText('kachow', 'fr')).toBeNull();
  });

  it('answers in English only for an English Accept-Language', () => {
    expect(localeOf('en-GB,en;q=0.9,fr;q=0.8')).toBe('en');
    expect(localeOf('fr-FR,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(localeOf(undefined)).toBe('fr');
  });

  it('decorates only an unlocked secret in the answer of a submit', () => {
    const out = describeUnlocked(
      [
        { id: 'ban', tier: 0 },
        { id: 'kachow', tier: 1 },
      ],
      'en'
    );
    expect(out[0]).toMatchObject({ id: 'ban', label: 'Enjoy your ban' });
    expect(out[1]).toEqual({ id: 'kachow', tier: 1 });
  });
});
