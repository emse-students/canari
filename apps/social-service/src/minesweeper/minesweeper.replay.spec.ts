/**
 * MINESWEEPER REPLAY (owner, 2026-11-17): a won ranked game keeps its timed move log, and a global
 * admin can read it back to judge whether the game was legitimate.
 *
 * What these cases are built to catch, in the order a regression would hurt:
 *  - a log whose timestamps do not describe the game (wrong length, backwards) being ACCEPTED, or
 *    refused without the challenge being stored as rejected;
 *  - a win whose replay could not be stored turning into an error for an honest player;
 *  - the stored log losing its timestamps on the way into the table;
 *  - the replay endpoint answering for a score that has none, or leaving no trace of who read it.
 */
import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { MinesweeperService } from './minesweeper.service';
import type { TimedMove } from './minesweeper.timings';
import { CHALLENGE } from './engine/game';
import { HAND_MS_PER_CELL, handTime, honestWin, readingOrderCheat } from './honest-play.it-fixture';
import type { MinesweeperBan } from './entities/minesweeper-ban.entity';
import type { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import type { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { QueryFailedError } from 'typeorm';
import { packMoves } from './movePacking';
import { noAchievements } from './minesweeper.achievements.stub';
import type { MinesweeperAchievementsService } from './minesweeper.achievements.service';

const seed = '8601e326fcef5ef936a1c69d6ab6ac41';
const [x, y] = [9, 16];

/** A log that clears the generator-2 board of `seed`: the first click, then every cell the numbers tell safe. */
const winningLog = (): TimedMove[] => honestWin(seed, 2, [x, y]);

const challengeRow = (): MinesweeperChallenge =>
  ({
    id: 'challenge-1',
    userId: 'user-1',
    seed,
    width: CHALLENGE.width,
    height: CHALLENGE.height,
    mineCount: CHALLENGE.mineCount,
    startedAt: new Date(Date.now() - 3_600_000),
    expiresAt: new Date(Date.now() + 3_600_000),
    status: 'open',
    generatorVersion: 2,
  }) as MinesweeperChallenge;

function build(achievements: MinesweeperAchievementsService = noAchievements) {
  const savedChallenges: Array<Partial<MinesweeperChallenge>> = [];
  const savedReplays: Array<Partial<MinesweeperReplay>> = [];
  const storedScores = new Map<string, MinesweeperScore>();
  const challenges = {
    findOne: jest.fn(),
    save: jest.fn(
      async (row: Partial<MinesweeperChallenge>) => void savedChallenges.push({ ...row })
    ),
    create: jest.fn((row: Partial<MinesweeperChallenge>) => ({ id: 'new', ...row })),
    query: jest.fn(async (..._args: unknown[]): Promise<unknown> => [[], 0]),
    manager: {
      transaction: async <T>(work: (m: typeof em) => Promise<T>): Promise<T> => {
        const before = savedChallenges.length;
        try {
          return await work(em);
        } catch (e) {
          savedChallenges.length = before; // rolled back
          throw e;
        }
      },
    },
  };
  // The transaction a verified win is written in: the status and the score, or neither.
  const failScoreSave: { error: Error | null } = { error: null };
  /** What the per-user advisory lock was asked for, in order with the saves and the count. */
  const events: string[] = [];
  const em = {
    query: async (sql: string, params: unknown[]): Promise<unknown> => {
      if (/pg_advisory_xact_lock/.test(sql)) {
        events.push(`lock ${String(params[0])}`);
        return [];
      }
      events.push('count');
      return challenges.query(sql, params);
    },
    save: async (entity: unknown, row: never) => {
      if (entity === MinesweeperScore) {
        if (failScoreSave.error) throw failScoreSave.error;
        return scores.save(row);
      }
      events.push('save');
      return challenges.save(row);
    },
  };
  const scores = {
    create: (row: Partial<MinesweeperScore>) => ({ id: 'score-1', ...row }) as MinesweeperScore,
    save: jest.fn(async (row: MinesweeperScore) => void storedScores.set(row.id, row)),
    // By id, or - as `getPersonalBest` asks - a player's fastest score.
    findOne: jest.fn(
      async ({ where }: { where: { id?: string; userId?: string; challengeId?: string } }) =>
        where.id
          ? (storedScores.get(where.id) ?? null)
          : where.challengeId
            ? ([...storedScores.values()].find(
                (sc) => sc.challengeId === where.challengeId && sc.userId === where.userId
              ) ?? null)
            : ([...storedScores.values()]
                .filter((sc) => sc.userId === where.userId)
                .sort((a, b) => a.durationMs - b.durationMs)[0] ?? null)
    ),
    query: jest.fn(async (sql: string): Promise<unknown[]> =>
      sql.includes('"displayName"') ? [{ displayName: ' Ada ' }] : [{ cnt: 0 }]
    ),
  };
  const replays = {
    create: (row: Partial<MinesweeperReplay>) => row as MinesweeperReplay,
    save: jest.fn(async (row: Partial<MinesweeperReplay>) => void savedReplays.push(row)),
    findOne: jest.fn(),
  };
  // A ban is a row the next read counts: `ban()` writes it, `isBanned()` finds it.
  const bannedUsers = new Set<string>();
  const bans = {
    create: (row: Partial<MinesweeperBan>) => row as MinesweeperBan,
    save: jest.fn(async (row: Partial<MinesweeperBan>) => void bannedUsers.add(row.userId!)),
    count: async ({ where }: { where: { userId: string } }) =>
      bannedUsers.has(where.userId) ? 1 : 0,
    // The ban and its journal row share one transaction (decision 13).
    manager: {
      transaction: async (work: (m: unknown) => Promise<void>) =>
        work({
          save: (row: Partial<MinesweeperBan>) => bans.save(row),
          query: async () => [],
        }),
    },
  };
  const service = new MinesweeperService(
    challenges as unknown as Repository<MinesweeperChallenge>,
    scores as unknown as Repository<MinesweeperScore>,
    bans as unknown as Repository<MinesweeperBan>,
    replays as unknown as Repository<MinesweeperReplay>,
    achievements
  );
  return {
    service,
    challenges,
    scores,
    replays,
    savedChallenges,
    events,
    savedReplays,
    storedScores,
    failScoreSave,
  };
}

describe('submitting a timed log', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('stores what the replay saw of the win and announces what the award unlocks', async () => {
    const judgeNewWin = jest.fn(async () => [{ id: 'pacifist', tier: 0 }]);
    const { service, challenges, storedScores } = build({
      judgeNewWin,
    } as unknown as MinesweeperAchievementsService);
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    // An honest log: no guess, no flag, no useless tap. The server wrote it, not the client.
    expect(storedScores.get('score-1')).toMatchObject({
      guessCount: 0,
      flagActions: 0,
      wastedMoves: 0,
    });
    expect(judgeNewWin).toHaveBeenCalledWith('user-1', 'score-1');
    expect(result).toMatchObject({ achievements: [{ id: 'pacifist', tier: 0 }] });
    expect(storedScores.get('score-1')?.bbbv).toBeGreaterThan(0);
  }, 60_000);

  it('a win replaces a loss summary already held for its challenge, so the game is never counted twice', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    const deletes = challenges.query.mock.calls.filter((c) =>
      String(c[0]).includes('DELETE FROM minesweeper_loss_summaries')
    );
    expect(deletes).toHaveLength(1);
    expect(deletes[0][1]).toEqual(['challenge-1']);
  }, 60_000);

  it('a rejected log is judged for nothing', async () => {
    const judgeNewWin = jest.fn(async () => []);
    const { service, challenges } = build({
      judgeNewWin,
    } as unknown as MinesweeperAchievementsService);
    challenges.findOne.mockResolvedValue(challengeRow());
    await expect(
      service.submit('user-1', 'challenge-1', {
        moves: winningLog().slice(0, 3),
        claimedDurationMs: 80,
      })
    ).rejects.toBeDefined();
    expect(judgeNewWin).not.toHaveBeenCalled();
  }, 60_000);

  it('stores the log WITH its timestamps next to the score', async () => {
    const { service, challenges, savedReplays } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    const claimedDurationMs = moves[moves.length - 1].t;
    const result = await service.submit('user-1', 'challenge-1', { moves, claimedDurationMs });
    expect(result.accepted).toBe(true);
    expect(savedReplays).toHaveLength(1);
    expect(savedReplays[0].scoreId).toBe('score-1');
    expect(savedReplays[0].packedMoves).toBe(packMoves(moves));
    expect(savedReplays[0].moves).toBeNull();
  }, 60_000);

  it('does not fail an honest win because its replay could not be stored, and says so', async () => {
    const { service, challenges, replays } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.save.mockRejectedValueOnce(new Error('disk full'));
    const moves = winningLog();
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(result.accepted).toBe(true);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('replay not stored score=score-1')
    );
  }, 60_000);

  it.each([
    ['ends before the claimed length', (m: TimedMove[]) => m, 1],
    ['runs backwards', (m: TimedMove[]) => m.map((mv, i) => (i === 3 ? { ...mv, t: 0 } : mv)), 0],
    [
      'starts after the first dig',
      (m: TimedMove[]) => m.map((mv, i) => (i === 0 ? { ...mv, t: 5 } : mv)),
      0,
    ],
  ])('refuses a log that %s, and stores the challenge as rejected', async (_n, mutate, skew) => {
    const { service, challenges, savedChallenges, savedReplays, storedScores } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = mutate(winningLog());
    await expect(
      service.submit('user-1', 'challenge-1', {
        moves,
        claimedDurationMs: moves[moves.length - 1].t + skew,
      })
    ).rejects.toThrow(/timings/);
    expect(savedChallenges[savedChallenges.length - 1]?.status).toBe('rejected');
    expect(savedReplays).toHaveLength(0);
    expect(storedScores.size).toBe(0);
  });

  it('answers a second submit of a submitted challenge with the stored score, and warns', async () => {
    const { service, challenges, scores } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    const dto = { moves, claimedDurationMs: moves[moves.length - 1].t };
    const first = await service.submit('user-1', 'challenge-1', dto);
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'submitted' });
    const warn = jest.spyOn(Logger.prototype, 'warn');
    scores.save.mockClear();
    const again = await service.submit('user-1', 'challenge-1', dto);
    expect(again).toMatchObject({
      accepted: true,
      durationMs: first.durationMs,
      moveCount: first.moveCount,
      personalBestMs: first.durationMs,
      isPersonalBest: true,
      previousRank: null,
      ranksGained: 0,
    });
    expect(scores.save).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('resubmit of a submitted challenge'));
  }, 60_000);

  it('refuses another user submit, and a score-less submitted challenge with an unverifiable log', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'submitted' });
    const dto = { moves: winningLog().slice(0, 3), claimedDurationMs: 80 };
    await expect(service.submit('user-1', 'challenge-1', dto)).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.submit('user-2', 'challenge-1', dto)).rejects.toThrow(/Not your/);
  });

  it.each([
    ['past its window', { expiresAt: new Date(Date.now() - 3_600_000) }],
    ['superseded by a later start (labelled expired)', { status: 'expired' as const }],
    [
      'issued long before it was played (a spare)',
      { startedAt: new Date(Date.now() - 86_400_000) },
    ],
  ])(
    'accepts a verified win on a challenge %s, scored by the claimed time',
    async (_n, patch: Partial<MinesweeperChallenge>) => {
      const { service, challenges } = build();
      challenges.findOne.mockResolvedValue({ ...challengeRow(), ...patch });
      const moves = winningLog();
      const claimedDurationMs = moves[moves.length - 1].t;
      const result = await service.submit('user-1', 'challenge-1', { moves, claimedDurationMs });
      expect(result.durationMs).toBe(claimedDurationMs);
    },
    60_000
  );

  it('warns about a late win only for its REAL age: past the challenge window', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({
      ...challengeRow(),
      expiresAt: new Date(Date.now() - 3_600_000),
    });
    const warn = jest.spyOn(Logger.prototype, 'warn');
    warn.mockClear();
    const moves = winningLog();
    await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('late submit accepted'));
  }, 60_000);

  it('logs NO warning for a normal win whose challenge a later start labelled expired', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'expired' });
    const warn = jest.spyOn(Logger.prototype, 'warn');
    warn.mockClear();
    const moves = winningLog();
    await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('late submit'));
  }, 60_000);

  it('leaves the challenge submittable when the score cannot be stored: the retry is verified, not refused', async () => {
    const { service, challenges, savedChallenges, failScoreSave } = build();
    const row = challengeRow();
    challenges.findOne.mockResolvedValue(row);
    failScoreSave.error = new Error('connection lost');
    const moves = winningLog();
    const dto = { moves, claimedDurationMs: moves[moves.length - 1].t };
    await expect(service.submit('user-1', 'challenge-1', dto)).rejects.toThrow('connection lost');
    // Rolled back: no `submitted` was stored without its score.
    expect(savedChallenges.some((c) => c.status === 'submitted')).toBe(false);
    failScoreSave.error = null;
    const retried = await service.submit('user-1', 'challenge-1', dto);
    expect(retried.accepted).toBe(true);
  }, 60_000);

  it('verifies a challenge found `submitted` with no score instead of refusing it', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'submitted' });
    const moves = winningLog();
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(result.accepted).toBe(true);
  }, 60_000);

  it('answers the loser of a two-device race with the stored score, never a 500', async () => {
    const { service, challenges, failScoreSave, storedScores } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    const claimedDurationMs = moves[moves.length - 1].t;
    // The other device's score is already stored when ours hits the unique index.
    storedScores.set('score-0', {
      id: 'score-0',
      challengeId: 'challenge-1',
      userId: 'user-1',
      durationMs: claimedDurationMs,
      moveCount: moves.length,
    } as MinesweeperScore);
    failScoreSave.error = new QueryFailedError(
      'INSERT',
      [],
      Object.assign(new Error('duplicate'), { code: '23505' })
    );
    const result = await service.submit('user-1', 'challenge-1', { moves, claimedDurationMs });
    expect(result).toMatchObject({ accepted: true, durationMs: claimedDurationMs });
  }, 60_000);

  it('warns when a re-submit claims another length than the stored score', async () => {
    const { service, challenges, storedScores } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'submitted' });
    storedScores.set('score-0', {
      id: 'score-0',
      challengeId: 'challenge-1',
      userId: 'user-1',
      durationMs: 20_000,
      moveCount: 3,
    } as MinesweeperScore);
    const warn = jest.spyOn(Logger.prototype, 'warn');
    await service.submit('user-1', 'challenge-1', {
      moves: winningLog(),
      claimedDurationMs: 9_000,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('DIFFERENT claimed=9000'));
  });

  it('still refuses an unverifiable log on a late challenge, and stores it rejected', async () => {
    const { service, challenges, savedChallenges } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'expired' });
    const moves = winningLog().slice(0, 3);
    await expect(
      service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: moves[2].t })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(savedChallenges[savedChallenges.length - 1]?.status).toBe('rejected');
  });

  it('refuses a claim under the minimum game length, whatever the server clock says', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'expired' });
    await expect(
      service.submit('user-1', 'challenge-1', {
        moves: [{ type: 'reveal', x, y, t: 0 }],
        claimedDurationMs: 0,
      })
    ).rejects.toThrow(/too fast/);
  });

  it('warns, without refusing, when the pace of a verified win is fast but a hand could hold it', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const warn = jest.spyOn(Logger.prototype, 'warn');
    // Fast moves to a neighbouring cell, slow ones across the board: a median gap under 120 ms, yet a time that
    // follows distance (`impossible_travel_slope` otherwise) and a pace under every limit of a hand.
    let at = 0;
    let seedState = 12345;
    const log = winningLog();
    const moves = log.map((mv, i) => {
      // An LCG, not the golden-ratio hash: that one is a single frequency, which the periodicity test refuses.
      seedState = (seedState * 1664525 + 1013904223) % 4294967296;
      const draw = seedState / 4294967296;
      const d = i === 0 ? 0 : Math.hypot(mv.x - log[i - 1].x, mv.y - log[i - 1].y);
      at +=
        i === 0
          ? 0
          : d <= 1.5
            ? 100 + Math.floor(draw * 15)
            : Math.round(600 + Math.floor(draw * 400) + HAND_MS_PER_CELL * d);
      return { ...mv, t: at };
    });
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(result.accepted).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('implausible pace'));
  }, 60_000);

  describe('the evidence of a cheat (owner, 2026-12-02: a loop opened every safe cell from the console)', () => {
    it('REFUSES a pace no hand holds, and stores the challenge as rejected', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // The loop: every move inside the same few milliseconds, then the clock to the claimed length.
      const log = winningLog();
      const moves = log.map((mv, i) => ({ ...mv, t: i === log.length - 1 ? 60_000 : i }));
      await expect(
        service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: 60_000 })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reject impossible_pace'));
    }, 60_000);

    it('REFUSES a sustained pace no hand holds, though no second ever holds twelve moves (owner, 2026-12-09)', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const log = winningLog();
      // A move every 150 ms (6.7 a second): never twelve in one second, more than 150 in 30 s.
      const moves = log.map((mv, i) => ({ ...mv, t: i * 150 }));
      expect(moves.length).toBeGreaterThan(160);
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('reject impossible_sustained_pace')
      );
    }, 60_000);

    it('REFUSES a win where too many moves follow another cell in under 50 ms (owner, 2026-12-11)', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // The honest win, every 25th move made 30 ms after the one before: 11 of 290 gaps (3.8%).
      const honest = winningLog();
      let at = 0;
      const moves = honest.map((mv, i) => {
        at += i === 0 ? 0 : i % 25 === 0 ? 30 : honest[i].t - honest[i - 1].t;
        return { ...mv, t: at };
      });
      await expect(
        service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: at })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/reject impossible_double_taps .* moves=291 .* double_taps=11\/290/)
      );
    }, 60_000);

    it('REFUSES a win whose time pays under 100 ms a cell of distance, and says the slope (owner, 2026-12-11)', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // The honest win's cells, a hand's jitter around 400 ms plus only 60 ms a cell travelled.
      const honest = winningLog();
      let at = 0;
      const moves = honest.map((mv, i) => {
        const d = i === 0 ? 0 : Math.hypot(mv.x - honest[i - 1].x, mv.y - honest[i - 1].y);
        at += i === 0 ? 0 : handTime(i, 400) - handTime(i - 1, 400) + Math.round(60 * d);
        return { ...mv, t: at };
      });
      await expect(
        service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: at })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /reject impossible_travel_slope .* moves=291 .* slope=[0-9.]+ intercept=[0-9.]+/
        )
      );
    }, 60_000);

    it('REFUSES a whole game played faster than 3.5 moves a second, though no 30 s holds 150 moves (owner, 2026-12-10)', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // The honest win's cells at a 260 ms mean gap: 3.86 moves a second over the game, about 115 in any 30 s.
      const moves = winningLog().map((mv, i) => ({ ...mv, t: handTime(i, 260) }));
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/reject impossible_game_pace .* moves=291 .* pace=3\.86/)
      );
    }, 60_000);

    it('ACCEPTS a rhythm far from every other player: the distance refusal was demoted (owner, 2026-12-10)', async () => {
      const { service, challenges, scores } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      // Bursts of 105-125 ms and pauses of 0.9-1.3 s (a seeded LCG, never a clock): refused as
      // `impossible_rhythm_distance` from 2026-12-09 to 2026-12-10, under every pace rule.
      // Each move also pays a hand's time for the distance it travels (`impossible_travel_slope` otherwise).
      let state = 12345;
      let at = 0;
      const log = winningLog();
      const moves = log.map((mv, i) => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        const draw = state / 4294967296;
        const travel =
          i === 0 ? 0 : HAND_MS_PER_CELL * Math.hypot(mv.x - log[i - 1].x, mv.y - log[i - 1].y);
        at +=
          i === 0
            ? 0
            : Math.round(
                (draw < 0.6 ? 105 + Math.floor(draw * 20) : 900 + Math.floor(draw * 400)) + travel
              );
        return { ...mv, t: at };
      });
      const result = await service.submit('user-1', 'challenge-1', {
        moves,
        claimedDurationMs: moves[moves.length - 1].t,
      });
      expect(result.accepted).toBe(true);
      // No reference is read on a submit any more.
      expect(
        scores.query.mock.calls.some(([sql]) => String(sql).includes('minesweeper_replays'))
      ).toBe(false);
    }, 60_000);

    it('keeps the four review numbers of the win next to its score (owner, 2026-12-10)', async () => {
      const { service, challenges, storedScores } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const moves = winningLog();
      await service.submit('user-1', 'challenge-1', {
        moves,
        claimedDurationMs: moves[moves.length - 1].t,
      });
      const score = storedScores.get('score-1')!;
      expect(score.gamePace).toBeCloseTo(moves.length / (moves[moves.length - 1].t / 1000), 6);
      expect(score.medianGapMs).toBeGreaterThan(200);
      expect(score.gapShape).toBeGreaterThan(1);
      // The fixture opens only what the numbers tell safe, never flags and never taps in vain: what a solver does.
      expect(score.flagTapShare).toBe(0);
    }, 60_000);

    it('REFUSES hops between distant regions faster than a hand, though the pace never tops twelve a second', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // Opposite corners of the board, 90 ms apart: under twelve a second, 9 s in all (past the minimum), and 100 leaps.
      const moves: TimedMove[] = Array.from({ length: 101 }, (_, i) => ({
        type: 'reveal' as const,
        x: i % 2 ? CHALLENGE.width - 1 : 0,
        y: i % 2 ? CHALLENGE.height - 1 : 0,
        t: i * 90,
      }));
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reject impossible_leaps'));
    }, 60_000);

    it('REFUSES a rhythm as even as a metronome, though every move is one a person could make', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      // The honest win, its moves exactly 400 ms apart: a program sleeping a fixed time between clicks.
      const moves = winningLog().map((mv, i) => ({ ...mv, t: i * 400 }));
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reject impossible_regular'));
    }, 60_000);

    it('REFUSES a rhythm that alternates a slow and a fast gap: the spread is wide, the series is a program', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      let t = 0;
      const moves = winningLog().map((mv, i) => ({
        ...mv,
        t: i === 0 ? 0 : (t += i % 2 ? 700 : 120),
      }));
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reject impossible_periodic'));
    }, 60_000);

    it('REFUSES a win made of guesses nobody survives, however slowly it is played (the loop, slowed)', async () => {
      const { service, challenges, savedChallenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const moves = readingOrderCheat(seed, 2, [x, y]);
      await expect(
        service.submit('user-1', 'challenge-1', {
          moves,
          claimedDurationMs: moves[moves.length - 1].t,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(savedChallenges[savedChallenges.length - 1]).toMatchObject({ status: 'rejected' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reject cheat_odds'));
    }, 120_000);

    it('keeps an honest win: only what the numbers tell safe is opened', async () => {
      const { service, challenges } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const moves = winningLog();
      const result = await service.submit('user-1', 'challenge-1', {
        moves,
        claimedDurationMs: moves[moves.length - 1].t,
      });
      expect(result.accepted).toBe(true);
    }, 60_000);
  });

  it('refuses with a 400, not a server error', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    await expect(
      service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: 1 })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('issuing and starting challenges: nothing is voided, shopping is visible', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  /** A start whose "issued in the last hour without a score" count is `n`. */
  async function startWithRecentCount(n: number, build_: string | null = '1.8.5') {
    const { service, challenges, events } = build();
    challenges.query.mockResolvedValue([{ n }]);
    const warn = jest.spyOn(Logger.prototype, 'warn');
    warn.mockClear();
    await service.startChallenge('user-1', 2, build_ ?? undefined);
    return { warn, challenges, events };
  }

  it('never voids or expires an earlier challenge at a start (a held spare of another device stays)', async () => {
    const { challenges } = await startWithRecentCount(0);
    const updates = challenges.query.mock.calls.filter(([sql]) => /UPDATE/i.test(String(sql)));
    expect(updates).toEqual([]);
  });

  it('writes the crossing line only AT the crossing count, and again when a new episode crosses it', async () => {
    const lines = async (counts: number[]) => {
      let n = 0;
      for (const c of counts) {
        const r = await startWithRecentCount(c);
        n += r.warn.mock.calls.filter(([m]) =>
          String(m).includes('many unstarted challenges issued')
        ).length;
      }
      return n;
    };
    // First episode: 11 crosses, 12 and 50 add nothing. The player then starts boards again (the
    // count falls), and a second episode crosses once more.
    expect(await lines([11, 12, 50])).toBe(1);
    expect(await lines([11, 12, 3, 11, 12])).toBe(2);
  });

  it('saves and counts in ONE transaction under a per-user advisory lock, lock first', async () => {
    const { events } = await startWithRecentCount(0);
    expect(events).toEqual(['lock minesweeper-issue:user-1', 'save', 'count']);
  });

  it('takes no lock and opens no transaction for a build it does not judge', async () => {
    const { events } = await startWithRecentCount(11, '1.8.3');
    expect(events).toEqual([]);
  });

  it('does not judge a build that does not report starts: it looks like a shopper and is not one', async () => {
    for (const old of [null, '1.8.3', 'latest']) {
      const r = await startWithRecentCount(11, old);
      expect(r.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('many unstarted challenges issued')
      );
      // The count is not even read for a build it cannot judge.
      expect(r.challenges.query).not.toHaveBeenCalled();
    }
    const r = await startWithRecentCount(11, '1.8.4-alpha.9');
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining('build=1.8.4'));
    expect(r.warn).not.toHaveBeenCalledWith(expect.stringContaining('alpha'));
  });

  it('stays quiet for 10 challenges without a score in the hour, warns at 11', async () => {
    expect((await startWithRecentCount(10)).warn).not.toHaveBeenCalledWith(
      expect.stringContaining('many unstarted challenges issued')
    );
    const eleven = await startWithRecentCount(11);
    expect(eleven.warn).toHaveBeenCalledWith(expect.stringContaining('last_hour=11'));
  });

  it('counts only boards never started: 30 lost (played) challenges stay quiet, 11 unstarted warn', async () => {
    // A tiny fake of the table: the count honours the statuses the SQL names.
    const run = async (statuses: string[]) => {
      const { service, challenges } = build();
      challenges.query.mockImplementation(async (sql: unknown) => {
        const named = /c\.status IN \(([^)]*)\)/.exec(String(sql))?.[1] ?? '';
        const allowed = [...named.matchAll(/'(\w+)'/g)].map((m) => m[1]);
        return [{ n: statuses.filter((st) => allowed.includes(st)).length }];
      });
      const warn = jest.spyOn(Logger.prototype, 'warn');
      warn.mockClear();
      await service.startChallenge('user-1', 2, '1.8.5');
      return warn;
    };
    expect(await run(Array(30).fill('played'))).not.toHaveBeenCalledWith(
      expect.stringContaining('many unstarted challenges issued')
    );
    expect(await run(Array(11).fill('open'))).toHaveBeenCalledWith(
      expect.stringContaining('last_hour=11')
    );
  });

  it('the count query names the never-started statuses, the window and the no-score rule', async () => {
    const { challenges } = await startWithRecentCount(0);
    const [sql, params] = challenges.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM minesweeper_scores');
    expect(sql).toContain('"startedAt" >');
    expect(sql).toContain("c.status IN ('open', 'expired')");
    expect(sql).not.toContain('played');
    expect(params[0]).toBe('user-1');
  });

  it('an old started or unplayed challenge stays submittable, whatever its age', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue({
      ...challengeRow(),
      status: 'open',
      startedAt: new Date(Date.now() - 30 * 86_400_000),
    });
    const moves = winningLog();
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(result.accepted).toBe(true);
  }, 60_000);

  it('marks a challenge started with a conditional update, idempotently, never overwriting a final one', async () => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    expect(await service.markStarted('user-1', 'challenge-1')).toEqual({ status: 'played' });
    const [sql, params] = challenges.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("SET status = 'played'");
    expect(sql).toContain("status IN ('open', 'expired')");
    expect(params).toEqual(['challenge-1', 'user-1']);
    // The moment the server HEARD the game begin is kept the first time only.
    const [anchorSql] = challenges.query.mock.calls[1] as unknown as [string];
    expect(anchorSql).toContain('"playedAt" = now()');
    expect(anchorSql).toContain('"playedAt" IS NULL');
    challenges.findOne.mockResolvedValue({ ...challengeRow(), status: 'submitted' });
    expect(await service.markStarted('user-1', 'challenge-1')).toEqual({ status: 'submitted' });
    challenges.findOne.mockResolvedValue(challengeRow());
    await expect(service.markStarted('user-2', 'challenge-1')).rejects.toThrow(/not found/);
  });
});

describe('a game the server saw begin (owner, 2026-12-03)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  const submitWith = async (playedAt: (claimed: number) => Date | null) => {
    const { service, challenges, storedScores } = build();
    const moves = winningLog();
    const claimedDurationMs = moves[moves.length - 1].t;
    challenges.findOne.mockResolvedValue({
      ...challengeRow(),
      playedAt: playedAt(claimedDurationMs),
    });
    const result = await service.submit('user-1', 'challenge-1', { moves, claimedDurationMs });
    return { result, score: storedScores.get('score-1') };
  };

  it('marks a win witnessed when the server heard the start as long ago as the game took', async () => {
    const { result, score } = await submitWith((claimed) => new Date(Date.now() - claimed - 1_000));
    expect(result.accepted).toBe(true);
    expect(score?.witnessed).toBe(true);
  }, 60_000);

  it('accepts but marks a win whose start was reported only just now (a game forged beforehand)', async () => {
    const { result, score } = await submitWith(() => new Date());
    expect(result.accepted).toBe(true);
    expect(score?.witnessed).toBe(false);
  }, 60_000);

  it('accepts but marks a win whose start the server never heard (played offline)', async () => {
    const { result, score } = await submitWith(() => null);
    expect(result.accepted).toBe(true);
    expect(score?.witnessed).toBe(false);
  }, 60_000);
});

describe('an account that keeps being refused (owner, 2026-12-03)', () => {
  const refusals = async (count: number) => {
    const { service, challenges } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    // The count of refused challenges of this account inside the window, as the database answers it.
    challenges.query.mockResolvedValue([{ userId: 'user-1', n: count }]);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    warn.mockClear();
    const moves = winningLog();
    await expect(
      service.submit('user-1', 'challenge-1', { moves, claimedDurationMs: 1_000 })
    ).rejects.toThrow(/too fast/);
    return warn;
  };

  it('says so, in a line of its own, from the third refusal in a day', async () => {
    expect(await refusals(3)).toHaveBeenCalledWith(
      expect.stringContaining('repeated rejections user=user-1 refused_last_24h=3')
    );
  });

  it('stays quiet for a first or second refusal', async () => {
    expect(await refusals(2)).not.toHaveBeenCalledWith(
      expect.stringContaining('repeated rejections')
    );
  });
});

describe('keeping the honest odds of a win (owner, 2026-12-03)', () => {
  it('stores the odds beside the score: 1 for a game that needed no guess', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, challenges, storedScores } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(storedScores.get('score-1')?.honestOdds).toBe(1);
  }, 60_000);
});

describe('keeping what the client saw of its board (owner, 2026-12-07)', () => {
  it.each([
    [true, true],
    [false, false],
    [undefined, null],
  ])(
    'stores domTampered %s as %s, and never refuses for it',
    async (sent, kept) => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const { service, challenges, storedScores } = build();
      challenges.findOne.mockResolvedValue(challengeRow());
      const moves = winningLog();
      await service.submit('user-1', 'challenge-1', {
        moves,
        claimedDurationMs: moves[moves.length - 1].t,
        domTampered: sent,
      });
      expect(storedScores.get('score-1')?.domTampered).toBe(kept);
      // The fixture's log is machine-timed (one fixed gap): the correlation is stored, as a number, never NaN.
      expect(typeof storedScores.get('score-1')?.travelRho).toBe('number');
      expect(typeof storedScores.get('score-1')?.gapTail).toBe('number');
    },
    60_000
  );
});

describe('reading a replay', () => {
  let readLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;
  beforeEach(() => {
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    readLog = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  const score = {
    id: 'score-1',
    userId: 'user-1',
    challengeId: 'challenge-1',
    durationMs: 61_000,
    verifiedAt: new Date('2026-11-17T10:00:00Z'),
  } as MinesweeperScore;

  it('returns the board to regenerate, the timed log and whose game it was', async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog().slice(0, 3);
    replays.findOne.mockResolvedValue({
      scoreId: 'score-1',
      packedMoves: packMoves(moves),
      moves: null,
    });
    const replay = await service.replay('score-1', 'viewer-1', false);
    expect(replay).toEqual({
      scoreId: 'score-1',
      userId: 'user-1',
      displayName: 'Ada',
      durationMs: 61_000,
      verifiedAt: '2026-11-17T10:00:00.000Z',
      seed,
      generatorVersion: 2,
      config: { width: 18, height: 32, mineCount: 150 },
      moves,
    });
  });

  it('reads a replay stored before migration 204 from its jsonb log', async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog().slice(0, 3);
    replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: null, moves });
    expect((await service.replay('score-1', 'viewer-1', false)).moves).toEqual(moves);
  });

  it('refuses to invent a log when the packed text does not unpack', async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: 'AA', moves: null });
    await expect(service.replay('score-1', 'viewer-1', false)).rejects.toThrow(
      'The stored replay is unreadable'
    );
  });

  it('tells a global admin whether the server saw the game begin, and no one else', async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', { ...score, witnessed: false } as MinesweeperScore);
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: null, moves: [] });
    expect(await service.replay('score-1', 'admin-1', true)).toMatchObject({ witnessed: false });
    expect(await service.replay('score-1', 'viewer-1', false)).not.toHaveProperty('witnessed');
    // The admin read above logged at `log`; the next case asserts a member's read does not.
    infoLog.mockClear();
  });

  it("leaves a trace of a member's read at debug only: it is routine traffic now", async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: null, moves: [] });
    await service.replay('score-1', 'viewer-1', false);
    expect(readLog).toHaveBeenCalledWith(
      expect.stringContaining('replay read score=score-1 user=user-1 by=viewer-1')
    );
    expect(infoLog).not.toHaveBeenCalledWith(expect.stringContaining('replay read'));
  });

  it("keeps a trace production retains for a global admin's read, which can reach hidden games", async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: null, moves: [] });
    await service.replay('score-1', 'admin-1', true);
    expect(infoLog).toHaveBeenCalledWith(
      expect.stringContaining('replay read score=score-1 user=user-1 by=admin-1 admin')
    );
  });

  it('is a 404 for a score that does not exist', async () => {
    const { service } = build();
    await expect(service.replay('nope', 'viewer-1', false)).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('is a 404 for a score won before replays were kept', async () => {
    const { service, challenges, replays, storedScores } = build();
    storedScores.set('score-1', score);
    challenges.findOne.mockResolvedValue(challengeRow());
    replays.findOne.mockResolvedValue(null);
    await expect(service.replay('score-1', 'viewer-1', false)).rejects.toThrow(
      /No replay was kept/
    );
  });

  describe('who may read it', () => {
    /** A viewer who is not the player, with the player banned or not. */
    function setup(banned: boolean) {
      const ctx = build();
      ctx.storedScores.set('score-1', score);
      ctx.challenges.findOne.mockResolvedValue(challengeRow());
      ctx.replays.findOne.mockResolvedValue({ scoreId: 'score-1', packedMoves: null, moves: [] });
      (ctx.service as unknown as { bans: { count: () => Promise<number> } }).bans = {
        count: async () => (banned ? 1 : 0),
      };
      return ctx;
    }

    it("lets any member watch another player's win", async () => {
      const { service } = setup(false);
      await expect(service.replay('score-1', 'someone-else', false)).resolves.toMatchObject({
        userId: 'user-1',
      });
    });

    it('lets a member watch only the BEST win of another player: the one the ranking shows', async () => {
      const { service, storedScores } = setup(false);
      storedScores.set('score-fast', { ...score, id: 'score-fast', durationMs: 50_000 });
      // score-1 (61 s) is no longer user-1's best.
      await expect(service.replay('score-1', 'someone-else', false)).rejects.toBeInstanceOf(
        NotFoundException
      );
      await expect(service.replay('score-fast', 'someone-else', false)).resolves.toMatchObject({
        scoreId: 'score-fast',
      });
    });

    it('lets the player watch any of their own, best or not', async () => {
      const { service, storedScores } = setup(false);
      storedScores.set('score-fast', { ...score, id: 'score-fast', durationMs: 50_000 });
      await expect(service.replay('score-1', 'user-1', false)).resolves.toMatchObject({
        scoreId: 'score-1',
      });
    });

    it('lets a global admin watch an earlier win too', async () => {
      const { service, storedScores } = setup(false);
      storedScores.set('score-fast', { ...score, id: 'score-fast', durationMs: 50_000 });
      await expect(service.replay('score-1', 'admin-1', true)).resolves.toMatchObject({
        scoreId: 'score-1',
      });
    });

    it('lets the player watch their own', async () => {
      const { service } = setup(false);
      await expect(service.replay('score-1', 'user-1', false)).resolves.toMatchObject({
        scoreId: 'score-1',
      });
    });

    it("hides a banned player's game from a member, as the ranking does: a 404", async () => {
      const { service, replays } = setup(true);
      await expect(service.replay('score-1', 'someone-else', false)).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(replays.findOne).not.toHaveBeenCalled();
    });

    it('shows it to a global admin, who must be able to judge a cheat', async () => {
      const { service } = setup(true);
      await expect(service.replay('score-1', 'admin-1', true)).resolves.toMatchObject({
        userId: 'user-1',
      });
    });
  });
});

/**
 * THE WHOLE CHAIN OF A BANNED WINNER'S GAME (reading `1.7.3-alpha.6`: dev holds no banned player and
 * banning a test account is a write the sitting does not own). A real win is submitted, then the
 * winner is banned through `ban()` itself, then the replay is read by a plain member and by a global
 * admin - nothing stubs the ban, so the rule is the one production runs.
 */
describe('a banned winner, from the win to the replay', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  it('opens for a global admin with the moves, and is a 404 for a plain member', async () => {
    const { service, challenges, replays, savedReplays } = build();
    challenges.findOne.mockResolvedValue(challengeRow());
    const moves = winningLog();
    const result = await service.submit('user-1', 'challenge-1', {
      moves,
      claimedDurationMs: moves[moves.length - 1].t,
    });
    expect(result.accepted).toBe(true);
    replays.findOne.mockImplementation(async () => savedReplays[0]);

    // Before the ban a member watches the best win; after it, only the admin does.
    await expect(service.replay('score-1', 'member-1', false)).resolves.toMatchObject({
      userId: 'user-1',
    });
    await service.ban('user-1', 'cheating', 'admin-1');

    await expect(service.replay('score-1', 'member-1', false)).rejects.toBeInstanceOf(
      NotFoundException
    );
    const seen = await service.replay('score-1', 'admin-1', true);
    expect(seen.userId).toBe('user-1');
    expect(seen.moves).toEqual(moves);
  }, 60_000);
});
