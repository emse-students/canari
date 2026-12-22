/// <reference types="jest" />

/**
 * THE PREVIOUS REFRESH TOKEN IS ANSWERED UNTIL THE CURRENT ONE IS PROVEN RECEIVED - against a real
 * PostgreSQL, through a real TypeORM DataSource (docs/wiki/sessions.md, "The previous token is answered
 * until the current one is proven received"). Migration 038 applied over the table an older release
 * built and replayed; the rotation clearing the receipt in the SAME statement that changes `tokenId`;
 * the receipt write conditional on the token it names, so a receipt and a rotation racing on one row
 * can never mark the token the rotation just issued - none of which the in-memory spec can vouch for.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like `session-push-end.integration.spec.ts`: skipped without it, and
 * run by the `boot-nest-apps` job in `ci.yml` against the database the boot just used. Its tables live
 * in a throwaway schema.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/auth_db bun run test -- refresh-receipt.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthSession } from './entities/auth-session.entity';
import { DeviceRevokedSession } from './entities/device-revoked-session.entity';
import { AuthSessionsService, MIN_ROTATION_INTERVAL_SECONDS } from './auth-sessions.service';
import { SessionPushEndService } from './session-push-end.service';
import { applyMigrationsShaping } from '../testing/migrations.it-fixture';

jest.mock('axios');

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '038_auth_session_token_received.sql'),
  'utf8'
);
/** The backfill: a rotation older than the old 60 s clock keeps today's verdict across the deploy. */
const BACKFILL = readFileSync(
  join(__dirname, '..', 'migrations', '039_auth_session_token_received_backfill.sql'),
  'utf8'
);

maybe('refresh rotation and its proof of receipt against PostgreSQL', () => {
  const schema = `refresh_receipt_it_${Date.now()}`;
  let ds: DataSource;
  let sessions: AuthSessionsService;

  beforeAll(async () => {
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [AuthSession, DeviceRevokedSession],
      synchronize: true,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    // The column is the MIGRATION's, not `synchronize`'s: dropped, then 038 and 039 applied over a
    // table with live rows - each TWICE, as the deploy ledger replays a file whose successor failed.
    // Four pre-deploy rows: rotated a day ago, rotated 10 s ago, never rotated, and one naming a
    // previous token with no `rotatedAt` - which the 60 s clock never answered.
    await ds.query(`ALTER TABLE auth_sessions DROP COLUMN "tokenReceivedAt"`);
    await ds.query(
      `INSERT INTO auth_sessions (id, "userId", "tokenId", "previousTokenId", "rotatedAt", "expiresAt") VALUES
       (gen_random_uuid(), 'pre-deploy-old', gen_random_uuid(), gen_random_uuid(), now() - interval '1 day', now() + interval '1 day'),
       (gen_random_uuid(), 'pre-deploy-fresh', gen_random_uuid(), gen_random_uuid(), now() - interval '10 seconds', now() + interval '1 day'),
       (gen_random_uuid(), 'pre-deploy-unrotated', gen_random_uuid(), NULL, NULL, now() + interval '1 day'),
       (gen_random_uuid(), 'pre-deploy-no-clock', gen_random_uuid(), gen_random_uuid(), NULL, now() + interval '1 day')`
    );
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
    await ds.query(BACKFILL);
    await ds.query(BACKFILL);
    // The outbox's table, from EVERY migration that shapes it (not a file named here).
    await applyMigrationsShaping(ds, 'session_push_endings', 2);
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    sessions = new AuthSessionsService(
      ds.getRepository(AuthSession),
      new SessionPushEndService(ds),
      ds.getRepository(DeviceRevokedSession)
    );
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
    jest.restoreAllMocks();
  }, 60_000);

  beforeEach(async () => {
    await ds.query(`DELETE FROM session_push_endings`);
    await ds.query(`DELETE FROM auth_sessions WHERE "userId" NOT LIKE 'pre-deploy-%'`);
  });

  /** Moves the last rotation past the minimum interval, with the app's clock (never the database's). */
  async function ageRotation(id: string): Promise<void> {
    const past = new Date(Date.now() - (MIN_ROTATION_INTERVAL_SECONDS + 1) * 1000);
    await ds.query(`UPDATE auth_sessions SET "rotatedAt" = $2 WHERE id = $1`, [id, past]);
  }

  async function row(id: string): Promise<AuthSession | null> {
    return ds.getRepository(AuthSession).findOne({ where: { id } });
  }

  it('adds the column as nullable, and backfills only a rotation older than the old 60 s clock', async () => {
    const [col] = await ds.query(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'auth_sessions' AND column_name = 'tokenReceivedAt'`,
      [schema]
    );
    expect(col).toEqual({
      is_nullable: 'YES',
      column_default: null,
      data_type: 'timestamp with time zone',
    });
    const rows: Array<{ userId: string; received: boolean }> = await ds.query(
      `SELECT "userId", "tokenReceivedAt" IS NOT NULL AS received FROM auth_sessions
       WHERE "userId" LIKE 'pre-deploy-%' ORDER BY "userId"`
    );
    // A day-old rotation keeps today's verdict (its previous token is a replay); a 10 s old one is
    // answered until the receipt, as the clock would have; an unrotated row has no previous token; a
    // previous token with no `rotatedAt` was never answered by the clock, so it is marked received.
    expect(rows).toEqual([
      { userId: 'pre-deploy-fresh', received: false },
      { userId: 'pre-deploy-no-clock', received: true },
      { userId: 'pre-deploy-old', received: true },
      { userId: 'pre-deploy-unrotated', received: false },
    ]);
  });

  it('keeps a previous token with no rotatedAt a replay across the deploy, as the clock read it', async () => {
    const [pre] = await ds.query(
      `SELECT id, "previousTokenId" FROM auth_sessions WHERE "userId" = 'pre-deploy-no-clock'`
    );

    expect((await sessions.rotate(pre.id, pre.previousTokenId, 'receipt')).status).toBe('replayed');
    expect(await row(pre.id)).toBeNull();
  });

  // THE OLD RELEASE STILL SERVES between the migrations and `up -d`, and after a rollback: its rotation
  // changes `tokenId`, `previousTokenId` and `rotatedAt` and never touches `tokenReceivedAt`. The
  // receipt the backfill wrote is then OLDER than the rotation, and must not count for the new token.
  it('ignores a backfilled receipt once an older release has rotated the row without clearing it', async () => {
    const [pre] = await ds.query(
      `SELECT id, "tokenId" FROM auth_sessions WHERE "userId" = 'pre-deploy-old'`
    );
    const next = '7f000000-0000-4000-8000-000000000001';
    // The old release's rotation, as its UPDATE wrote it: the receipt column left as the backfill set
    // it, BEFORE the rotation. Both placed past the 60 s clock, so only the order of events decides.
    await ds.query(
      `UPDATE auth_sessions SET "previousTokenId" = "tokenId", "tokenId" = $2,
       "rotatedAt" = now() - interval '120 seconds', "tokenReceivedAt" = now() - interval '180 seconds'
       WHERE id = $1`,
      [pre.id, next]
    );
    expect((await row(pre.id))?.tokenReceivedAt).toBeInstanceOf(Date);

    // A client that lost that rotation's answer comes back with the token it sent: answered.
    const back = await sessions.rotate(pre.id, pre.tokenId, 'receipt');
    expect(back.status === 'reissued' && back.tokenId).toBe(next);

    // The new token's first use records a fresh receipt over the stale one; the previous is then a replay.
    await sessions.isLive(pre.id, 'pre-deploy-old', new Date(), next);
    expect((await sessions.rotate(pre.id, pre.tokenId, 'receipt')).status).toBe('replayed');
  });

  it('answers the previous token a day after the rotation while the current one was never used', async () => {
    const opened = await sessions.create('user-1');
    const lost = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (lost.status !== 'rotated') throw new Error('setup');
    await ds.query(
      `UPDATE auth_sessions SET "rotatedAt" = now() - interval '1 day' WHERE id = $1`,
      [opened.sessionId]
    );

    const back = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');

    expect(back.status === 'reissued' && back.tokenId).toBe(lost.tokenId);
    expect((await row(opened.sessionId))?.tokenId).toBe(lost.tokenId);
  });

  // THE ROLLOUT RACE on the real row: a tab on the bundle loaded before the deploy (no declaration)
  // presents the previous token after a new tab rotated and used its answer.
  it('answers an undeclared previous token inside 60 s despite a receipt, past it while unreceived, and reads it as a replay once received', async () => {
    const opened = await sessions.create('user-1');
    const fresh = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (fresh.status !== 'rotated') throw new Error('setup');
    await sessions.isLive(opened.sessionId, 'user-1', new Date(), fresh.tokenId);
    expect((await row(opened.sessionId))?.tokenReceivedAt).toBeInstanceOf(Date);

    const old = await sessions.rotate(opened.sessionId, opened.tokenId, 'clock');
    expect(old.status === 'reissued' && old.tokenId).toBe(fresh.tokenId);

    // Past the window with the current token never used: a lost answer, answered for an undeclared
    // client too since 2026-12-06 (one rule; the declaration is a label).
    await ds.query(
      `UPDATE auth_sessions SET "rotatedAt" = now() - interval '61 seconds', "tokenReceivedAt" = NULL WHERE id = $1`,
      [opened.sessionId]
    );
    const lost = await sessions.rotate(opened.sessionId, opened.tokenId, 'clock');
    expect(lost.status === 'reissued' && lost.tokenId).toBe(fresh.tokenId);

    // Past the window with the current token used: a second holder, a replay.
    await sessions.isLive(opened.sessionId, 'user-1', new Date(), fresh.tokenId);
    expect((await row(opened.sessionId))?.tokenReceivedAt).toBeInstanceOf(Date);
    expect((await sessions.rotate(opened.sessionId, opened.tokenId, 'clock')).status).toBe(
      'replayed'
    );
    expect(await row(opened.sessionId)).toBeNull();
  });

  // THE MIRROR: the undeclared old tab rotates and uses its answer; a declaring tab presents the same
  // previous token. Answered inside 60 s, as every release did; a replay after.
  it('answers a declared previous token inside 60 s after an undeclared rotation was used, and a replay after', async () => {
    const opened = await sessions.create('user-1');
    const byOld = await sessions.rotate(opened.sessionId, opened.tokenId, 'clock');
    if (byOld.status !== 'rotated') throw new Error('setup');
    await sessions.isLive(opened.sessionId, 'user-1', new Date(), byOld.tokenId);
    expect((await row(opened.sessionId))?.tokenReceivedAt).toBeInstanceOf(Date);

    const byNew = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    expect(byNew.status === 'reissued' && byNew.tokenId).toBe(byOld.tokenId);

    await ds.query(
      `UPDATE auth_sessions SET "rotatedAt" = now() - interval '61 seconds' WHERE id = $1`,
      [opened.sessionId]
    );
    expect((await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt')).status).toBe(
      'replayed'
    );
    expect(await row(opened.sessionId)).toBeNull();
  });

  it('records the receipt once, and reads the previous token as a replay from then on', async () => {
    const opened = await sessions.create('user-1');
    const first = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (first.status !== 'rotated') throw new Error('setup');

    expect(await sessions.isLive(opened.sessionId, 'user-1', new Date(), first.tokenId)).toBe(true);
    const recorded = (await row(opened.sessionId))?.tokenReceivedAt;
    expect(recorded).toBeInstanceOf(Date);
    await sessions.isLive(opened.sessionId, 'user-1', new Date(Date.now() + 5_000), first.tokenId);
    expect((await row(opened.sessionId))?.tokenReceivedAt?.getTime()).toBe(recorded?.getTime());

    // Inside 60 s the receipt rule still answers it (never shorter than the clock); past it, a replay.
    expect((await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt')).status).toBe(
      'reissued'
    );
    await ds.query(
      `UPDATE auth_sessions SET "rotatedAt" = now() - interval '61 seconds' WHERE id = $1`,
      [opened.sessionId]
    );
    expect((await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt')).status).toBe(
      'replayed'
    );
    expect(await row(opened.sessionId)).toBeNull();
  });

  // The SQL half of KILL-2: the unit fake cannot see the WHERE, so only a real database proves that a
  // current token presented inside the window matches no row to rotate.
  it('does not rotate on the current token inside the minimum interval, and leaves the row untouched', async () => {
    const opened = await sessions.create('user-1');
    const first = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (first.status !== 'rotated') throw new Error('setup');
    const before = await row(opened.sessionId);

    const again = await sessions.rotate(opened.sessionId, first.tokenId, 'receipt');

    expect(again.status).toBe('reissued');
    expect(again.status === 'reissued' && again.tokenId).toBe(first.tokenId);
    const after = await row(opened.sessionId);
    expect(after?.tokenId).toBe(first.tokenId);
    expect(after?.previousTokenId).toBe(before?.previousTokenId);
    expect(after?.rotatedAt?.getTime()).toBe(before?.rotatedAt?.getTime());
    expect(after?.expiresAt.getTime()).toBe(before?.expiresAt.getTime());
  });

  it('two concurrent refreshes of the current token inside the interval rotate nothing', async () => {
    const opened = await sessions.create('user-1');
    const first = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (first.status !== 'rotated') throw new Error('setup');

    const both = await Promise.all([
      sessions.rotate(opened.sessionId, first.tokenId, 'receipt'),
      sessions.rotate(opened.sessionId, first.tokenId, 'receipt'),
    ]);

    expect(both.map((r) => r.status)).toEqual(['reissued', 'reissued']);
    expect((await row(opened.sessionId))?.tokenId).toBe(first.tokenId);
  });

  it('clears the receipt in the rotating statement, and a receipt for the replaced token writes nothing', async () => {
    const opened = await sessions.create('user-1');
    const first = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
    if (first.status !== 'rotated') throw new Error('setup');
    await sessions.isLive(opened.sessionId, 'user-1', new Date(), first.tokenId);
    // Past the minimum interval, or the refresh would not rotate.
    await ageRotation(opened.sessionId);
    const second = await sessions.rotate(opened.sessionId, first.tokenId, 'receipt');
    if (second.status !== 'rotated') throw new Error('setup');

    expect((await row(opened.sessionId))?.tokenReceivedAt).toBeNull();
    // A request still carrying the access token minted beside the replaced token.
    await sessions.isLive(opened.sessionId, 'user-1', new Date(), first.tokenId);
    expect((await row(opened.sessionId))?.tokenReceivedAt).toBeNull();
  });

  // A receipt and a rotation of one row, concurrently, many times: whatever order the database picks,
  // a recorded receipt only ever names the token that was current when it was written - never the
  // one the racing rotation issued, which nobody has received yet.
  it('never marks the token a racing rotation just issued as received', async () => {
    for (let i = 0; i < 25; i++) {
      const opened = await sessions.create(`racer-${i}`);
      const first = await sessions.rotate(opened.sessionId, opened.tokenId, 'receipt');
      if (first.status !== 'rotated') throw new Error('setup');

      await ageRotation(opened.sessionId);
      const [, second] = await Promise.all([
        sessions.isLive(opened.sessionId, `racer-${i}`, new Date(), first.tokenId),
        sessions.rotate(opened.sessionId, first.tokenId, 'receipt'),
      ]);
      if (second.status !== 'rotated') throw new Error('setup');

      const after = await row(opened.sessionId);
      expect(after?.tokenId).toBe(second.tokenId);
      expect(after?.tokenReceivedAt).toBeNull();
      // So the token the racing rotation replaced is still answered: nobody has used the new one.
      expect((await sessions.rotate(opened.sessionId, first.tokenId, 'receipt')).status).toBe(
        'reissued'
      );
    }
  });
});
