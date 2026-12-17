/**
 * "YOU'LL BE BACK" against a REAL PostgreSQL (owner, 2026-12-17; docs/wiki/frontend/modules/minesweeper.md,
 * "Achievements"): a win that is the player's new best AND takes the place back from a rival who had passed them.
 * Covers the live query `/* ach:youllbeback *\/` and the one-time silent catch-up of migration 231:
 * passed then repassed, behind from the start, a rival who is banned or whose score was removed, two rivals, an equal
 * time, and the replay of the catch-up adding nothing.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- minesweeper.youllbeback.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { MinesweeperService } from './minesweeper.service';
import { takeEvery, takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/** A fixed, increasing instant per step, so "had passed" is read from deterministic `verifiedAt`s. */
const at = (step: number) => new Date(Date.UTC(2026, 11, 1, 10, step, 0));

maybe('minesweeper "You\'ll be back" against PostgreSQL', () => {
  const schema = `ms_ybb_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let achievements: MinesweeperAchievementsService;
  let service: MinesweeperService;
  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);
  const scoreIds = new Map<string, string>();

  /** One verified score at `step`, with the submitted challenge its foreign key needs. */
  async function score(label: string, userId: string, durationMs: number, step: number) {
    const challenge = await q(
      `INSERT INTO minesweeper_challenges ("userId", seed, width, height, "mineCount", "startedAt", "expiresAt", status, "playedAt")
       VALUES ($1, 's', 18, 32, 150, now(), now(), 'submitted', now()) RETURNING id`,
      [userId]
    );
    const row = await q(
      `INSERT INTO minesweeper_scores ("challengeId", "userId", "durationMs", "moveCount", "verifiedAt")
       VALUES ($1, $2, $3, 90, $4) RETURNING id`,
      [challenge.rows[0].id, userId, durationMs, at(step)]
    );
    scoreIds.set(label, row.rows[0].id as string);
    return row.rows[0].id as string;
  }

  /** Records a win and judges it, like the submit path does; returns the ids newly earned. */
  async function win(label: string, userId: string, durationMs: number, step: number) {
    const id = await score(label, userId, durationMs, step);
    return (await achievements.judgeNewWin(userId, id)).map((k) => k.id);
  }

  const rows = async (userId: string) =>
    (
      await q(
        `SELECT "scoreId", "earnedAt" FROM minesweeper_achievements WHERE "userId" = $1 AND achievement = 'youllbeback'`,
        [userId]
      )
    ).rows;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`SET search_path TO ${schema}, public`);
    await q(`CREATE TABLE users (id varchar(255) PRIMARY KEY, "displayName" varchar, promo int,
      cursus jsonb NOT NULL DEFAULT '[]', posts text[] NOT NULL DEFAULT '{}')`);
    for (const f of [
      '018_minesweeper_leaderboard.sql',
      '070_minesweeper_bans.sql',
      '170_minesweeper_challenge_generator_version.sql',
      '175_minesweeper_replays.sql',
      '197_minesweeper_witnessed_start.sql',
      '198_minesweeper_honest_odds.sql',
      '201_minesweeper_dom_tampered.sql',
      '202_minesweeper_travel_rho.sql',
      '204_minesweeper_replays_packed.sql',
      '206_minesweeper_gap_tail.sql',
      '209_minesweeper_review_marks.sql',
      '210_minesweeper_play_context.sql',
      '217_minesweeper_achievements.sql',
      '221_minesweeper_super8_topgun_catchup.sql',
      '231_minesweeper_flags_placed.sql',
    ])
      await q(migration(f));
    await createModerationJournal({ query: (sql) => q(sql) });
    for (const id of ['p1', 'r1', 'p2', 'r2', 'p3', 'r3', 'p4', 'r4', 'p5', 'ra', 'rb', 'p6', 'r6'])
      await q(`INSERT INTO users (id, "displayName", promo) VALUES ($1, $1, 2026)`, [id]);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        MinesweeperChallenge,
        MinesweeperScore,
        MinesweeperBan,
        MinesweeperReplay,
        MinesweeperAchievement,
      ],
      synchronize: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    achievements = new MinesweeperAchievementsService(ds.getRepository(MinesweeperAchievement));
    service = new MinesweeperService(
      ds.getRepository(MinesweeperChallenge),
      ds.getRepository(MinesweeperScore),
      ds.getRepository(MinesweeperBan),
      ds.getRepository(MinesweeperReplay),
      achievements
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await q(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('awards a win that is a new best and passes a rival who had passed the player', async () => {
    await win('p1a', 'p1', 50_000, 1); // the player's first best
    await win('r1a', 'r1', 60_000, 2); // the rival, behind: the player is ahead
    await win('r1b', 'r1', 40_000, 3); // the rival passes the player
    const won = await win('p1b', 'p1', 30_000, 4); // the player passes them back
    expect(won).toContain('youllbeback');
    expect(won).toContain('back');
    const held = await rows('p1');
    expect(held).toHaveLength(1);
    expect(held[0].scoreId).toBe(scoreIds.get('p1b'));
  });

  it('gives nothing to a player who was behind from the start', async () => {
    await win('r2a', 'r2', 50_000, 5);
    await win('p2a', 'p2', 60_000, 6); // behind from the start
    await win('r2b', 'r2', 40_000, 7);
    const won = await win('p2b', 'p2', 30_000, 8);
    expect(won).toContain('back');
    expect(won).not.toContain('youllbeback');
  });

  it('gives nothing when the rival is banned, or when the passing score was removed', async () => {
    await win('p3a', 'p3', 50_000, 9);
    await win('r3a', 'r3', 60_000, 10);
    await win('r3b', 'r3', 40_000, 11);
    await q(`INSERT INTO minesweeper_bans ("userId", "bannedBy") VALUES ('r3', 'admin')`);
    expect(await win('p3b', 'p3', 30_000, 12)).not.toContain('youllbeback');

    await win('p4a', 'p4', 50_000, 13);
    await win('r4a', 'r4', 60_000, 14);
    await win('r4b', 'r4', 40_000, 15);
    await service.removeScore(scoreIds.get('r4b')!, 'admin');
    takeLogged('warn', /^minesweeper score removed id=[0-9a-f-]{36} user=r4 /);
    takeEvery('warn', /^minesweeper achievement revoked user=r4 /);
    expect(await win('p4b', 'p4', 30_000, 16)).not.toContain('youllbeback');
  });

  it('is earned once with two rivals, and judging the same win again adds nothing', async () => {
    await win('p5a', 'p5', 50_000, 17);
    await win('ra1', 'ra', 60_000, 18);
    await win('rb1', 'rb', 55_000, 19);
    await win('ra2', 'ra', 45_000, 20); // only ra passes the player
    const won = await win('p5b', 'p5', 30_000, 21);
    expect(won).toContain('youllbeback');
    expect(await rows('p5')).toHaveLength(1);
    const again = await achievements.judgeNewWin('p5', scoreIds.get('p5b')!);
    expect(again.map((k) => k.id)).not.toContain('youllbeback');
    expect(await rows('p5')).toHaveLength(1);
  });

  it('does not count an equal time', async () => {
    await win('p6a', 'p6', 50_000, 22);
    await win('r6a', 'r6', 60_000, 23);
    await win('r6b', 'r6', 40_000, 24);
    expect(await win('p6b', 'p6', 40_000, 25)).not.toContain('youllbeback');
  });

  it('migration 231 catches the pass up silently from history, once, and a replay adds nothing', async () => {
    await q(`DELETE FROM minesweeper_achievements WHERE achievement = 'youllbeback'`);
    await q(migration('231_minesweeper_flags_placed.sql'));
    // p1 and p5 qualify (their banned/removed/behind/equal cases do not); each is credited to the winning score.
    const p1 = await rows('p1');
    expect(p1).toHaveLength(1);
    expect(p1[0].scoreId).toBe(scoreIds.get('p1b'));
    expect(new Date(p1[0].earnedAt).toISOString()).toBe(at(4).toISOString());
    expect(await rows('p5')).toHaveLength(1);
    for (const u of ['p2', 'p3', 'p4', 'p6']) expect(await rows(u)).toHaveLength(0);
    const before = (await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0].n;
    await q(migration('231_minesweeper_flags_placed.sql'));
    expect((await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0].n).toBe(
      before
    );
  });
});
