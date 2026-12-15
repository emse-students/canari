/**
 * MINESWEEPER MODERATION (user, 2026-10-02): a global admin can REMOVE a score and BAN a user.
 *
 * What these cases are built to catch, in the order a regression would hurt:
 *  - a banned player still opening a ranked challenge or submitting one opened before the ban;
 *  - a ban that DELETES anything - it must not, or lifting it could not restore the scores;
 *  - a banned player's standing still reaching a profile badge;
 *  - an unban that reports success for a user who was never banned;
 *  - a moderator banning themselves.
 *
 * The leaderboard and rank SQL need a real PostgreSQL and none is available to this suite: the two
 * statement checks below only pin that BOTH ask about bans - they prove the statement names the
 * table, not that it returns the right rows.
 */
import { BadRequestException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { MinesweeperService } from './minesweeper.service';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import type { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import type { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import type { MinesweeperScore } from './entities/minesweeper-score.entity';
import { noAchievements } from './minesweeper.achievements.stub';
import type { MinesweeperAchievementsService } from './minesweeper.achievements.service';

function build(achievements: MinesweeperAchievementsService = noAchievements) {
  const banRows = new Map<string, MinesweeperBan>();
  const scoreRows = new Map<string, MinesweeperScore>();
  const queries: string[] = [];

  const bans = {
    count: async ({ where }: { where: { userId: string } }) => (banRows.has(where.userId) ? 1 : 0),
    create: (row: Partial<MinesweeperBan>) => ({
      bannedAt: new Date('2026-10-02T10:00:00Z'),
      ...row,
    }),
    save: async (row: MinesweeperBan) => void banRows.set(row.userId, row),
    delete: async ({ userId }: { userId: string }) => ({
      affected: banRows.delete(userId) ? 1 : 0,
    }),
    find: async () => [...banRows.values()],
    // The act and its journal row share one transaction (decision 13): the same rows, and each
    // journal INSERT recorded with its act.
    manager: { transaction: async (fn: (m: unknown) => unknown) => fn(tx) },
  };
  const journaled: unknown[][] = [];
  const tx = {
    save: async (row: MinesweeperBan) => bans.save(row),
    delete: async (entity: unknown, where: { id?: string; userId?: string }) =>
      entity === MinesweeperBan
        ? bans.delete({ userId: where.userId! })
        : scores.delete({ id: where.id! }),
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO moderation_journal')) journaled.push(params);
      return [];
    },
    // A nested transaction is a savepoint: the same rows.
    transaction: async (fn: (m: unknown) => unknown) => fn(tx),
  };
  const scores = {
    findOne: async ({ where }: { where: { id?: string; userId?: string } }) =>
      [...scoreRows.values()].find((s) =>
        where.id ? s.id === where.id : s.userId === where.userId
      ) ?? null,
    delete: async ({ id }: { id: string }) => void scoreRows.delete(id),
    query: async (sql: string) => {
      queries.push(sql);
      return [];
    },
    manager: { transaction: async (fn: (m: unknown) => unknown) => fn(tx) },
  };
  const challengeFindOne = jest.fn();
  const challenges = {
    findOne: challengeFindOne,
    query: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };

  const service = new MinesweeperService(
    challenges as unknown as Repository<MinesweeperChallenge>,
    scores as unknown as Repository<MinesweeperScore>,
    bans as unknown as Repository<MinesweeperBan>,
    {} as unknown as Repository<MinesweeperReplay>,
    achievements
  );
  return { service, banRows, scoreRows, queries, challenges, journaled };
}

const score = (id: string, userId: string, durationMs: number): MinesweeperScore =>
  ({
    id,
    userId,
    durationMs,
    moveCount: 90,
    challengeId: `c-${id}`,
    verifiedAt: new Date(),
  }) as MinesweeperScore;

describe('MinesweeperService moderation', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('removing a score', () => {
    it('deletes that one score and leaves the player their others', async () => {
      const { service, scoreRows } = build();
      scoreRows.set('s1', score('s1', 'alice', 40_000));
      scoreRows.set('s2', score('s2', 'alice', 55_000));

      const out = await service.removeScore('s1', 'admin');

      expect(out).toEqual({ removed: true, userId: 'alice', durationMs: 40_000 });
      expect([...scoreRows.keys()]).toEqual(['s2']);
    });

    it('locks the player, deletes, then reconciles INSIDE the removal transaction, in that order', async () => {
      const order: string[] = [];
      const calls: unknown[][] = [];
      const lockPlayer = jest.fn(async () => void order.push('lock'));
      const reconcile = jest.fn(async (...args: unknown[]) => {
        order.push('reconcile');
        calls.push(args);
      });
      const { service, scoreRows } = build({
        lockPlayer,
        reconcile,
      } as unknown as MinesweeperAchievementsService);
      scoreRows.set('s1', score('s1', 'alice', 40_000));
      const del = jest.spyOn(scoreRows, 'delete').mockImplementation(() => {
        order.push('delete');
        return true;
      });
      await service.removeScore('s1', 'admin');
      del.mockRestore();
      expect(order).toEqual(['lock', 'delete', 'reconcile']);
      expect(calls[0][0]).toBe('alice');
      // The second argument is a transaction manager, never the bare repository.
      expect(calls[0][1]).toBeDefined();
    });

    it('a failure of the achievements never fails the removal, and is logged', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const reconcile = jest.fn(async () => {
        throw new Error('insert or update violates foreign key');
      });
      const { service, scoreRows } = build({
        lockPlayer: async () => undefined,
        reconcile,
      } as unknown as MinesweeperAchievementsService);
      scoreRows.set('s1', score('s1', 'alice', 40_000));
      await expect(service.removeScore('s1', 'admin')).resolves.toMatchObject({ removed: true });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('reconcile failed after removal'));
      expect([...scoreRows.keys()]).toEqual([]);
    });

    it('is a 404 for a score that is not there, so a stale list cannot claim a removal', async () => {
      const { service } = build();
      await expect(service.removeScore('nope', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('banning a user', () => {
    it('records the ban with its author and reason, and deletes nothing', async () => {
      const { service, banRows, scoreRows } = build();
      scoreRows.set('s1', score('s1', 'mallory', 9_000));

      await service.ban('mallory', '  cheating  ', 'admin');

      expect(banRows.get('mallory')).toMatchObject({
        userId: 'mallory',
        reason: 'cheating',
        bannedBy: 'admin',
      });
      // The score stays, so lifting the ban restores it.
      expect(scoreRows.has('s1')).toBe(true);
    });

    it('keeps no reason when none is given, rather than an empty string', async () => {
      const { service, banRows } = build();
      await service.ban('mallory', '   ', 'admin');
      expect(banRows.get('mallory')?.reason).toBeNull();
    });

    it('refuses a moderator banning themselves', async () => {
      const { service, banRows } = build();
      await expect(service.ban('admin', undefined, 'admin')).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(banRows.size).toBe(0);
    });

    it('banning twice only updates the one row', async () => {
      const { service, banRows } = build();
      await service.ban('mallory', 'first', 'admin');
      await service.ban('mallory', 'second', 'admin');
      expect(banRows.size).toBe(1);
      expect(banRows.get('mallory')?.reason).toBe('second');
    });
  });

  describe('a banned player', () => {
    it('cannot start a ranked challenge', async () => {
      const { service, banRows, challenges } = build();
      banRows.set('mallory', { userId: 'mallory' } as MinesweeperBan);
      await expect(service.startChallenge('mallory')).rejects.toBeInstanceOf(ForbiddenException);
      expect(challenges.query).not.toHaveBeenCalled();
    });

    it('cannot submit a challenge opened before the ban', async () => {
      const { service, banRows, challenges } = build();
      banRows.set('mallory', { userId: 'mallory' } as MinesweeperBan);
      await expect(
        service.submit('mallory', 'c1', { moves: [], claimedDurationMs: 30_000 })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(challenges.findOne).not.toHaveBeenCalled();
    });

    it('has no standing, so a profile badge cannot show a rank they were removed from', async () => {
      const { service, banRows, scoreRows } = build();
      scoreRows.set('s1', score('s1', 'mallory', 9_000));
      banRows.set('mallory', { userId: 'mallory' } as MinesweeperBan);
      expect(await service.userStanding('mallory')).toBeNull();
      expect(await service.me('mallory')).toEqual({ personalBestMs: null, rank: null });
    });

    it('has the standing back once the ban is lifted - nothing was deleted', async () => {
      const { service, banRows, scoreRows } = build();
      scoreRows.set('s1', score('s1', 'mallory', 9_000));
      banRows.set('mallory', { userId: 'mallory' } as MinesweeperBan);
      await service.unban('mallory', 'admin');
      const standing = await service.userStanding('mallory');
      expect(standing?.personalBestMs).toBe(9_000);
    });
  });

  describe('lifting a ban', () => {
    it('is a 404 when there was none', async () => {
      const { service } = build();
      await expect(service.unban('nobody', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('listing the bans', () => {
    it('is empty with no query when nobody is banned', async () => {
      const { service, queries } = build();
      expect(await service.listBans()).toEqual({ bans: [] });
      expect(queries).toHaveLength(0);
    });
  });

  // PIN THAT BOTH STATEMENTS ASK ABOUT BANS - not that they are right (that needs a database).
  describe('the leaderboard and the rank statements', () => {
    it('both leave a banned player out', async () => {
      const { service, queries } = build();
      await service.leaderboard();
      await service.rankForDurationMs(30_000);
      const asked = queries.filter((q) => /FROM minesweeper_scores/.test(q));
      expect(asked).toHaveLength(2);
      for (const sql of asked) expect(sql).toMatch(/minesweeper_bans/);
    });

    it("the leaderboard names each row's score id, which is what a moderator removes", async () => {
      const { service, queries } = build();
      await service.leaderboard();
      expect(queries[0]).toMatch(/s\.id AS "scoreId"/);
    });
  });

  /**
   * THE REVIEW COHORT (review-cohort.ts): the board and a rank are each side's own - a review account
   * ranks among the cohort only, a member never sees a review account - and a standing across the
   * boundary reads as no standing. The SQL's truth needs a database; this pins the clause and its side.
   */
  describe('the review cohort', () => {
    const saved = process.env.SERVICE_ACCOUNT_USER_ID;
    beforeEach(() => {
      process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
      else process.env.SERVICE_ACCOUNT_USER_ID = saved;
    });

    it('keeps a review account off a member board, and a member off the cohort board', async () => {
      const member = build();
      await member.service.leaderboard(10, 'member');
      expect(member.queries[0]).toMatch(/AND NOT \(s\."userId" = ANY \(string_to_array/);
      const reviewer = build();
      await reviewer.service.leaderboard(10, 'reviewer');
      expect(reviewer.queries[0]).toMatch(/AND \(s\."userId" = ANY \(string_to_array/);
    });

    it('answers no standing across the boundary, both ways, and a standing on the same side', async () => {
      const { service, scoreRows } = build();
      scoreRows.set('s1', score('s1', 'reviewer', 9_000));
      scoreRows.set('s2', score('s2', 'member', 8_000));
      expect(await service.userStanding('reviewer', 'member')).toBeNull();
      expect(await service.userStanding('member', 'reviewer')).toBeNull();
      expect((await service.userStanding('member', 'other'))?.personalBestMs).toBe(8_000);
    });
  });
});
