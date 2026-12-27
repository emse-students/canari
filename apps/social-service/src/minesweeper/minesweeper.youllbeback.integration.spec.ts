/**
 * THE RANK EVENTS AND "YOU'LL BE BACK" against a REAL PostgreSQL (owner, 2026-12-17; docs/wiki/decisions/2026-12-17/
 * minesweeper-player-profile.md): the live query `/* ach:youllbeback *\/`, the one-time silent catch-up of migration 231
 * ("You'll be back", "I'll be back", "Il ne peut en rester qu'un", "Je suis le roi du monde"), and the events judged on
 * the CURRENT standing at a refresh. Passed then repassed, behind from the start, a banned or removed rival, two rivals,
 * an equal time, a promo of ONE player then two, an event later lost that stays, and every replay adding nothing.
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
      '254_minesweeper_loss_summaries.sql',
    ])
      await q(migration(f));
    await createModerationJournal({ query: (sql) => q(sql) });
    for (const id of ['p1', 'r1', 'p2', 'r2', 'p3', 'r3', 'p4', 'r4', 'p5', 'ra', 'rb', 'p6', 'r6'])
      await q(`INSERT INTO users (id, "displayName", promo) VALUES ($1, $1, 2026)`, [id]);
    for (const [id, promo] of [
      ['h1', 2031],
      ['h2', 2031],
      ['hb', 2031],
      ['hr', 2033],
      ['c1', 2034],
      ['c2', 2034],
      ['c3', 2035],
    ] as const)
      await q(`INSERT INTO users (id, "displayName", promo) VALUES ($1, $1, $2)`, [id, promo]);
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

  /** A stored score with no judging at all: what a win written before the achievements looks like. */
  const raw = (label: string, userId: string, ms: number, step: number) =>
    score(label, userId, ms, step);

  const roles = async (userId: string, id: string) =>
    (
      await q(
        `SELECT "scoreId", "earnedAt" FROM minesweeper_achievements WHERE "userId" = $1 AND achievement = $2`,
        [userId, id]
      )
    ).rows;

  it('migration 231 catches the rank events up from history, by the live rules, each at its earliest moment', async () => {
    // h1 is first of promo 2031 ALONE (and faster than every other player of the schema), then h2 arrives, then h1
    // improves again; hb is banned and fastest.
    await raw('h1a', 'h1', 5_000, 30);
    await raw('h1b', 'h1', 4_000, 31); // a best, but ONE player of the promo had scored: no promo first
    await q(`INSERT INTO minesweeper_bans ("userId", "bannedBy") VALUES ('hb', 'admin')`);
    await raw('hb1', 'hb', 500, 32); // banned: no one
    await raw('h2a', 'h2', 9_000, 33); // two players now; h2 is behind
    await raw('h1c', 'h1', 4_500, 34); // two players of the promo, NOT a best: no highlander here
    await raw('h1d', 'h1', 3_000, 35); // a best with two players: highlander here
    await raw('hra', 'hr', 1_000, 36); // later, faster than everyone: h1 loses the standing (the events stay)
    await q(migration('231_minesweeper_flags_placed.sql'));

    const king = await roles('h1', 'king');
    expect(king).toHaveLength(1);
    // First overall (faster than every other player stored) from the first score on: that earliest moment, its best score.
    expect(king[0].scoreId).toBe(scoreIds.get('h1a'));
    expect(new Date(king[0].earnedAt).toISOString()).toBe(at(30).toISOString());
    const highlander = await roles('h1', 'highlander');
    expect(highlander).toHaveLength(1);
    expect(highlander[0].scoreId).toBe(scoreIds.get('h1d')); // NOT at the solo best, and not at the slower win
    const back = await roles('h1', 'back');
    expect(back).toHaveLength(1);
    expect(back[0].scoreId).toBe(scoreIds.get('h1b')); // the earliest win that beat the earlier ones
    // h2 was behind at its one score; the banned player holds nothing; hr is first overall among three, alone in its promo.
    for (const id of ['king', 'highlander', 'back']) {
      expect(await roles('h2', id)).toHaveLength(0);
      expect(await roles('hb', id)).toHaveLength(0);
    }
    expect(await roles('hr', 'king')).toHaveLength(1);
    expect(await roles('hr', 'highlander')).toHaveLength(0);
    // An event later lost (hr passed h1) stays, and a second run changes nothing.
    const before = (await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0].n;
    await q(migration('231_minesweeper_flags_placed.sql'));
    expect((await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0].n).toBe(
      before
    );
  });

  it('a refresh takes the CURRENT standing: first now earns the event without a new win, and a later passer takes nothing', async () => {
    await raw('c1a', 'c1', 900, 40);
    await raw('c1b', 'c1', 700, 41);
    await raw('c2a', 'c2', 6_000, 42);
    // Silent by type: a refresh announces nothing, it only writes the rows.
    expect(await achievements.refresh('c1')).toBeUndefined();
    const held1 = (
      await q(`SELECT achievement FROM minesweeper_achievements WHERE "userId" = 'c1'`)
    ).rows.map((r) => r.achievement);
    expect(held1).toEqual(expect.arrayContaining(['topgun', 'king', 'highlander', 'back']));
    expect((await roles('c1', 'king'))[0].scoreId).toBe(scoreIds.get('c1b'));
    expect(await achievements.refresh('c2')).toBeUndefined();
    const held2 = (
      await q(`SELECT achievement FROM minesweeper_achievements WHERE "userId" = 'c2'`)
    ).rows.map((r) => r.achievement);
    expect(held2).toContain('topgun');
    expect(held2).not.toContain('king');
    expect(held2).not.toContain('highlander');
    // c3 passes c1 afterwards: c1 keeps the events (a badge is never taken for another person's act).
    await raw('c3a', 'c3', 200, 43);
    await achievements.refresh('c1');
    expect(await roles('c1', 'king')).toHaveLength(1);
    // And refreshing again adds nothing.
    const rowsBefore = (await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0]
      .n;
    await achievements.refresh('c1');
    expect((await q(`SELECT count(*)::int AS n FROM minesweeper_achievements`)).rows[0].n).toBe(
      rowsBefore
    );
    // A settle (the player's own read) is silent too.
    expect(await achievements.settle('c2')).toBeUndefined();
    // Only the removal of its OWN credited score revokes it.
    await service.removeScore(scoreIds.get('c1b')!, 'admin');
    takeLogged('warn', /^minesweeper score removed id=[0-9a-f-]{36} user=c1 /);
    takeEvery('warn', /^minesweeper achievement revoked user=c1 /);
    expect(await roles('c1', 'king')).toHaveLength(0);
  });
});
