/**
 * A PLAYER'S MINESWEEPER PROFILE against a REAL PostgreSQL (owner, 2026-12-17; docs/wiki/decisions/2026-12-17/
 * minesweeper-player-profile.md): migration 231, the totals aggregate `/* player:totals *\/`, the drain of old wins'
 * replays `/* player:drain *\/` (a global scheduler tick under one advisory lock), and what the SAME player's profile says to the player and to somebody else.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`. Locally, against any throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- minesweeper.player.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CHALLENGE, createBoard, revealCell } from './engine/game';
import { honestWin } from './honest-play.it-fixture';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { MinesweeperPlayerService } from './minesweeper.player.service';
import { MinesweeperService } from './minesweeper.service';
import { packMoves } from './movePacking';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

const SEED = '8601e326fcef5ef936a1c69d6ab6ac41';
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 10, 0, 0));

maybe('minesweeper player profile against PostgreSQL', () => {
  const schema = `ms_player_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: MinesweeperService;
  let player: MinesweeperPlayerService;
  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);

  /** A log that wins SEED and puts `flags` flags on mines (set, lifted, set: 2 put, 3 acted on) when asked. */
  function knownLog(withFlags: boolean) {
    const honest = honestWin(SEED, 2, [9, 16]);
    if (!withFlags) return honest;
    const board = createBoard(CHALLENGE, SEED, 2);
    revealCell(board, 9, 16);
    const i = board.cells.findIndex((c) => c.mine && c.state === 'hidden');
    const [x, y] = [i % board.width, Math.floor(i / board.width)];
    return [
      honest[0],
      { type: 'flag' as const, x, y, t: 1 },
      { type: 'flag' as const, x, y, t: 2 },
      { type: 'flag' as const, x, y, t: 3 },
      ...honest.slice(1),
    ];
  }

  /**
   * One verified win of `userId`: its challenge (the real 18x32 board, 150 mines), its score and, unless `replay`
   * is false, the packed log. `facts` are the nullable columns a submit writes (omitted: an OLD row, all NULL).
   */
  async function win(
    userId: string,
    durationMs: number,
    step: number,
    opts: { replay?: boolean; flags?: boolean; facts?: boolean } = {}
  ) {
    const challenge = await q(
      `INSERT INTO minesweeper_challenges ("userId", seed, width, height, "mineCount", "generatorVersion", "startedAt", "expiresAt", status, "playedAt")
       VALUES ($1, $2, $3, $4, $5, 2, now(), now(), 'submitted', now()) RETURNING id`,
      [userId, SEED, CHALLENGE.width, CHALLENGE.height, CHALLENGE.mineCount]
    );
    const log = knownLog(opts.flags ?? false);
    const row = await q(
      `INSERT INTO minesweeper_scores ("challengeId", "userId", "durationMs", "moveCount", "verifiedAt",
         "guessCount", "flagActions", "flagsPlaced", "bbbv")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        challenge.rows[0].id,
        userId,
        durationMs,
        log.length,
        day(step),
        opts.facts ? 0 : null,
        opts.facts ? (opts.flags ? 3 : 0) : null,
        opts.facts ? (opts.flags ? 2 : 0) : null,
        // A submit writes the 3BV with the other facts (migration 254): an OLD row has none, and is what the drain fills.
        opts.facts ? 120 : null,
      ]
    );
    if (opts.replay !== false) {
      await q(`INSERT INTO minesweeper_replays ("scoreId", "packedMoves") VALUES ($1, $2)`, [
        row.rows[0].id,
        packMoves(log),
      ]);
    }
    return row.rows[0].id as string;
  }

  /** A ranked game the player started and never won: a defeat, which only they may be told of. */
  async function loss(userId: string) {
    await q(
      `INSERT INTO minesweeper_challenges ("userId", seed, width, height, "mineCount", "generatorVersion", "startedAt", "expiresAt", status, "playedAt")
       VALUES ($1, 'lost', 18, 32, 150, 2, now() - interval '3 hours', now(), 'played', now() - interval '3 hours')`,
      [userId]
    );
  }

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
    for (const [id, promo] of [
      ['ann', 2026],
      ['bob', 2026],
      ['cat', 2027],
      ['dan', 2026],
    ] as const)
      await q(`INSERT INTO users (id, "displayName", promo) VALUES ($1, $2, $3)`, [id, id, promo]);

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
    const achievements = new MinesweeperAchievementsService(
      ds.getRepository(MinesweeperAchievement)
    );
    service = new MinesweeperService(
      ds.getRepository(MinesweeperChallenge),
      ds.getRepository(MinesweeperScore),
      ds.getRepository(MinesweeperBan),
      ds.getRepository(MinesweeperReplay),
      achievements
    );
    player = new MinesweeperPlayerService(
      ds.getRepository(MinesweeperScore),
      service,
      achievements
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await q(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('migration 231 adds the one nullable column and a second run changes nothing', async () => {
    await q(migration('231_minesweeper_flags_placed.sql'));
    const cols = await q(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'minesweeper_scores' AND column_name = 'flagsPlaced'`
    );
    expect(cols.rows).toEqual([{ is_nullable: 'YES' }]);
  });

  it('totals the wins: board sizes from every win, replay facts only over the wins whose replay was read, and how many', async () => {
    // Two wins written by a submit (facts known) and two OLD rows (every fact NULL): one with its replay, one without.
    await win('ann', 400_000, 1, { facts: true });
    await win('ann', 300_000, 2, { facts: true, flags: true });
    const old = await win('ann', 500_000, 3);
    await win('ann', 600_000, 4, { replay: false });
    await loss('ann');
    await loss('ann');

    await q(`INSERT INTO users (id, "displayName", promo) VALUES ('eve', 'eve', 2026)`);
    const before = await player.profile('ann', 'eve');
    if (!before.visible) throw new Error('profile hidden');
    // The win with no replay can never be counted: 3 countable wins, 2 counted; mines / cells / time over ALL four
    // (they need no replay); the boards are 18 x 32 with 150 mines.
    expect(before.totals).toMatchObject({
      wins: 3,
      countedWins: 2,
      minesFound: 4 * 150,
      cellsCleared: 4 * (18 * 32 - 150),
      playTimeMs: 1_800_000,
      flagsPlaced: 2,
      guessesSurvived: 0,
      winsWithoutFlag: 1,
    });
    expect(before.totals.fastestPace).toBeGreaterThan(0);

    // A profile read starts nothing (the scheduler's tick does); the tick reads the one old win that HAS a replay.
    const drained = await player.drainBatch(50);
    expect(drained).toEqual({ filled: 1, unreadable: 0 });
    // The player's last pending win was read: the tick brought their achievements to the current state by itself.
    const held = await q(`SELECT achievement FROM minesweeper_achievements WHERE "userId" = 'ann'`);
    expect(held.rows.map((r) => r.achievement)).toContain('first_step');
    const row = await q(
      `SELECT "flagsPlaced", "guessCount", "flagActions", "hasEight" FROM minesweeper_scores WHERE id = $1`,
      [old]
    );
    expect(row.rows[0]).toMatchObject({ flagsPlaced: 0, guessCount: 0, flagActions: 0 });
    expect(row.rows[0].hasEight).not.toBeNull();

    const after = await player.profile('ann', 'eve');
    if (!after.visible) throw new Error('profile hidden');
    expect(after.totals).toMatchObject({ wins: 3, countedWins: 3, winsWithoutFlag: 2 });
    // A second tick finds nothing more to read (the row with no replay is not selectable at all).
    expect(await player.drainBatch(50)).toEqual({ filled: 0, unreadable: 0 });
  });

  it('a stored fact is kept by the drain: the facts a submit wrote are not overwritten', async () => {
    const id = await win('bob', 350_000, 5, { flags: true });
    await q(`UPDATE minesweeper_scores SET "guessCount" = 7 WHERE id = $1`, [id]);
    await player.drainBatch(50);
    const row = await q(
      `SELECT "guessCount", "flagsPlaced", "flagActions" FROM minesweeper_scores WHERE id = $1`,
      [id]
    );
    expect(row.rows[0]).toMatchObject({ guessCount: 7, flagsPlaced: 2, flagActions: 3 });
  });

  it('shows the player their defeats, and another member NONE of them', async () => {
    const own = await player.profile('ann', 'ann');
    expect(own).toMatchObject({ visible: true, self: true });
    if (!own.visible) throw new Error('hidden');
    // 2 ranked games lost on top of 4 won: 6 played, 2 lost.
    expect(own).toMatchObject({ won: 4, played: 6, lost: 2 });
    expect(Object.keys(own)).not.toContain('winRate');

    const other = await player.profile('ann', 'bob');
    expect(other).toMatchObject({ visible: true, self: false, won: 4 });
    const wire = JSON.stringify(other);
    for (const key of ['played', 'lost', 'winRate']) expect(Object.keys(other)).not.toContain(key);
    expect(wire).not.toMatch(/played|lost|winRate/i);
    // The play time of the other's answer is over WINS: the two lost games (3 h each) are not in it.
    if (!other.visible) throw new Error('hidden');
    expect(other.totals.playTimeMs).toBe(1_800_000);
  });

  it('hides a banned player from others and not from themselves; an unban restores them, nothing was deleted', async () => {
    await q(`INSERT INTO minesweeper_bans ("userId", "bannedBy") VALUES ('bob', 'admin')`);
    expect(await player.profile('bob', 'ann')).toEqual({ visible: false });
    expect(await player.profile('bob', 'bob')).toMatchObject({ visible: true, self: true });
    await q(`DELETE FROM minesweeper_bans WHERE "userId" = 'bob'`);
    expect(await player.profile('bob', 'ann')).toMatchObject({ visible: true, won: 1 });
  });

  it('a player with no win is visible to themselves only, and answers like a banned one to others', async () => {
    expect(await player.profile('cat', 'ann')).toEqual({ visible: false });
    expect(await player.profile('cat', 'cat')).toMatchObject({
      visible: true,
      self: true,
      won: 0,
      bestMs: null,
      totals: { wins: 0, minesFound: 0, fastestPace: null },
    });
  });

  it('a removed score leaves every figure at once, the record included', async () => {
    const id = await win('dan', 200_000, 6, { facts: true });
    await win('dan', 250_000, 7, { facts: true });
    const first = await player.profile('dan', 'ann');
    expect(first).toMatchObject({ won: 2, bestMs: 200_000 });
    await service.removeScore(id, 'admin');
    takeLogged('warn', /^minesweeper score removed id=[0-9a-f-]{36} user=dan /);
    const after = await player.profile('dan', 'ann');
    expect(after).toMatchObject({ won: 1, bestMs: 250_000 });
    if (!after.visible) throw new Error('hidden');
    expect(after.totals).toMatchObject({ wins: 1, minesFound: 150 });
  });

  it('a win whose replay no longer plays is reported ONCE, marked, and never tried again', async () => {
    const bad = await win('bob', 380_000, 8);
    await q(`UPDATE minesweeper_replays SET "packedMoves" = $2 WHERE "scoreId" = $1`, [
      bad,
      packMoves([{ type: 'reveal', x: 0, y: 0, t: 0 }]),
    ]);
    expect(await player.drainBatch(50)).toMatchObject({ unreadable: 1 });
    takeLogged(
      'error',
      /^minesweeper facts unreadable score=[0-9a-f-]{36} user=bob: .*; marked, not retried$/
    );
    const mark = await q(
      `SELECT "factsUnreadable", "flagsPlaced" FROM minesweeper_scores WHERE id = $1`,
      [bad]
    );
    expect(mark.rows[0]).toEqual({ factsUnreadable: true, flagsPlaced: null });
    // The terminal mark: the next tick selects nothing and logs nothing (the guard fails a stray error line).
    expect(await player.drainBatch(50)).toEqual({ filled: 0, unreadable: 0 });
    // And the profile no longer says "over N of M" for it: it is not countable.
    const read = await player.profile('bob', 'bob');
    if (!read.visible) throw new Error('profile hidden');
    expect(read.totals.countedWins).toBe(read.totals.wins);
  });

  it('a store that fails is isolated to its row: marked once, the rest of the batch goes on, never retried', async () => {
    const poisoned = await win('dan', 111_111, 10);
    const fine = await win('dan', 222_222, 11);
    await q(`CREATE FUNCTION ms_refuse_store() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused store'; END $$`);
    await q(`CREATE TRIGGER ms_refuse BEFORE UPDATE ON minesweeper_scores
      FOR EACH ROW WHEN (NEW."flagsPlaced" IS NOT NULL AND NEW."durationMs" = 111111) EXECUTE FUNCTION ms_refuse_store()`);
    try {
      expect(await player.drainBatch(50)).toMatchObject({ unreadable: 1 });
      takeLogged(
        'error',
        /^minesweeper facts unreadable score=[0-9a-f-]{36} user=dan: facts could not be stored: .*; marked, not retried$/
      );
      const rows = await q(
        `SELECT id, "flagsPlaced", "factsUnreadable" FROM minesweeper_scores WHERE id = ANY($1)`,
        [[poisoned, fine]]
      );
      const by = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
      expect(by[poisoned]).toMatchObject({ flagsPlaced: null, factsUnreadable: true });
      expect(by[fine].flagsPlaced).not.toBeNull();
      // Persistent, yet terminal: the next tick selects nothing and logs nothing.
      expect(await player.drainBatch(50)).toEqual({ filled: 0, unreadable: 0 });
    } finally {
      await q('DROP TRIGGER ms_refuse ON minesweeper_scores');
      await q('DROP FUNCTION ms_refuse_store()');
    }
  });

  it('two replicas never replay the same rows: a tick that does not get the global lock does nothing', async () => {
    const id = await win('dan', 360_000, 9);
    await q('BEGIN');
    await q(`SELECT pg_advisory_xact_lock(hashtext('minesweeper-facts-drain'))`);
    try {
      expect(await player.drainBatch(50)).toEqual({ filled: 0, unreadable: 0 });
    } finally {
      await q('ROLLBACK');
    }
    const row = await q(`SELECT "flagsPlaced" FROM minesweeper_scores WHERE id = $1`, [id]);
    expect(row.rows[0].flagsPlaced).toBeNull();
    expect(await player.drainBatch(50)).toMatchObject({ filled: 1 });
  });
});
