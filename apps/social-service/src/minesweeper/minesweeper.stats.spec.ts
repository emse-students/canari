/**
 * MINESWEEPER STATS AND PAGING (2026-11-04): a player's own ranked record, and a leaderboard that
 * pages. The server only knows RANKED games - a casual game never opens a challenge - so "played" is
 * the player's challenges and "won" their stored scores.
 *
 * Pinned: the shape and the arithmetic of `stats` (lost = played - won, a rate that is null rather
 * than NaN for a player who never played, `won` never above `played`), the offset and `total` of the
 * leaderboard with ranks that continue across pages, and a negative or fractional offset clamped.
 * The SQL itself (DISTINCT ON, the best-rank LATERAL) needs a real PostgreSQL and none is available here.
 */
import type { Repository } from 'typeorm';
import { MinesweeperService } from './minesweeper.service';
import type { MinesweeperBan } from './entities/minesweeper-ban.entity';
import type { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import type { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import type { MinesweeperScore } from './entities/minesweeper-score.entity';
import { noAchievements } from './minesweeper.achievements.stub';

interface Fixture {
  played: number;
  aggregate: { won: number; best: number | null };
  recent: Array<{ scoreId: string; durationMs: number; moveCount: number; verifiedAt: Date }>;
  leaderboardRows: Array<{
    scoreId: string;
    userId: string;
    durationMs: number;
    moveCount: number;
    verifiedAt: Date;
  }>;
  rankCount: number;
  firstMs: number | null;
  bestRank: number | null;
  promoStanding: { promo: number; rank: number } | null;
  personalBest: { durationMs: number; moveCount: number; verifiedAt: Date } | null;
}

function build(f: Partial<Fixture> = {}) {
  const fx: Fixture = {
    played: 0,
    aggregate: { won: 0, best: null },
    recent: [],
    leaderboardRows: [],
    rankCount: 0,
    firstMs: null,
    bestRank: null,
    promoStanding: null,
    personalBest: null,
    ...f,
  };
  const challenges = {
    query: async () => [{ played: fx.played }],
  };
  const scores = {
    findOne: async () => fx.personalBest,
    query: async (sql: string) => {
      if (sql.includes('COUNT(*)::int AS won')) return [fx.aggregate];
      if (sql.includes('stats:first'))
        return fx.firstMs === null ? [] : [{ durationMs: fx.firstMs }];
      if (sql.includes('stats:bestrank')) return [{ best: fx.bestRank }];
      if (sql.includes('stats:promorank')) return fx.promoStanding ? [fx.promoStanding] : [];
      if (sql.includes('LIMIT')) return fx.recent;
      if (sql.includes('DISTINCT ON')) return fx.leaderboardRows;
      if (sql.includes('FROM users')) return [];
      if (sql.includes('bests')) return [{ cnt: fx.rankCount }];
      return [];
    },
  };
  const bans = { count: async () => 0 };
  return new MinesweeperService(
    challenges as unknown as Repository<MinesweeperChallenge>,
    scores as unknown as Repository<MinesweeperScore>,
    bans as unknown as Repository<MinesweeperBan>,
    {} as unknown as Repository<MinesweeperReplay>,
    noAchievements
  );
}

const row = (n: number) => ({
  scoreId: `s${n}`,
  userId: `u${n}`,
  durationMs: 10_000 + n * 1000,
  moveCount: 90,
  verifiedAt: new Date('2026-11-01T10:00:00Z'),
});

describe('MinesweeperService.stats - what counts as played', () => {
  it('counts started, submitted and rejected challenges and the legacy rows, never a recent unplayed spare', async () => {
    const queries: string[] = [];
    const service = build({ played: 3 });
    const challengesRepo = (service as unknown as { challenges: { query: (s: string) => unknown } })
      .challenges;
    const original = challengesRepo.query;
    challengesRepo.query = async (sql: string) => {
      queries.push(sql);
      return original(sql);
    };
    await service.stats('me');
    expect(queries[0]).toContain("status IN ('played', 'submitted', 'rejected', 'expired')");
    // An open row counts only when issued before the cutoff (it was a started game then).
    expect(queries[0]).toContain('status = \'open\' AND "startedAt" <');
    expect(queries[0]).not.toContain("'void'");
  });
});

describe('MinesweeperService.stats - the promo tile', () => {
  const when = new Date('2026-11-02T09:00:00Z');
  const won = {
    played: 2,
    aggregate: { won: 2, best: 41_000 },
    personalBest: { durationMs: 41_000, moveCount: 90, verifiedAt: when },
  };

  it('carries the rank among the promo and the promo itself', async () => {
    const stats = await build({ ...won, promoStanding: { promo: 2026, rank: 3 } }).stats('me');
    expect(stats).toMatchObject({ promo: 2026, promoRank: 3 });
  });

  it('is null for a player with no promo, and for one with no win (no query is made)', async () => {
    expect(await build({ ...won }).stats('me')).toMatchObject({ promo: null, promoRank: null });
    const lone = build({ promoStanding: { promo: 2026, rank: 1 } });
    expect(await lone.stats('me')).toMatchObject({ promo: null, promoRank: null });
  });
});

describe('MinesweeperService.stats', () => {
  it('is all zeros and a null rate for a player who never played ranked', async () => {
    const stats = await build().stats('me');
    expect(stats).toMatchObject({
      played: 0,
      won: 0,
      lost: 0,
      winRate: null,
      bestMs: null,
      rank: null,
      firstMs: null,
      bestRank: null,
      recent: [],
    });
  });

  it('counts a challenge that never became a score as a loss', async () => {
    const when = new Date('2026-11-02T09:00:00Z');
    const stats = await build({
      played: 8,
      aggregate: { won: 2, best: 41_000 },
      recent: [
        { scoreId: 'a', durationMs: 41_000, moveCount: 90, verifiedAt: when },
        { scoreId: 'b', durationMs: 59_000, moveCount: 95, verifiedAt: when },
      ],
      personalBest: { durationMs: 41_000, moveCount: 90, verifiedAt: when },
      rankCount: 3,
    }).stats('me');
    expect(stats.played).toBe(8);
    expect(stats.won).toBe(2);
    expect(stats.lost).toBe(6);
    expect(stats.winRate).toBeCloseTo(0.25);
    expect(stats.bestMs).toBe(41_000);
    expect(stats.rank).toBe(4);
    expect(stats.recent.map((r) => r.scoreId)).toEqual(['a', 'b']);
    expect(stats.recent[0].verifiedAt).toBe(when.toISOString());
  });

  it('carries the first win and the best rank ever, for the gain since the start', async () => {
    const stats = await build({
      played: 3,
      aggregate: { won: 3, best: 41_000 },
      firstMs: 230_000,
      bestRank: 2,
      personalBest: {
        durationMs: 41_000,
        moveCount: 90,
        verifiedAt: new Date('2026-11-02T09:00:00Z'),
      },
    }).stats('me');
    expect(stats.firstMs).toBe(230_000);
    expect(stats.bestRank).toBe(2);
  });

  it('never reports more wins than games played', async () => {
    const stats = await build({
      played: 1,
      aggregate: { won: 3, best: 30_000 },
    }).stats('me');
    expect(stats.played).toBe(3);
    expect(stats.lost).toBe(0);
    expect(stats.winRate).toBe(1);
  });
});

describe('MinesweeperService.leaderboard paging', () => {
  const rows = Array.from({ length: 25 }, (_, i) => row(i + 1));

  it('returns the first page with the total of ranked players', async () => {
    const page = await build({ leaderboardRows: rows }).leaderboard(10, 'me', 0);
    expect(page.total).toBe(25);
    expect(page.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('continues the ranks on the next page and stops short on the last one', async () => {
    const service = build({ leaderboardRows: rows });
    const second = await service.leaderboard(10, 'me', 10);
    expect(second.entries[0]).toMatchObject({ rank: 11, userId: 'u11' });
    const last = await service.leaderboard(10, 'me', 20);
    expect(last.entries.map((e) => e.rank)).toEqual([21, 22, 23, 24, 25]);
    expect((await service.leaderboard(10, 'me', 40)).entries).toEqual([]);
  });

  it('clamps a negative or fractional offset to a real place', async () => {
    const service = build({ leaderboardRows: rows });
    expect((await service.leaderboard(5, 'me', -7)).entries[0].rank).toBe(1);
    expect((await service.leaderboard(5, 'me', 2.9)).entries[0].rank).toBe(3);
  });

  it('keeps the 50-per-page cap', async () => {
    const many = Array.from({ length: 80 }, (_, i) => row(i + 1));
    expect((await build({ leaderboardRows: many }).leaderboard(500, 'me', 0)).entries).toHaveLength(
      50
    );
  });
});
