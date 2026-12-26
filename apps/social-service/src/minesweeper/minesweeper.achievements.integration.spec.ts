/**
 * MINESWEEPER ACHIEVEMENTS against a REAL PostgreSQL (owner, 2026-12-15; docs/wiki/frontend/modules/minesweeper.md,
 * "Achievements"). The unit spec runs the judge on fakes; this one runs the SQL the fakes only emulate:
 *
 * - migration 217 (the table, its composite key, the five nullable facts on the scores, and that it runs twice);
 * - migration 221 (the "Super 8" fact, and the one-time silent catch-up of "Top Gun");
 * - the rank queries `/* ach:overall *\/` and `/* ach:promo *\/` (a standing at the moment of one win, the promo
 *   minimum of two players, a banned player and a player with no promo standing nowhere) and `/* ach:back *\/`;
 * - the foreign key's `ON DELETE SET NULL` and the revoke a moderator's removal of a score triggers;
 * - the declarations (`declare`: the challenge checks, the idempotence) and the stats queries `/* stats:first *\/`,
 *   `/* stats:bestrank *\/` and `/* stats:promorank *\/`.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`; CI's `test-social-integration` sets it.
 * Locally, against any throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- minesweeper.achievements.integration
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
import { SECRET_ACHIEVEMENT_IDS } from './minesweeper.achievements';
import { takeEvery, takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/** The cast: a, b and c are promo 2026 (c is banned), d is promo 2027, e plays no ranked win, f has no cursus. */
const PEOPLE: Array<[string, number | null]> = [
  ['a', 2026],
  ['b', 2026],
  ['c', 2026],
  ['d', 2027],
  ['e', 2026],
  ['f', null],
  ['g', 2026],
];

/** A fixed, increasing instant per step, so "the standing at the moment of a win" is deterministic. */
const at = (step: number) => new Date(Date.UTC(2026, 11, 1, 10, step, 0));

maybe('minesweeper achievements against PostgreSQL', () => {
  const schema = `ms_ach_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let achievements: MinesweeperAchievementsService;
  let service: MinesweeperService;
  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);
  const scoreIds = new Map<string, string>();

  /** One verified score at `step` (an instant), with the submitted challenge its foreign key needs. */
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
    return { scoreId: row.rows[0].id as string, challengeId: challenge.rows[0].id as string };
  }

  /** A ranked challenge of `userId` whose first dig the server heard (`started`) and that no win settled. */
  async function openChallenge(userId: string, started: boolean) {
    const row = await q(
      `INSERT INTO minesweeper_challenges ("userId", seed, width, height, "mineCount", "startedAt", "expiresAt", status, "playedAt")
       VALUES ($1, 's', 18, 32, 150, now(), now() + interval '1 day', 'open', ${started ? 'now()' : 'NULL'}) RETURNING id`,
      [userId]
    );
    return row.rows[0].id as string;
  }

  const ids = (keys: Array<{ id: string }>) => keys.map((k) => k.id);
  const held = async (userId: string) => (await achievements.view(userId)).earned.map((e) => e.id);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`SET search_path TO ${schema}, public`);
    await q(`CREATE TABLE users (id varchar(255) PRIMARY KEY, "displayName" varchar, promo int,
      cursus jsonb NOT NULL DEFAULT '[]', posts text[] NOT NULL DEFAULT '{}')`);
    await q(migration('018_minesweeper_leaderboard.sql'));
    await q(migration('070_minesweeper_bans.sql'));
    await q(migration('197_minesweeper_witnessed_start.sql'));
    await q(migration('198_minesweeper_honest_odds.sql'));
    await q(migration('201_minesweeper_dom_tampered.sql'));
    await q(migration('202_minesweeper_travel_rho.sql'));
    await q(migration('206_minesweeper_gap_tail.sql'));
    await q(migration('209_minesweeper_review_marks.sql'));
    await q(migration('210_minesweeper_play_context.sql'));
    // The migration under test, applied for real (the table needs `minesweeper_scores` first).
    await q(migration('217_minesweeper_achievements.sql'));
    await q(migration('221_minesweeper_super8_topgun_catchup.sql'));
    await q(migration('231_minesweeper_flags_placed.sql'));
    await q(migration('254_minesweeper_loss_summaries.sql'));
    await createModerationJournal({ query: (sql) => q(sql) });
    for (const [id, promo] of PEOPLE) {
      await q(`INSERT INTO users (id, "displayName", promo) VALUES ($1, $2, $3)`, [
        id,
        id.toUpperCase(),
        promo,
      ]);
    }
    await q(`INSERT INTO minesweeper_bans ("userId", "bannedBy") VALUES ('c', 'admin')`);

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

  it('migration 217: the table, its composite key and the five nullable facts exist, and a second run changes nothing', async () => {
    await q(migration('217_minesweeper_achievements.sql'));
    const cols = await q(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'minesweeper_scores'
         AND column_name = ANY($1)`,
      [['guessCount', 'flagActions', 'wastedMoves', 'wrongFlags', 'allMinesFlagged', 'hasEight']]
    );
    expect(cols.rows).toHaveLength(6);
    const key = await q(
      `SELECT a.attname FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
       WHERE i.indrelid = 'minesweeper_achievements'::regclass AND i.indisprimary`
    );
    expect(key.rows.map((r) => r.attname).sort()).toEqual(['achievement', 'tier', 'userId']);
  });

  it('awards the rank events from the standing at the moment of each win (ach:overall, ach:promo, ach:back)', async () => {
    // t1: a is alone: first of the ranking is no place (two players at least), but Top Gun needs only the rank.
    const a1 = await score('a1', 'a', 40_000, 1);
    const w1 = ids(await achievements.judgeNewWin('a', a1.scoreId));
    expect(w1).toContain('topgun');
    expect(w1).not.toContain('king');
    expect(w1).not.toContain('highlander');
    expect(w1).not.toContain('back');

    // t2: b beats a: first overall AND first of the promo 2026, among two.
    const b1 = await score('b1', 'b', 30_000, 2);
    const w2 = ids(await achievements.judgeNewWin('b', b1.scoreId));
    expect(w2).toEqual(expect.arrayContaining(['topgun', 'king', 'highlander']));

    // t3: a beats their own best and retakes both firsts.
    const a3 = await score('a3', 'a', 20_000, 3);
    const w3 = ids(await achievements.judgeNewWin('a', a3.scoreId));
    expect(w3).toEqual(expect.arrayContaining(['back', 'king', 'highlander']));
    expect(w3).not.toContain('topgun');

    // t4: d (promo 2027) is first overall, but alone in their promo: no Highlander.
    const d1 = await score('d1', 'd', 10_000, 4);
    const w4 = ids(await achievements.judgeNewWin('d', d1.scoreId));
    expect(w4).toEqual(expect.arrayContaining(['topgun', 'king']));
    expect(w4).not.toContain('highlander');
  });

  it('gives no standing to a banned player', async () => {
    const c1 = await score('c1', 'c', 5_000, 5);
    const won = ids(await achievements.judgeNewWin('c', c1.scoreId));
    for (const id of ['topgun', 'king', 'highlander', 'back']) expect(won).not.toContain(id);
    // The rows stay, the view hides them (as for the scores): a banned player shows nothing earned.
    const view = await achievements.view('c');
    expect(view.earned).toEqual([]);
    expect(view.lockedSecrets).toBe(SECRET_ACHIEVEMENT_IDS.length);
  });

  it('gives no promo standing to a player with no cursus, and counts the others for their overall rank', async () => {
    const f1 = await score('f1', 'f', 35_000, 6);
    const won = ids(await achievements.judgeNewWin('f', f1.scoreId));
    // Fourth of the ranking (a 20 s, b 30 s, d 10 s ahead; the banned c is no one): in the top ten, not first.
    expect(won).toContain('topgun');
    expect(won).not.toContain('king');
    expect(won).not.toContain('highlander');
  });

  it('stats:first and stats:bestrank answer from the scores at the moment of each personal best', async () => {
    // `private` for TypeScript only: the queries are the point, and `stats()` also runs unrelated ones.
    const first = (u: string) => service['firstWinMs'](u);
    const best = (u: string) => service['bestRankEver'](u);
    expect(await first('a')).toBe(40_000);
    expect(await first('g')).toBeNull();
    // a was first when each personal best was set (alone, then ahead of b's 30 s).
    expect(await best('a')).toBe(1);
    // f's only win came after a (20 s), b (30 s) and d (10 s): rank 4; the banned c does not count.
    expect(await best('f')).toBe(4);
    expect(await best('g')).toBeNull();
  });

  it('stats:promorank counts the ranked players of the caller own promo only', async () => {
    const promoRank = (u: string) => service['promoRankOf'](u);
    // Promo 2026 holds a (20 s) and b (30 s); the banned c is no one.
    expect(await promoRank('a')).toEqual({ promo: 2026, rank: 1 });
    expect(await promoRank('b')).toEqual({ promo: 2026, rank: 2 });
    // d is alone in 2027 (the faster ones of 2026 do not count there); f has no cursus.
    expect(await promoRank('d')).toEqual({ promo: 2027, rank: 1 });
    expect(await promoRank('f')).toBeNull();
    // g has a promo and no win: the query itself answers null.
    expect(await promoRank('g')).toBeNull();
  });

  it('declare: a declaration with no game, the challenge checks, and the idempotence', async () => {
    // The tutorial and the old entry need no challenge; a second declare answers nothing.
    expect(ids(await achievements.declare('e', 'og'))).toContain('og');
    expect(await achievements.declare('e', 'og')).toEqual([]);

    // A game-bound one needs a challenge, the caller's, started.
    await expect(achievements.declare('e', 'chief')).rejects.toThrow(
      'A ranked challenge is required'
    );
    takeLogged('warn', 'minesweeper declare refused: no challenge user=e id=chief');
    const others = await openChallenge('f', true);
    await expect(achievements.declare('e', 'chief', others)).rejects.toThrow('Challenge not found');
    takeLogged('warn', 'minesweeper declare refused: unknown challenge user=e id=chief');
    const unstarted = await openChallenge('e', false);
    // Classified by the typed code the client reads, never by the message.
    await expect(achievements.declare('e', 'chief', unstarted)).rejects.toMatchObject({
      response: { code: 'challenge_not_started' },
    });
    takeLogged('warn', 'minesweeper declare refused: not started user=e id=chief');

    const started = await openChallenge('e', true);
    expect(ids(await achievements.declare('e', 'chief', started))).toContain('chief');
    // A loss cause is refused for a challenge that was won, and accepted for one left undecided.
    await expect(
      achievements.declare(
        'a',
        'tchao',
        (
          await q(`SELECT "challengeId" FROM minesweeper_scores WHERE id = $1`, [
            scoreIds.get('a1'),
          ])
        ).rows[0].challengeId
      )
    ).rejects.toThrow('Challenge is not a lost game');
    takeLogged('warn', 'minesweeper declare refused: game not lost user=a id=tchao');
    expect(ids(await achievements.declare('e', 'tchao', started))).toContain('tchao');
    expect(await held('e')).toEqual(expect.arrayContaining(['og', 'chief', 'tchao']));
  });

  it('removing the score that earned an event revokes it (ON DELETE SET NULL, then the reconcile), and keeps the others', async () => {
    expect(await held('a')).toEqual(
      expect.arrayContaining(['topgun', 'back', 'king', 'highlander'])
    );
    await service.removeScore(scoreIds.get('a3')!, 'admin');
    takeLogged('warn', /^minesweeper score removed id=[0-9a-f-]{36} user=a ms=20000 by=admin$/);
    takeEvery('warn', /^minesweeper achievement revoked user=a /);
    const after = await held('a');
    // Back, King and Highlander were credited to the removed win; Top Gun to the first one, which survives.
    for (const id of ['back', 'king', 'highlander']) expect(after).not.toContain(id);
    expect(after).toContain('topgun');
    const orphans = await q(
      `SELECT 1 FROM minesweeper_achievements WHERE "userId" = 'a' AND "scoreId" IS NULL
         AND achievement IN ('back', 'king', 'highlander')`
    );
    expect(orphans.rows).toHaveLength(0);
  });

  it('migration 221 gives "Top Gun" once, silently, to the top ten NOW: ties share a place, a ban is no one, the row sits on the best score', async () => {
    // Twelve fresh players faster than everyone above: t1..t9 at 1..9 s, t10 and t11 TIED at 10 s (both tenth),
    // t12 at 11 s (twelfth: nothing), tb banned at 0.5 s (no one, and no place taken). t1 also has a slower score.
    const label = (n: number) => 't' + n;
    await q(`INSERT INTO minesweeper_bans ("userId", "bannedBy") VALUES ('tb', 'admin')`);
    await score('tb', 'tb', 500, 20);
    await score('t1slow', 't1', 9_000, 21);
    for (let n = 1; n <= 12; n++)
      await score('t' + n, label(n), Math.min(n, 10) * 1000 + (n === 12 ? 1000 : 0), 22 + n);
    const topgun = async () =>
      (
        await q(
          `SELECT "userId", "scoreId", "earnedAt" FROM minesweeper_achievements WHERE achievement = 'topgun' AND "userId" LIKE 't%' ORDER BY "userId"`
        )
      ).rows;
    expect(await topgun()).toEqual([]);

    await q(migration('221_minesweeper_super8_topgun_catchup.sql'));
    await q(migration('231_minesweeper_flags_placed.sql'));
    const rows = await topgun();
    expect(rows.map((r) => r.userId).sort()).toEqual(
      ['t1', 't10', 't11', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'].sort()
    );
    // Credited to the player's OWN best score, dated by it.
    const t1 = rows.find((r) => r.userId === 't1');
    expect(t1.scoreId).toBe(scoreIds.get('t1'));
    expect(t1.earnedAt.toISOString()).toBe(at(23).toISOString());
    // The older players are pushed out of the top ten by these eleven: nothing is taken from them.
    // A second run changes nothing (the primary key).
    await q(migration('221_minesweeper_super8_topgun_catchup.sql'));
    await q(migration('231_minesweeper_flags_placed.sql'));
    expect(await topgun()).toHaveLength(11);

    // Silent: nothing is announced, and the next win of t1 announces no "Top Gun" again.
    const next = await score('t1next', 't1', 800, 40);
    expect(ids(await achievements.judgeNewWin('t1', next.scoreId))).not.toContain('topgun');
    // Removing the best score revokes the catch-up row as it revokes a live one.
    await service.removeScore(scoreIds.get('t2')!, 'admin');
    takeLogged('warn', /^minesweeper score removed id=[0-9a-f-]{36} user=t2 /);
    takeEvery('warn', /^minesweeper achievement revoked user=t2 /);
    expect(await held('t2')).not.toContain('topgun');
  });
});
