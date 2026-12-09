/**
 * MIGRATION 204 against a REAL PostgreSQL (owner, 2026-12-09): every stored move log is packed in SQL, and the
 * text it writes must be the one `packMoves` writes, byte for byte - the server unpacks stored logs with the
 * TypeScript codec, so a drift between the two encoders would corrupt every replay.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`; CI's `test-social-integration` sets it.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { packMoves, unpackMoves, type PackedMove } from './movePacking';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/** A log that exercises both flags, the cell bounds, a repeated time, a long gap and a time that goes back. */
function logs(): PackedMove[][] {
  let t = 0;
  const long: PackedMove[] = Array.from({ length: 700 }, (_, k) => ({
    type: k % 7 === 0 ? 'flag' : 'reveal',
    x: (k * 5) % 64,
    y: (k * 13) % 64,
    t: (t += (k * 977) % 4100),
  }));
  return [
    [{ type: 'reveal', x: 16, y: 30, t: 0 }],
    [
      { type: 'reveal', x: 0, y: 63, t: 0 },
      { type: 'flag', x: 63, y: 0, t: 0 },
      { type: 'reveal', x: 1, y: 1, t: 7_200_000 },
      { type: 'reveal', x: 2, y: 2, t: 100 },
    ],
    long,
  ];
}

maybe('migration 204 packs the stored move logs like the codec', () => {
  const schema = `ms_pk_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`SET search_path TO ${schema}, public`);
    await q(migration('018_minesweeper_leaderboard.sql'));
    await q(migration('175_minesweeper_replays.sql'));
  });

  afterAll(async () => {
    await q(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('writes the codec text for every log, keeps the jsonb, and is idempotent', async () => {
    const ids: string[] = [];
    for (const log of logs()) {
      const challenge = await q(
        `INSERT INTO minesweeper_challenges ("userId", seed, width, height, "mineCount", "startedAt", "expiresAt", status)
         VALUES ('u', 's', 18, 32, 150, now(), now(), 'submitted') RETURNING id`
      );
      const score = await q(
        `INSERT INTO minesweeper_scores ("challengeId", "userId", "durationMs", "moveCount", "verifiedAt")
         VALUES ($1, 'u', 1000, $2, now()) RETURNING id`,
        [challenge.rows[0].id, log.length]
      );
      await q(`INSERT INTO minesweeper_replays ("scoreId", moves) VALUES ($1, $2)`, [
        score.rows[0].id,
        JSON.stringify(log),
      ]);
      ids.push(score.rows[0].id as string);
    }
    await q(migration('204_minesweeper_replays_packed.sql'));
    await q(migration('204_minesweeper_replays_packed.sql'));
    const rows = await q(
      `SELECT "scoreId", moves, "packedMoves" FROM minesweeper_replays ORDER BY "createdAt", "scoreId"`
    );
    type Row = { scoreId: string; moves: PackedMove[]; packedMoves: string };
    const byId = new Map((rows.rows as Row[]).map((r) => [r.scoreId, r]));
    logs().forEach((log, i) => {
      const row = byId.get(ids[i]);
      expect(row?.packedMoves).toBe(packMoves(log));
      expect(unpackMoves(row?.packedMoves ?? '')).toEqual(log);
      expect(row?.moves).toEqual(log);
    });
  });
});
