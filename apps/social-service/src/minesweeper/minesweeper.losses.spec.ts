/**
 * THE SUMMARY OF A LOST OR LEFT RANKED GAME (owner, 2026-12-26), through the service with stubbed storage: it is stored
 * once per challenge, only for the caller's own started and undecided challenge, bounded, and no other member's view
 * ever reads it. Built to catch: a summary stored twice, one stored for somebody else's game or for a win, an impossible
 * figure stored, and a loss field reaching another member's profile.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RecordMinesweeperLossDto } from './dto/record-minesweeper-loss.dto';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperPlayerService } from './minesweeper.player.service';

const CHALLENGE_ID = '5f1d7a52-2a4e-4a5b-8f6a-0d3f6f9f1c11';
const dto = (over: Partial<RecordMinesweeperLossDto> = {}): RecordMinesweeperLossDto =>
  Object.assign(new RecordMinesweeperLossDto(), {
    challengeId: CHALLENGE_ID,
    durationMs: 30_000,
    cellsOpened: 213,
    minesFound: 5,
    flagsPlaced: 9,
    ...over,
  });

interface Stub {
  challenge?: Record<string, unknown> | null;
  won?: boolean;
  held?: boolean;
}

function build(stub: Stub = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const challenge =
    stub.challenge === undefined
      ? {
          id: CHALLENGE_ID,
          userId: 'alice',
          playedAt: new Date(),
          status: 'played',
          width: 18,
          height: 32,
          mineCount: 150,
        }
      : stub.challenge;
  const manager = {
    findOne: jest.fn(async (entity: unknown) => {
      if (entity === MinesweeperChallenge) return challenge;
      if (entity === MinesweeperScore) return stub.won ? { id: 's1' } : null;
      return null;
    }),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT 1 FROM minesweeper_loss_summaries')) return stub.held ? [{}] : [];
      if (sql.includes('INSERT INTO minesweeper_loss_summaries')) {
        return stub.held ? [] : [{ challengeId: CHALLENGE_ID }];
      }
      return [];
    }),
  };
  const service = new MinesweeperPlayerService(
    { manager, query: manager.query } as never,
    {} as never,
    {} as never
  );
  return { service, manager, queries };
}

describe('recordLoss', () => {
  it('stores the summary with the share cleared worked out by the server', async () => {
    const { service, queries } = build();
    await expect(service.recordLoss('alice', dto())).resolves.toEqual({ recorded: true });
    const insert = queries.find((q) => q.sql.includes('INSERT INTO'));
    expect(insert?.params).toEqual([CHALLENGE_ID, 'alice', 30_000, 213, 5, 9, 50]);
  });

  it('refuses to insert a summary for a challenge that already holds a win, in the statement itself (no check-then-write race)', async () => {
    const { service, queries } = build();
    await service.recordLoss('alice', dto());
    const insert = queries.find((q) => q.sql.includes('INSERT INTO'));
    expect(insert?.sql).toContain('NOT EXISTS (SELECT 1 FROM minesweeper_scores');
  });

  it('is idempotent on the challenge id: a held summary answers at once and writes nothing', async () => {
    const { service, queries } = build({ held: true });
    await expect(service.recordLoss('alice', dto())).resolves.toEqual({ recorded: false });
    expect(queries.some((q) => q.sql.includes('INSERT INTO'))).toBe(false);
  });

  it('does not store a summary for a challenge that is not the caller, and does not confirm it exists', async () => {
    const { service, queries } = build();
    await expect(service.recordLoss('mallory', dto())).rejects.toBeInstanceOf(NotFoundException);
    expect(queries).toHaveLength(0);
    const missing = build({ challenge: null });
    await expect(missing.service.recordLoss('alice', dto())).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('waits (typed, retryable 409) for a challenge whose first dig the server has not heard', async () => {
    const { service } = build({
      challenge: {
        id: CHALLENGE_ID,
        userId: 'alice',
        playedAt: null,
        status: 'open',
        width: 18,
        height: 32,
        mineCount: 150,
      },
    });
    await expect(service.recordLoss('alice', dto())).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a summary for a game that was won or rejected', async () => {
    const won = build({ won: true });
    await expect(won.service.recordLoss('alice', dto())).rejects.toBeInstanceOf(
      BadRequestException
    );
    const rejected = build({
      challenge: {
        id: CHALLENGE_ID,
        userId: 'alice',
        playedAt: new Date(),
        status: 'rejected',
        width: 18,
        height: 32,
        mineCount: 150,
      },
    });
    await expect(rejected.service.recordLoss('alice', dto())).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('refuses figures no game on this board could produce', async () => {
    for (const over of [{ cellsOpened: 426 }, { minesFound: 151 }]) {
      const { service, queries } = build();
      await expect(service.recordLoss('alice', dto(over))).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(queries.some((q) => q.sql.includes('INSERT INTO'))).toBe(false);
    }
  });
});

describe('the loss summary body', () => {
  const check = (body: Record<string, unknown>) =>
    validate(plainToInstance(RecordMinesweeperLossDto, body));
  const ok = {
    challengeId: CHALLENGE_ID,
    durationMs: 1,
    cellsOpened: 1,
    minesFound: 0,
    flagsPlaced: 0,
  };

  it('accepts a bounded summary', async () => {
    expect(await check(ok)).toEqual([]);
  });

  it('refuses a body that is not whole, negative, fractional or past its bound', async () => {
    for (const bad of [
      { ...ok, challengeId: 'nope' },
      { ...ok, durationMs: -1 },
      { ...ok, durationMs: 86_400_001 },
      { ...ok, cellsOpened: 1.5 },
      { ...ok, minesFound: 100_001 },
      { ...ok, flagsPlaced: '9' },
      { challengeId: CHALLENGE_ID },
    ]) {
      expect((await check(bad)).length).toBeGreaterThan(0);
    }
  });
});

describe('the profile another member sees', () => {
  /** A service whose every query is logged, for the player `bob` who won a game and lost others. */
  function profileService() {
    const sql: string[] = [];
    const scores = {
      query: jest.fn(async (text: string) => {
        sql.push(text);
        if (text.includes('player:totals')) {
          return [
            {
              won: 1,
              counted: 1,
              mines: 150,
              cells: 426,
              playMs: 60_000,
              flags: 3,
              guesses: 0,
              noFlagWins: 0,
              fastestPace: 2,
            },
          ];
        }
        if (text.includes('player:best-bbbv')) return [{ best: 3.14 }];
        if (text.includes('minesweeper_loss_summaries')) {
          return [{ games: 4, mines: 9, cells: 99, flags: 9, playMs: 9, best: 80 }];
        }
        return [];
      }),
    };
    const minesweeper = {
      isBanned: jest.fn(async () => false),
      rankedRecord: jest.fn(async () => ({
        won: 1,
        bestMs: 60_000,
        rank: 1,
        firstMs: 60_000,
        bestRank: 1,
        promo: null,
        promoRank: null,
        recent: [],
      })),
      startedOutcomes: jest.fn(async () => [true, false, true, true]),
      stats: jest.fn(async () => ({ played: 5, lost: 4 })),
    };
    const service = new MinesweeperPlayerService(
      scores as never,
      minesweeper as never,
      {} as never
    );
    return { service, sql };
  }

  it('carries the records and NOT ONE loss field, and never reads a loss summary', async () => {
    const { service, sql } = profileService();
    const view = await service.profile('bob', 'alice');
    expect(view).toMatchObject({
      visible: true,
      self: false,
      records: { bestStreak: 2, bestBbbvPerSec: 3.1 },
    });
    for (const key of ['played', 'lost', 'winRate', 'own'])
      expect(Object.keys(view)).not.toContain(key);
    expect(JSON.stringify(view)).not.toMatch(/lost|played|winRate|summary|loss/i);
    expect(sql.some((q) => q.includes('minesweeper_loss_summaries'))).toBe(false);
  });

  it('gives the player their own figures, with the lost games counted in the totals', async () => {
    const { service } = profileService();
    const view = await service.profile('bob', 'bob');
    expect(view).toMatchObject({
      self: true,
      played: 5,
      lost: 4,
      totals: { minesFound: 159, cellsCleared: 525, playTimeMs: 60_009 },
      own: { currentStreak: 2, bestLossClearedPercent: 80 },
    });
  });
});
