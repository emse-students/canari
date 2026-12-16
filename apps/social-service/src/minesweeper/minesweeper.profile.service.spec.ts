/**
 * THE PROFILE READ OF A GAME (owner, 2026-12-09), through the service with stubbed repositories. What these cases are
 * built to catch: the game counted against itself, the same player's games read as everybody else's, a stored replay
 * that cannot be read crashing the whole read, and the read of a score with no replay answering anything but 404.
 */
import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { MinesweeperBan } from './entities/minesweeper-ban.entity';
import type { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import type { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import type { MinesweeperScore } from './entities/minesweeper-score.entity';
import { packMoves } from './movePacking';
import { MinesweeperService } from './minesweeper.service';
import { noAchievements } from './minesweeper.achievements.stub';

/** A hand-like log: ~200 ms gaps with a few long pauses, from a seeded LCG. */
function handLog(seed: number, n = 120) {
  let s = seed;
  let t = 0;
  return Array.from({ length: n }, (_, i) => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const r = s / 4294967296;
    t += i === 0 ? 0 : r < 0.1 ? 2500 + Math.floor(r * 10000) : 150 + Math.floor(r * 400);
    return { type: 'reveal' as const, x: i % 18, y: (i * 3) % 32, t };
  });
}

/** A program: a move every 100 ms exactly. */
const programLog = (n = 120) =>
  Array.from({ length: n }, (_, i) => ({
    type: 'reveal' as const,
    x: i % 18,
    y: i % 32,
    t: i * 100,
  }));

function build(
  rows: Array<{ scoreId: string; userId: string; packedMoves: string | null; moves: unknown }>,
  started = 4
) {
  const query = jest.fn(async (sql: string) =>
    sql.includes('FROM minesweeper_replays')
      ? rows.map((r) => ({ travelRho: 0.5, gapTail: 0.08, ...r }))
      : [{ displayName: 'Ada' }]
  );
  const scores = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const r = rows.find((x) => x.scoreId === where.id);
      return r
        ? {
            id: r.scoreId,
            userId: r.userId,
            durationMs: 60_000,
            travelRho: 0.5,
            gapTail: 0.08,
            witnessed: true,
            honestOdds: 0.5,
            pointerType: r.scoreId === 's-me' ? 'touch' : null,
            deviceClass: r.scoreId === 's-me' ? 'android-app' : null,
          }
        : null;
    }),
    // The account's wins: its rows.
    count: jest.fn(
      async ({ where }: { where: { userId: string } }) =>
        rows.filter((x) => x.userId === where.userId).length
    ),
    query,
  };
  const challenges = {
    query: jest.fn(async (sql: string) => (sql.includes('COUNT(*)') ? [{ played: started }] : [])),
  };
  const service = new MinesweeperService(
    challenges as unknown as Repository<MinesweeperChallenge>,
    scores as unknown as Repository<MinesweeperScore>,
    {} as Repository<MinesweeperBan>,
    {} as Repository<MinesweeperReplay>,
    noAchievements
  );
  return service;
}

describe('MinesweeperService.profile', () => {
  const rows = [
    { scoreId: 's-me', userId: 'u1', packedMoves: packMoves(programLog()), moves: null },
    { scoreId: 's-own', userId: 'u1', packedMoves: packMoves(handLog(1)), moves: null },
    { scoreId: 's-a', userId: 'u2', packedMoves: packMoves(handLog(2)), moves: null },
    { scoreId: 's-b', userId: 'u3', packedMoves: packMoves(handLog(3)), moves: null },
  ];

  it('puts the game against the same player and against everybody else, never against itself', async () => {
    const p = await build(rows).profile('s-me', 'admin-1');
    expect(p.ownGames).toBe(1);
    expect(p.otherGames).toBe(2);
    expect(p.moveCount).toBe(120);
    expect(p.game).toHaveLength(p.edges.length - 1);
    expect(p.game.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(p.others?.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('reads a program as far from the hands, on the distance and on the features', async () => {
    const p = await build(rows).profile('s-me', 'admin-1');
    expect(p.ks.vsOthers).toBeGreaterThan(0.5);
    const long = p.metrics.find((m) => m.key === 'longShare');
    expect(long?.value).toBe(0);
    expect(long?.others?.p50).toBeGreaterThan(0);
    expect(long?.rank).toBe(0);
  });

  it('reads a hand-like game as close to the hands', async () => {
    const p = await build(rows).profile('s-a', 'admin-1');
    expect(p.ks.vsOthers).toBeLessThan(0.4);
  });

  it('has no own reference for a player with a single game, and says so with nulls', async () => {
    const p = await build(rows).profile('s-a', 'admin-1');
    expect(p.ownGames).toBe(0);
    expect(p.own).toBeNull();
    expect(p.ks.vsOwn).toBeNull();
  });

  it('reads a replay stored before migration 204 from its jsonb log', async () => {
    const legacy = [
      { scoreId: 's-old', userId: 'u1', packedMoves: null, moves: handLog(5) },
      ...rows,
    ];
    const p = await build(legacy).profile('s-old', 'admin-1');
    expect(p.moveCount).toBe(120);
  });

  it('skips a stored replay it cannot read instead of failing the whole read', async () => {
    const broken = [...rows, { scoreId: 's-bad', userId: 'u4', packedMoves: 'AA', moves: null }];
    const p = await build(broken).profile('s-me', 'admin-1');
    expect(p.otherGames).toBe(2);
  });

  it('answers 404 for a score that does not exist or has no replay', async () => {
    await expect(build(rows).profile('nope', 'admin-1')).rejects.toBeInstanceOf(NotFoundException);
    const noReplay = [{ scoreId: 's-x', userId: 'u1', packedMoves: null, moves: null }];
    await expect(build(noReplay).profile('s-x', 'admin-1')).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('shows what the game was played with, and null for a build that did not say (owner, 2026-12-10)', async () => {
    const me = await build(rows).profile('s-me', 'admin-1');
    expect(me.pointerType).toBe('touch');
    expect(me.deviceClass).toBe('android-app');
    const other = await build(rows).profile('s-a', 'admin-1');
    expect(other.pointerType).toBeNull();
    expect(other.deviceClass).toBeNull();
  });

  it('shows the account wins over the ranked challenges it started', async () => {
    // u1 has two wins of four started challenges.
    expect((await build(rows, 4).profile('s-me', 'admin-1')).account).toEqual({
      started: 4,
      won: 2,
      winRate: 0.5,
    });
    // Never more wins than starts, whatever the table holds.
    expect((await build(rows, 1).profile('s-me', 'admin-1')).account).toEqual({
      started: 2,
      won: 2,
      winRate: 1,
    });
  });
});
