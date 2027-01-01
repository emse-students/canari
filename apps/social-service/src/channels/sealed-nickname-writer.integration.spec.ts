/**
 * THE SEALED NICKNAME WRITER AGAINST A REAL POSTGRESQL (sealed-names, nicknames N2; migration 266).
 *
 * What a mock cannot see: the ONE conditional upsert (counter bounds, a pending row replaced, the
 * unique index behind `ON CONFLICT`), the confirm's transaction and its re-checks (the grant, the
 * clear revision under `FOR SHARE`), the cascade with the member row, the erasure's anonymisation and
 * the sweep's database-clock window.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Everything happens in a
 * throwaway schema created BEFORE the DataSource initializes, dropped at the end.
 */
import * as crypto from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ERASURE_ROW_STATEMENTS } from '../internal/account-erasure';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { Channel } from './entities/channel.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { SealedNicknameRecord } from './entities/sealed-nickname-record.entity';
import { Workspace } from './entities/workspace.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import {
  SEALED_NICKNAME_MAX_COUNTER_STEP,
  SealedNicknameWriterService,
} from './sealed-nickname-writer.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = readFileSync(
  join(__dirname, '..', 'migrations', '266_sealed_nickname_records.sql'),
  'utf8'
);

/** The refusal of a call: its status and typed code, or 200. */
async function outcome(call: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await call;
    return { status: 200 };
  } catch (e) {
    if (e instanceof HttpException) {
      return { status: e.getStatus(), code: (e.getResponse() as { code?: string }).code };
    }
    throw e;
  }
}

/** Consumes the writer's own `[NICKNAME-STATE]` refusal lines (each refusal is the behaviour under test). */
const warned = (count: number) => takeLogged('warn', /^\[NICKNAME-STATE\] .*$/, count);

maybe('the sealed nickname writer against PostgreSQL', () => {
  const schema = `seal_n_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let writer: SealedNicknameWriterService;
  const publish = jest.fn().mockResolvedValue(true);
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  const WS = '00000000-0000-4000-8000-0000000002a1';
  const MOD_ROLE = '00000000-0000-4000-8000-0000000002b1';
  let modMember: string;
  let targetMember: string;
  let otherMember: string;

  const b64 = (n: number, fill = 7) => Buffer.alloc(n, fill).toString('base64');
  const body = (memberId: string, over: Record<string, unknown> = {}) => ({
    memberId,
    counter: 1,
    sessionId: `s-${crypto.randomUUID().slice(0, 8)}`,
    basedOnPlainRev: 0,
    isReset: false,
    nonce: b64(12),
    ciphertext: b64(40),
    signature: b64(64),
    ...over,
  });
  const rows = (where = 'TRUE') =>
    q(
      `SELECT "memberId", counter::int AS counter, "sessionId", status, "minterUserId", "isReset"
         FROM sealed_nickname_records WHERE ${where} ORDER BY status, counter`
    );
  const write = async (user: string, memberId: string, over: Record<string, unknown> = {}) => {
    const b = body(memberId, over);
    await writer.put(WS, user, b);
    return writer.confirm(WS, user, { memberId, sessionId: b.sessionId });
  };

  beforeAll(async () => {
    for (const level of ['log', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Workspace,
        Channel,
        ChannelRole,
        ChannelMember,
        ChannelMessage,
        WorkspaceInvite,
        SealedNicknameRecord,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema, max: 8 },
    });
    await ds.initialize();
    await ds.synchronize();
    // Production adds the table by migration; on top of the synchronized one it must be idempotent.
    await q(migration);
    await q(migration);
    await q(`CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255))`);
    await q(
      `CREATE TABLE user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false)`
    );
    writer = new SealedNicknameWriterService(ds.getRepository(SealedNicknameRecord), {
      publishChannelEvent: publish,
    } as never);

    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', 'w', 'owner')`,
      [WS]
    );
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions)
       VALUES ($1, $2, 'Moderateur', 10, 'channel.moderate')`,
      [MOD_ROLE, WS]
    );
    const members = ds.getRepository(ChannelMember);
    const mk = async (userId: string, roleIds: string[] = []) =>
      (await members.save(members.create({ workspaceId: WS, userId, roleIds }))).id;
    modMember = await mk('moderator', [MOD_ROLE]);
    targetMember = await mk('target');
    otherMember = await mk('other');
    process.env.SEALED_NICKNAME_WRITER_ENABLED = 'true';
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    delete process.env.SEALED_NICKNAME_WRITER_ENABLED;
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('a moderator writes a record: pending first, current once confirmed, served to a member', async () => {
    publish.mockClear();
    const b = body(targetMember);
    await writer.put(WS, 'moderator', b);
    expect(await rows()).toMatchObject([
      { status: 'pending', counter: 1, minterUserId: 'moderator' },
    ]);
    expect((await writer.list(WS, 'other')).records).toEqual([]);
    // A pending PUT announces nothing: only the confirm does.
    expect(publish).not.toHaveBeenCalled();
    expect(
      await writer.confirm(WS, 'moderator', { memberId: targetMember, sessionId: b.sessionId })
    ).toMatchObject({
      status: 'current',
      counter: 1,
    });
    const served = await writer.list(WS, 'other');
    expect(served.writerEnabled).toBe(true);
    expect(served.records).toMatchObject([{ memberId: targetMember, counter: 1, isReset: false }]);
    // The confirm announced the record, ids only (a pending PUT announces nothing).
    // MUTATION: dropping the announce in `confirm` fails this.
    expect(publish).toHaveBeenCalledWith(
      'workspace.state.written',
      { workspaceId: WS, kind: 'nickname', memberId: targetMember },
      expect.arrayContaining(['moderator', 'other'])
    );
  });

  it('a targeted list serves only the named member, and refuses a malformed member id', async () => {
    // A member of its own, so no earlier or later test's counters are touched (the database is shared
    // by the file's tests); the target already holds a current record from the first test.
    const members = ds.getRepository(ChannelMember);
    const fresh = (await members.save(members.create({ workspaceId: WS, userId: 'fresh' }))).id;
    try {
      await write('moderator', fresh);
      expect((await writer.list(WS, 'other')).records.length).toBeGreaterThanOrEqual(2);
      // MUTATION: ignoring the member filter serves every row.
      const one = await writer.list(WS, 'other', fresh);
      expect(one.records.map((r) => r.memberId)).toEqual([fresh]);
      await expect(writer.list(WS, 'other', 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
      warned(1); // the refusal's own warn line
    } finally {
      await members.delete({ id: fresh });
    }
  });

  it('keeps one current row per member, replacing it on a higher counter', async () => {
    await write('moderator', targetMember, { counter: 2 });
    expect(await rows(`"memberId" = '${targetMember}'`)).toMatchObject([
      { status: 'current', counter: 2 },
    ]);
  });

  it('refuses a counter at or below the current, and one past the step, typed', async () => {
    expect(await outcome(writer.put(WS, 'moderator', body(targetMember, { counter: 2 })))).toEqual({
      status: 409,
      code: 'sealed_nickname_counter_stale',
    });
    expect(
      await outcome(
        writer.put(
          WS,
          'moderator',
          body(targetMember, { counter: 2 + SEALED_NICKNAME_MAX_COUNTER_STEP + 1 })
        )
      )
    ).toEqual({ status: 409, code: 'sealed_nickname_counter_jump' });
    warned(2);
  });

  it('a member may only clear their own, decided on the CLEAR isReset column', async () => {
    // MUTATION: deciding on anything but the column would let a sealed set through as a reset.
    expect(await outcome(writer.put(WS, 'target', body(targetMember, { counter: 3 })))).toEqual({
      status: 403,
      code: 'NICKNAME_REQUIRES_MODERATION',
    });
    expect(await outcome(writer.put(WS, 'target', body(otherMember, { isReset: true })))).toEqual({
      status: 403,
      code: 'NICKNAME_REQUIRES_MODERATION',
    });
    warned(2);
    await write('target', targetMember, { counter: 3, isReset: true });
    expect((await writer.list(WS, 'other')).records).toMatchObject([
      { memberId: targetMember, counter: 3, isReset: true },
    ]);
  });

  it('refuses a non-member, a target of another community, a mute and a block', async () => {
    expect(
      await outcome(writer.put(WS, 'outsider', body(targetMember, { counter: 9 })))
    ).toMatchObject({ status: 403 });
    expect(
      await outcome(writer.put(WS, 'moderator', body(crypto.randomUUID(), { counter: 9 })))
    ).toEqual({ status: 404, code: 'NICKNAME_TARGET_NOT_MEMBER' });
    await q(`INSERT INTO user_moderation ("userId", "isMuted") VALUES ('moderator', true)`);
    try {
      expect(await outcome(writer.put(WS, 'moderator', body(otherMember)))).toEqual({
        status: 403,
        code: 'NICKNAME_ACTOR_MUTED',
      });
    } finally {
      await q(`DELETE FROM user_moderation WHERE "userId" = 'moderator'`);
    }
    await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('other', 'moderator')`);
    try {
      expect(await outcome(writer.put(WS, 'moderator', body(otherMember)))).toEqual({
        status: 403,
        code: 'USER_BLOCKED',
      });
    } finally {
      await q(`DELETE FROM user_blocks`);
    }
    warned(4);
  });

  it('refuses a confirm whose session is not the caller own pending record', async () => {
    const b = body(otherMember);
    await writer.put(WS, 'moderator', b);
    expect(
      await outcome(writer.confirm(WS, 'moderator', { memberId: otherMember, sessionId: 'nope' }))
    ).toMatchObject({ status: 409, code: 'sealed_nickname_not_pending' });
    warned(1);
  });

  it('refuses a confirm once the clear revision passed the record (plain_moved), and keeps it pending', async () => {
    // MUTATION: dropping the revision comparison would promote a record sealed against an older nickname.
    const b = body(otherMember, { basedOnPlainRev: 0 });
    await writer.put(WS, 'moderator', b);
    await q(`UPDATE channel_members SET "nicknameRev" = 1 WHERE id = $1`, [otherMember]);
    expect(
      await outcome(
        writer.confirm(WS, 'moderator', { memberId: otherMember, sessionId: b.sessionId })
      )
    ).toEqual({ status: 409, code: 'sealed_nickname_plain_moved' });
    expect(await rows(`"memberId" = '${otherMember}'`)).toMatchObject([{ status: 'pending' }]);
    warned(1);
    // Sealed against the revision the write produced, it confirms.
    const ok = body(otherMember, { basedOnPlainRev: 1 });
    await writer.put(WS, 'moderator', ok);
    expect(
      (await writer.confirm(WS, 'moderator', { memberId: otherMember, sessionId: ok.sessionId }))
        .status
    ).toBe('current');
  });

  it('refuses a record sealed against a revision the row has not reached, at the PUT and the confirm', async () => {
    // MUTATION: dropping either check stores or promotes a record a later clear would move up to.
    const ahead = body(otherMember, { counter: 2, basedOnPlainRev: 2 });
    expect(await outcome(writer.put(WS, 'moderator', ahead))).toEqual({
      status: 409,
      code: 'sealed_nickname_plain_moved',
    });
    warned(1);
    const ok = body(otherMember, { counter: 2, basedOnPlainRev: 1 });
    await writer.put(WS, 'moderator', ok);
    await q(`UPDATE sealed_nickname_records SET "basedOnPlainRev" = 2 WHERE "sessionId" = $1`, [
      ok.sessionId,
    ]);
    expect(
      await outcome(
        writer.confirm(WS, 'moderator', { memberId: otherMember, sessionId: ok.sessionId })
      )
    ).toEqual({ status: 409, code: 'sealed_nickname_plain_moved' });
    warned(1);
  });

  it('re-checks the grant at the confirm', async () => {
    const b = body(otherMember, { counter: 2, basedOnPlainRev: 1 });
    await writer.put(WS, 'moderator', b);
    await q(`UPDATE channel_members SET "roleIds" = '' WHERE id = $1`, [modMember]);
    try {
      expect(
        await outcome(
          writer.confirm(WS, 'moderator', { memberId: otherMember, sessionId: b.sessionId })
        )
      ).toEqual({ status: 403, code: 'NICKNAME_REQUIRES_MODERATION' });
    } finally {
      await q(`UPDATE channel_members SET "roleIds" = $2 WHERE id = $1`, [modMember, MOD_ROLE]);
    }
    warned(1);
  });

  it('removes the record with the member row (cascade)', async () => {
    await q(`DELETE FROM channel_members WHERE id = $1`, [otherMember]);
    expect(await rows(`"memberId" = '${otherMember}'`)).toEqual([]);
  });

  it('the erasure statement anonymises the minter and keeps the record', async () => {
    const stmt = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'sealed_nickname_minters');
    expect(stmt).toBeDefined();
    // The record of `targetMember` was minted by `target` (a reset of their own nickname).
    await q(stmt!.sql, ['target', 'erased-account']);
    expect(await rows(`"memberId" = '${targetMember}'`)).toMatchObject([
      { status: 'current', minterUserId: 'erased-account' },
    ]);
  });

  it('sweeps a pending row past its window and never a current one', async () => {
    const stale = body(targetMember, { counter: 50 });
    await writer.put(WS, 'moderator', stale);
    await q(`UPDATE sealed_nickname_records SET "updatedAt" = now() - interval '8 days'`);
    const before = (await rows(`status = 'current'`)).length;
    await writer.sweepOnce();
    expect(await rows(`status = 'pending'`)).toEqual([]);
    expect((await rows(`status = 'current'`)).length).toBe(before);
  });
});
