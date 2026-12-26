import type { QuizSummary } from '$lib/canaquiz/api';
import type { MinesweeperAchievementsView } from '$lib/minesweeper/achievements';
import type {
  LeaderboardPage,
  MinesweeperPromos,
  MinesweeperStanding,
  MinesweeperPlayerProfile,
} from '$lib/minesweeper/api';
import { minutesAgo } from '../clock';
import { DEMO_PEOPLE, DEMO_USER } from '../fixtures/people';
import { get } from '../registry';

/** Best times of the fictional players, in milliseconds, fastest first; the viewer sits third. */
const TIMES_MS = [41_200, 47_800, 52_300, 58_900, 63_400, 71_000, 84_600, 97_500];
const ME = 2;

const OTHERS = DEMO_PEOPLE.filter((p) => p.id !== DEMO_USER.id);
const entries = TIMES_MS.map((durationMs, i) => {
  const who = i === ME ? DEMO_USER : OTHERS[i < ME ? i : i - 1];
  return {
    scoreId: `d8000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    rank: i + 1,
    userId: who.id,
    displayName: who.displayName,
    durationMs,
    moveCount: 38 + i * 3,
    verifiedAt: minutesAgo(60 * (i + 2)),
  };
});

get<LeaderboardPage>('/api/minesweeper/leaderboard', () => ({
  entries,
  total: entries.length,
}));
get<MinesweeperPromos>('/api/minesweeper/promos', () => ({
  promos: [{ promo: 2029, players: entries.length }],
  mine: 2029,
}));
get<MinesweeperStanding>('/api/minesweeper/me', () => ({
  personalBestMs: TIMES_MS[ME],
  rank: ME + 1,
  moveCount: entries[ME].moveCount,
  verifiedAt: entries[ME].verifiedAt,
}));
/** The profile of a demo player: the viewer's own carries the defeats, another member's has none (as the server shapes it). */
get<MinesweeperPlayerProfile>('/api/minesweeper/users/:id/profile', (_req, { id }) => {
  const at = Math.max(
    0,
    entries.findIndex((e) => e.userId === id)
  );
  const self = id === DEMO_USER.id;
  const wins = 9;
  return {
    visible: true,
    self,
    won: wins,
    bestMs: TIMES_MS[at],
    rank: at + 1,
    firstMs: TIMES_MS[at] + 55_000,
    bestRank: at + 1,
    promo: 2029,
    promoRank: at + 1,
    recent: [entries[at]].map(({ scoreId, durationMs, moveCount, verifiedAt }) => ({
      scoreId,
      durationMs,
      moveCount,
      verifiedAt,
    })),
    totals: {
      countedWins: wins,
      wins,
      minesFound: wins * 150,
      cellsCleared: wins * 426,
      playTimeMs: wins * 90_000,
      flagsPlaced: 212,
      guessesSurvived: 6,
      winsWithoutFlag: 2,
      fastestPace: 2.6,
    },
    records: { bestStreak: 4, bestBbbvPerSec: 3.4 },
    ...(self
      ? {
          played: 14,
          lost: 5,
          winRate: 9 / 14,
          own: {
            currentStreak: 2,
            medianBestMs: 71_000,
            medianBestBbbvPerSec: 2.9,
            cleanestWinPercent: 92,
            bestLossClearedPercent: 78,
          },
        }
      : {}),
  };
});
get<MinesweeperAchievementsView>('/api/minesweeper/achievements', () => ({
  earned: [],
  lockedSecrets: 0,
  total: 0,
  strip: [],
  chosen: false,
  masked: [],
  rarity: {},
}));

const quizzes: QuizSummary[] = [
  {
    id: 'd9000000-0000-4000-8000-000000000001',
    title: 'Culture générale fictive',
    description: 'Dix questions pour la démonstration.',
    defaultTimeLimitSec: 20,
    revision: 1,
    associationId: null,
    ownerId: DEMO_USER.id,
    questionCount: 10,
    createdAt: minutesAgo(60 * 24 * 9),
    updatedAt: minutesAgo(60 * 24 * 3),
  },
  {
    id: 'd9000000-0000-4000-8000-000000000002',
    title: 'Le campus en images',
    description: null,
    defaultTimeLimitSec: 30,
    revision: 2,
    associationId: null,
    ownerId: DEMO_USER.id,
    questionCount: 6,
    createdAt: minutesAgo(60 * 24 * 5),
    updatedAt: minutesAgo(60 * 24),
  },
];

get('/api/canaquiz/status', () => ({ open: true }));
get<QuizSummary[]>('/api/canaquiz/quizzes', () => quizzes);
