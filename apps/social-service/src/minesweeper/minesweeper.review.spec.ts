/**
 * THE REVIEW LIST (owner, 2026-12-03): which scores of the top of the ranking a moderator is asked to read,
 * and the account that keeps being refused. What these cases are built to catch: a score far down the ranking
 * accused (nobody loses a place to it), a score that predates a mark accused by it (nothing was measured), and
 * the list leaking to a member.
 */
import type { Repository } from 'typeorm';
import { MinesweeperService } from './minesweeper.service';
import {
  REPEATED_REJECTIONS,
  REVIEW_FLAG_TAP_FLOOR,
  REVIEW_GAME_PACE_CEILING,
  REVIEW_GAP_SHAPE_FLOOR,
  REVIEW_MEDIAN_GAP_FLOOR_MS,
  REVIEW_ODDS_FLOOR,
  REVIEW_GAP_TAIL_FLOOR,
  REVIEW_TRAVEL_RHO_FLOOR,
  REVIEW_TOP_RANKS,
  reviewReasons,
} from './minesweeper.review';
import type { MinesweeperBan } from './entities/minesweeper-ban.entity';
import type { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import type { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import type { MinesweeperScore } from './entities/minesweeper-score.entity';
import { noAchievements } from './minesweeper.achievements.stub';

const base = {
  rank: 3,
  witnessed: true as boolean | null,
  honestOdds: 0.5 as number | null,
  domTampered: false as boolean | null,
  travelRho: 0.5 as number | null,
  gapTail: 0.08 as number | null,
  gamePace: 2 as number | null,
  medianGapMs: 300 as number | null,
  gapShape: 3 as number | null,
  flagTapShare: 0.3 as number | null,
  rejections: 0,
};

describe('reviewReasons', () => {
  it('is empty for a witnessed, plausible score of an account never refused', () => {
    expect(reviewReasons(base)).toEqual([]);
  });
  it('names a game the server did not see begin', () => {
    expect(reviewReasons({ ...base, witnessed: false })).toEqual(['unwitnessed']);
  });
  it('names a win the odds make unlikely, and only below the floor', () => {
    expect(reviewReasons({ ...base, honestOdds: REVIEW_ODDS_FLOOR / 2 })).toEqual(['low_odds']);
    expect(reviewReasons({ ...base, honestOdds: REVIEW_ODDS_FLOOR })).toEqual([]);
  });
  it('names a board the client saw drawn on, and never one that did not say', () => {
    expect(reviewReasons({ ...base, domTampered: true })).toEqual(['dom_tampered']);
    expect(reviewReasons({ ...base, domTampered: null })).toEqual([]);
  });
  it('names a game whose times ignore the distance, only below the floor and never when unmeasured', () => {
    expect(reviewReasons({ ...base, travelRho: REVIEW_TRAVEL_RHO_FLOOR - 0.01 })).toEqual([
      'no_travel_time',
    ]);
    expect(reviewReasons({ ...base, travelRho: REVIEW_TRAVEL_RHO_FLOOR })).toEqual([]);
    expect(reviewReasons({ ...base, travelRho: null })).toEqual([]);
  });
  it('marks a game with no long pause, and never accuses a score that predates the mark', () => {
    expect(reviewReasons({ ...base, gapTail: REVIEW_GAP_TAIL_FLOOR - 0.001 })).toEqual([
      'no_long_pauses',
    ]);
    expect(reviewReasons({ ...base, gapTail: REVIEW_GAP_TAIL_FLOOR })).toEqual([]);
    expect(reviewReasons({ ...base, gapTail: null })).toEqual([]);
  });
  it('marks a whole game faster than the ceiling, at the boundary not, and never when unmeasured', () => {
    expect(reviewReasons({ ...base, gamePace: REVIEW_GAME_PACE_CEILING + 0.01 })).toEqual([
      'fast_game_pace',
    ]);
    expect(reviewReasons({ ...base, gamePace: REVIEW_GAME_PACE_CEILING })).toEqual([]);
    expect(reviewReasons({ ...base, gamePace: null })).toEqual([]);
  });
  it('marks a median gap under the floor, at the boundary not, and never when unmeasured', () => {
    expect(reviewReasons({ ...base, medianGapMs: REVIEW_MEDIAN_GAP_FLOOR_MS - 1 })).toEqual([
      'fast_median_gap',
    ]);
    expect(reviewReasons({ ...base, medianGapMs: REVIEW_MEDIAN_GAP_FLOOR_MS })).toEqual([]);
    expect(reviewReasons({ ...base, medianGapMs: null })).toEqual([]);
  });
  it('marks a flat shape of the gaps, at the boundary not, and never when unmeasured', () => {
    expect(reviewReasons({ ...base, gapShape: REVIEW_GAP_SHAPE_FLOOR - 0.01 })).toEqual([
      'narrow_rhythm',
    ]);
    expect(reviewReasons({ ...base, gapShape: REVIEW_GAP_SHAPE_FLOOR })).toEqual([]);
    expect(reviewReasons({ ...base, gapShape: null })).toEqual([]);
  });
  it('marks a game with almost no flag and no tap in vain, at the boundary not, and never when unmeasured', () => {
    expect(reviewReasons({ ...base, flagTapShare: REVIEW_FLAG_TAP_FLOOR - 0.001 })).toEqual([
      'no_flags_or_chords',
    ]);
    expect(reviewReasons({ ...base, flagTapShare: REVIEW_FLAG_TAP_FLOOR })).toEqual([]);
    expect(reviewReasons({ ...base, flagTapShare: null })).toEqual([]);
  });
  it('names an account refused again and again', () => {
    expect(reviewReasons({ ...base, rejections: REPEATED_REJECTIONS })).toEqual([
      'repeated_rejections',
    ]);
    expect(reviewReasons({ ...base, rejections: REPEATED_REJECTIONS - 1 })).toEqual([]);
  });
  it('accuses a score that predates a mark of nothing', () => {
    expect(reviewReasons({ ...base, witnessed: null, honestOdds: null })).toEqual([]);
  });
  it('reads only the top places', () => {
    const doubtful = { ...base, witnessed: false, honestOdds: 1e-6, rejections: 9 };
    expect(reviewReasons({ ...doubtful, rank: REVIEW_TOP_RANKS })).toHaveLength(3);
    expect(reviewReasons({ ...doubtful, rank: REVIEW_TOP_RANKS + 1 })).toEqual([]);
  });
});

describe('the ranking a global admin reads', () => {
  const row = (n: number, extra: Record<string, unknown> = {}) => ({
    scoreId: `s${n}`,
    userId: `u${n}`,
    durationMs: 10_000 + n * 1000,
    moveCount: 90,
    verifiedAt: new Date('2026-12-01T10:00:00Z'),
    witnessed: true,
    honestOdds: 0.9,
    ...extra,
  });
  const build = (rows: unknown[]) => {
    const challenges = {
      // Refused challenges per account: u2 has been refused three times today.
      query: async () => [{ userId: 'u2', n: 3 }],
    };
    const scores = {
      query: async (sql: string) => (sql.includes('DISTINCT ON') ? rows : []),
    };
    return new MinesweeperService(
      challenges as unknown as Repository<MinesweeperChallenge>,
      scores as unknown as Repository<MinesweeperScore>,
      { count: async () => 0 } as unknown as Repository<MinesweeperBan>,
      {} as unknown as Repository<MinesweeperReplay>,
      noAchievements
    );
  };
  const rows = [
    row(1, { witnessed: false }),
    row(2),
    row(3, { honestOdds: 1e-5 }),
    row(4),
    row(5, { gamePace: 3.2, medianGapMs: 150, gapShape: 2, flagTapShare: 0.05 }),
  ];

  it('tells which places are worth a read, and why', async () => {
    const page = await build(rows).leaderboard(10, 'admin', 0, undefined, true);
    expect(page.entries.map((e) => (e as { review: string[] }).review)).toEqual([
      ['unwitnessed'],
      ['repeated_rejections'],
      ['low_odds'],
      [],
      ['fast_game_pace', 'fast_median_gap', 'narrow_rhythm', 'no_flags_or_chords'],
    ]);
  });

  it('tells a member nothing of it', async () => {
    const page = await build(rows).leaderboard(10, 'member', 0);
    for (const e of page.entries) expect(e).not.toHaveProperty('review');
  });
});
