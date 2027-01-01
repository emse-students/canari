/**
 * THE SEALED STATE WRITER AGAINST A REAL POSTGRESQL (sealed-names, slice E1b; migrations 220, 241, 242).
 *
 * What a mock cannot see: the ONE conditional upsert (counter bounds, a pending row replaced, the
 * partial unique indexes behind `ON CONFLICT`), two writers racing a first record, the confirm's
 * transaction and its re-checks, the sweep's database-clock windows, and the erasure's stamp.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Everything happens in a
 * throwaway schema created BEFORE the DataSource initializes, dropped at the end.
 */
import * as crypto from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ERASURE_ROW_STATEMENTS } from '../internal/account-erasure';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { Channel } from './entities/channel.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { SealedStateRecord } from './entities/sealed-state-record.entity';
import { Workspace } from './entities/workspace.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { ChannelService } from './channel.service';
import { deleteCommunitySealedStateRecords } from './sealed-state-deletion';
import {
  SEALED_STATE_MAX_COUNTER_STEP,
  SealedStateWriterService,
} from './sealed-state-writer.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (n: string) => readFileSync(join(__dirname, '..', 'migrations', n), 'utf8');

/** The refusal of a call: its status and typed code, or `ok`. */
async function outcome(
  call: Promise<unknown>
): Promise<{ status: number; code?: string; body?: any }> {
  try {
    await call;
    return { status: 200 };
  } catch (e) {
    if (e instanceof HttpException) {
      const body = e.getResponse() as { code?: string };
      return { status: e.getStatus(), code: body.code, body };
    }
    throw e;
  }
}

/** Asserts the writer's own `[STATE]` refusal lines (each refusal is the behaviour under test). */
const warned = (count: number | { min: number; max: number }) =>
  takeLogged('warn', /^\[STATE\] .*$/, count);

maybe('the sealed state writer against PostgreSQL', () => {
  const schema = `seal_w_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let writer: SealedStateWriterService;
  let channels: ChannelService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  const publish = jest.fn().mockResolvedValue(true);

  let ws: string;
  let publicSalon: string;
  let privateSalon: string;
  let otherWs: string;
  let otherSalon: string;
  let adminRole: string;
  let channelManagerRole: string;
  let plainRole: string;

  const b64 = (n: number, fill = 7) => Buffer.alloc(n, fill).toString('base64');
  const body = (over: Record<string, unknown> = {}) => ({
    kind: 'community' as const,
    counter: 1,
    sessionId: `s-${crypto.randomUUID().slice(0, 8)}`,
    basedOnPlainRev: 0,
    originHint: 'authored' as const,
    nonce: b64(12),
    ciphertext: b64(40),
    signature: b64(64),
    ...over,
  });
  const salonBody = (channelId: string, over: Record<string, unknown> = {}) =>
    body({ kind: 'salon', channelId, ...over });
  const rows = (where = 'TRUE') =>
    q(
      `SELECT kind, "channelId", counter::int AS counter, "sessionId", status, "minterUserId", "minterErasedAt"
         FROM sealed_state_records WHERE ${where} ORDER BY status, counter`
    );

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
        SealedStateRecord,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema, max: 8 },
    });
    await ds.initialize();
    await ds.synchronize();
    // Production adds the columns by migration; on top of the synchronized tables the migration
    // proves its idempotence where the columns already exist.
    await q(migration('241_sealed_state_revisions_and_erasure_stamp.sql'));
    await q(migration('241_sealed_state_revisions_and_erasure_stamp.sql'));
    // The status check that allows the `erased` tombstone: dropped and added again, so idempotent.
    await q(migration('242_sealed_state_erased_status.sql'));
    await q(migration('242_sealed_state_erased_status.sql'));
    writer = new SealedStateWriterService(ds.getRepository(SealedStateRecord), {
      publishChannelEvent: publish,
    } as never);
    // The real rename statement against the real tables; only the broadcast is a stub.
    channels = new ChannelService(
      ds.getRepository(Workspace),
      ds.getRepository(Channel),
      ds.getRepository(ChannelRole),
      ds.getRepository(ChannelMember),
      ds.getRepository(ChannelMessage),
      ds.getRepository(WorkspaceInvite),
      { publishChannelEvent: publish } as never
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    delete process.env.SEALED_STATE_WRITER_ENABLED;
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  beforeEach(async () => {
    process.env.SEALED_STATE_WRITER_ENABLED = 'true';
    publish.mockClear();
    await q(`DELETE FROM sealed_state_records`);
    await q(`DELETE FROM channel_members`);
    await q(`DELETE FROM channels`);
    await q(`DELETE FROM channel_roles`);
    await q(`DELETE FROM channel_workspaces`);
    ws = crypto.randomUUID();
    otherWs = crypto.randomUUID();
    publicSalon = crypto.randomUUID();
    privateSalon = crypto.randomUUID();
    otherSalon = crypto.randomUUID();
    adminRole = crypto.randomUUID();
    channelManagerRole = crypto.randomUUID();
    plainRole = crypto.randomUUID();
    for (const [id, slug] of [
      [ws, 'w1'],
      [otherWs, 'w2'],
    ]) {
      await q(
        `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', $2, 'adm')`,
        [id, slug]
      );
    }
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions) VALUES
         ($1, $4, 'Administrateur', 100, 'workspace.manage,channel.manage'),
         ($2, $4, 'Moderateur', 50, 'channel.manage'),
         ($3, $4, 'Membre', 10, '')`,
      [adminRole, channelManagerRole, plainRole, ws]
    );
    await q(
      `INSERT INTO channels (id, "workspaceId", name, "isPrivate", "allowedUsers", "sortOrder")
       VALUES ($1, $4, 'pub', false, '', 0), ($2, $4, 'priv', true, 'insider', 1), ($3, $5, 'x', false, '', 0)`,
      [publicSalon, privateSalon, otherSalon, ws, otherWs]
    );
    for (const [userId, roleId] of [
      ['adm', adminRole],
      ['chm', channelManagerRole],
      ['plain', plainRole],
      ['insider', plainRole],
    ]) {
      await q(
        `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds") VALUES ($1, $2, $3, $4)`,
        [crypto.randomUUID(), ws, userId, roleId]
      );
    }
  });

  it('is off by default: the PUT and the confirm answer 503 sealed_state_writer_off', async () => {
    delete process.env.SEALED_STATE_WRITER_ENABLED;
    expect(await outcome(writer.put(ws, 'adm', body()))).toMatchObject({
      status: 503,
      code: 'sealed_state_writer_off',
    });
    expect(
      await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's' }))
    ).toMatchObject({ status: 503, code: 'sealed_state_writer_off' });
    expect(await rows()).toHaveLength(0);
  });

  it('stores a record as pending, with the caller as minter, and serves nothing yet', async () => {
    const put = await writer.put(ws, ' ADM ', body({ counter: 1, sessionId: 'sA' }));
    expect(put).toMatchObject({
      kind: 'community',
      counter: 1,
      sessionId: 'sA',
      status: 'pending',
    });
    expect(await rows()).toEqual([
      expect.objectContaining({ status: 'pending', minterUserId: 'adm', counter: 1 }),
    ]);
  });

  describe('the permission, enforced at the PUT', () => {
    it('refuses a plain member for every kind, and a channel manager for the community and roles', async () => {
      // MUTATION: dropping the permission check lets the plain member write.
      for (const kind of ['community', 'roles'] as const) {
        expect(await outcome(writer.put(ws, 'plain', body({ kind })))).toMatchObject({
          status: 403,
        });
        expect(await outcome(writer.put(ws, 'chm', body({ kind })))).toMatchObject({ status: 403 });
      }
      expect(await outcome(writer.put(ws, 'plain', salonBody(publicSalon)))).toMatchObject({
        status: 403,
      });
      expect(await rows()).toHaveLength(0);
      warned(5);
    });

    it('lets a workspace manager write the community and roles, and a channel manager a public salon', async () => {
      expect(await outcome(writer.put(ws, 'adm', body({ kind: 'community' })))).toEqual({
        status: 200,
      });
      expect(await outcome(writer.put(ws, 'adm', body({ kind: 'roles' })))).toEqual({
        status: 200,
      });
      expect(await outcome(writer.put(ws, 'chm', salonBody(publicSalon)))).toEqual({ status: 200 });
    });

    it('lets a community administrator write a private salon they never joined, but not a channel manager who cannot see it', async () => {
      expect(await outcome(writer.put(ws, 'adm', salonBody(privateSalon)))).toEqual({
        status: 200,
      });
      // `chm` holds channel.manage but neither reads the private salon nor manages the community.
      expect(
        await outcome(writer.put(ws, 'chm', salonBody(privateSalon, { counter: 2 })))
      ).toMatchObject({
        status: 404,
      });
      warned(1);
    });

    it('refuses a salon of another community, a non-member and a malformed body', async () => {
      expect(await outcome(writer.put(ws, 'adm', salonBody(otherSalon)))).toMatchObject({
        status: 404,
      });
      expect(await outcome(writer.put(ws, 'stranger', body()))).toMatchObject({ status: 403 });
      for (const bad of [
        body({ kind: 'nope' }),
        body({ channelId: publicSalon }),
        body({ kind: 'salon' }),
        body({ counter: 0 }),
        body({ counter: 4294967296 }),
        body({ counter: 1.5 }),
        body({ nonce: b64(11) }),
        body({ signature: b64(63) }),
        body({ ciphertext: b64(4097) }),
        body({ ciphertext: '***' }),
        body({ sessionId: 'x'.repeat(65) }),
        body({ originHint: 'whatever' }),
        body({ basedOnPlainRev: -1 }),
      ]) {
        expect(await outcome(writer.put(ws, 'adm', bad as never))).toMatchObject({
          status: 400,
          code: 'sealed_state_bad_request',
        });
      }
      expect(await rows()).toHaveLength(0);
      warned(15);
    });
  });

  describe('the mirrored heal (sealed-names, the record of what already exists)', () => {
    const put = (over: Record<string, unknown>, who = 'adm') => writer.put(ws, who, body(over));
    const confirm = (sessionId: string, channelId?: string) =>
      writer.confirm(ws, 'adm', { kind: channelId ? 'salon' : 'community', channelId, sessionId });

    it('accepts a mirrored record on a scope with none, stores it labelled mirrored, serves it once confirmed', async () => {
      // MUTATION: the old 400 for a mirrored hint fails this first PUT.
      expect(await outcome(put({ originHint: 'mirrored', sessionId: 'm1' }))).toMatchObject({
        status: 200,
      });
      await confirm('m1');
      const stored = await q(
        `SELECT "originHint", status FROM sealed_state_records WHERE "sessionId" = 'm1'`
      );
      expect(stored).toEqual([{ originHint: 'mirrored', status: 'current' }]);
    });

    it('refuses a mirrored record over a CURRENT authored one, typed 409, and keeps the authored row', async () => {
      // MUTATION: dropping the NOT EXISTS clause of the insert lets the mirrored row in as pending.
      await put({ sessionId: 'a1' });
      await confirm('a1');
      const refused = await outcome(put({ counter: 2, originHint: 'mirrored', sessionId: 'm1' }));
      expect(refused).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
      expect(await rows()).toMatchObject([{ sessionId: 'a1', status: 'current' }]);
      warned(1);
    });

    it('refuses a mirrored record over a PENDING authored one', async () => {
      await put({ sessionId: 'a1' });
      const refused = await outcome(put({ originHint: 'mirrored', sessionId: 'm1' }));
      expect(refused).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
      expect(await rows()).toMatchObject([{ sessionId: 'a1', status: 'pending' }]);
      warned(1);
    });

    it('refuses it on a salon scope too, and leaves another salon alone', async () => {
      await writer.put(ws, 'adm', salonBody(publicSalon, { sessionId: 'a1' }));
      await confirm('a1', publicSalon);
      expect(
        await outcome(
          writer.put(
            ws,
            'adm',
            salonBody(publicSalon, { counter: 2, originHint: 'mirrored', sessionId: 'm1' })
          )
        )
      ).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
      expect(
        await outcome(
          writer.put(
            ws,
            'adm',
            salonBody(privateSalon, { originHint: 'mirrored', sessionId: 'm2' })
          )
        )
      ).toMatchObject({ status: 200 });
      warned(1);
    });

    it('lets an authored record replace a mirrored one (the heal never outranks a deliberate write)', async () => {
      await put({ originHint: 'mirrored', sessionId: 'm1' });
      await confirm('m1');
      await put({ counter: 2, sessionId: 'a1' });
      await confirm('a1');
      expect(await rows()).toMatchObject([{ sessionId: 'a1', status: 'current' }]);
    });

    it('a mirrored confirm finds an authored current row: refused, never promoted (defence in depth)', async () => {
      // The PUT guards leave no way to this state, so the row is planted as an unguarded path would.
      // MUTATION: removing the confirm check promotes the mirrored row over the authored one.
      await put({ sessionId: 'a1' });
      await confirm('a1');
      await q(
        `INSERT INTO sealed_state_records ("kind", "workspaceId", "counter", "sessionId", "minterUserId",
           "basedOnPlainRev", "originHint", "nonce", "ciphertext", "signature", "status", "updatedAt")
         VALUES ('community', $1, 5, 'm9', 'adm', 0, 'mirrored', $2, $3, $4, 'pending', now())`,
        [ws, Buffer.alloc(12, 1), Buffer.alloc(40, 1), Buffer.alloc(64, 1)]
      );
      expect(await outcome(confirm('m9'))).toMatchObject({
        status: 409,
        code: 'sealed_state_mirrored_over_authored',
      });
      expect(await rows("status = 'current'")).toMatchObject([{ sessionId: 'a1' }]);
      warned(1);
    });

    it('a mirrored PUT racing an UNCOMMITTED authored PUT waits, then is refused: the authored row survives', async () => {
      // READ COMMITTED: the NOT EXISTS cannot see the uncommitted row, the insert waits on the unique
      // index, and the DO UPDATE then meets the committed authored row.
      // MUTATION: dropping the WHERE of the DO UPDATE rewrites the authored pending row as mirrored.
      const tx = new Client({ connectionString: URL, options: `-c search_path=${schema},public` });
      await tx.connect();
      try {
        await tx.query('BEGIN');
        await tx.query(
          `INSERT INTO sealed_state_records ("kind", "workspaceId", "counter", "sessionId", "minterUserId",
             "basedOnPlainRev", "originHint", "nonce", "ciphertext", "signature", "status", "updatedAt")
           VALUES ('community', $1, 1, 'a-race', 'adm', 0, 'authored', $2, $3, $4, 'pending', now())`,
          [ws, Buffer.alloc(12, 1), Buffer.alloc(40, 1), Buffer.alloc(64, 1)]
        );
        const racing = outcome(put({ originHint: 'mirrored', sessionId: 'm-race' }));
        // The PUT is parked on the uncommitted insert: wait until the database says it is waiting.
        let parked = false;
        for (let i = 0; i < 400 && !parked; i++) {
          const waiting = await admin.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND application_name = $1`,
            [schema]
          );
          parked = (waiting.rowCount ?? 0) > 0;
          if (!parked) await new Promise((r) => setImmediate(r));
        }
        expect(parked).toBe(true);
        await tx.query('COMMIT');
        expect(await racing).toMatchObject({
          status: 409,
          code: 'sealed_state_mirrored_over_authored',
        });
      } finally {
        await tx.end();
      }
      expect(await rows()).toMatchObject([{ sessionId: 'a-race', status: 'pending' }]);
      warned(1);
    });

    describe('an authored record BEHIND the plaintext may be re-sealed as mirrored (owner, 2026-12-30)', () => {
      const bump = (sql: string, params: unknown[] = []) => q(sql, params);

      it('accepts a mirrored PUT over a current authored record whose basedOnPlainRev is behind, and the confirm promotes it', async () => {
        // An old client renamed the plaintext after the authored record: revision 1 against 0.
        // MUTATION: restoring the old `authored current always holds` clause refuses this PUT.
        await put({ sessionId: 'a1', basedOnPlainRev: 0 });
        await confirm('a1');
        await bump(`UPDATE channel_workspaces SET "plainRevState" = 1 WHERE id = $1`, [ws]);
        expect(
          await outcome(
            put({ counter: 2, originHint: 'mirrored', sessionId: 'm1', basedOnPlainRev: 1 })
          )
        ).toMatchObject({ status: 200 });
        await confirm('m1');
        expect(await rows("status = 'current'")).toMatchObject([{ sessionId: 'm1' }]);
        expect(
          await q(`SELECT "originHint" FROM sealed_state_records WHERE "sessionId" = 'm1'`)
        ).toEqual([{ originHint: 'mirrored' }]);
      });

      it('still refuses it when the authored record is CURRENT against the plaintext (equal revisions)', async () => {
        // MUTATION: comparing with `>` instead of `>=` lets a current authored record be replaced.
        await bump(`UPDATE channel_workspaces SET "plainRevState" = 3 WHERE id = $1`, [ws]);
        await put({ sessionId: 'a1', basedOnPlainRev: 3 });
        await confirm('a1');
        expect(
          await outcome(
            put({ counter: 2, originHint: 'mirrored', sessionId: 'm1', basedOnPlainRev: 3 })
          )
        ).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
        expect(await rows()).toMatchObject([{ sessionId: 'a1', status: 'current' }]);
        warned(1);
      });

      it('still refuses it over a PENDING authored record, even when the plaintext is ahead', async () => {
        await bump(`UPDATE channel_workspaces SET "plainRevState" = 2 WHERE id = $1`, [ws]);
        await put({ sessionId: 'a1', basedOnPlainRev: 0 });
        expect(
          await outcome(put({ originHint: 'mirrored', sessionId: 'm1', basedOnPlainRev: 2 }))
        ).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
        warned(1);
      });

      it('reads the revision of the SCOPE: a salon behind its own revision, a roles record against plainRevRoles', async () => {
        await writer.put(ws, 'adm', salonBody(publicSalon, { sessionId: 'a1' }));
        await confirm('a1', publicSalon);
        // Another salon moving never frees this one.
        await bump(`UPDATE channels SET "plainRev" = 1 WHERE id = $1`, [privateSalon]);
        expect(
          await outcome(
            writer.put(
              ws,
              'adm',
              salonBody(publicSalon, { counter: 2, originHint: 'mirrored', sessionId: 'm0' })
            )
          )
        ).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
        await bump(`UPDATE channels SET "plainRev" = 1 WHERE id = $1`, [publicSalon]);
        expect(
          await outcome(
            writer.put(
              ws,
              'adm',
              salonBody(publicSalon, {
                counter: 2,
                originHint: 'mirrored',
                sessionId: 'm1',
                basedOnPlainRev: 1,
              })
            )
          )
        ).toMatchObject({ status: 200 });
        // The community's revision moving does not free the roles record.
        await put({ kind: 'roles', sessionId: 'r1' });
        await writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 'r1' });
        await bump(`UPDATE channel_workspaces SET "plainRevState" = 5 WHERE id = $1`, [ws]);
        expect(
          await outcome(put({ kind: 'roles', counter: 2, originHint: 'mirrored', sessionId: 'r2' }))
        ).toMatchObject({ status: 409, code: 'sealed_state_mirrored_over_authored' });
        await bump(`UPDATE channel_workspaces SET "plainRevRoles" = 1 WHERE id = $1`, [ws]);
        expect(
          await outcome(
            put({
              kind: 'roles',
              counter: 2,
              originHint: 'mirrored',
              sessionId: 'r3',
              basedOnPlainRev: 1,
            })
          )
        ).toMatchObject({ status: 200 });
        warned(2);
      });

      it('the confirm re-checks: a mirrored pending over an authored current that caught up is refused', async () => {
        // The plaintext was behind at the PUT; an authored write since sealed the new revision.
        // MUTATION: removing the mirrored-over-authored check of the confirm, or comparing with `>`
        // instead of `>=` (the authored row caught up to revision 1, equal to the plaintext), promotes
        // the mirrored row over it.
        await put({ sessionId: 'a1', basedOnPlainRev: 0 });
        await confirm('a1');
        await bump(`UPDATE channel_workspaces SET "plainRevState" = 1 WHERE id = $1`, [ws]);
        await put({ counter: 2, originHint: 'mirrored', sessionId: 'm1', basedOnPlainRev: 1 });
        await put({ counter: 2, sessionId: 'a2', basedOnPlainRev: 1 });
        await confirm('a2');
        await q(
          `INSERT INTO sealed_state_records ("kind", "workspaceId", "counter", "sessionId", "minterUserId",
             "basedOnPlainRev", "originHint", "nonce", "ciphertext", "signature", "status", "updatedAt")
           VALUES ('community', $1, 9, 'm9', 'adm', 1, 'mirrored', $2, $3, $4, 'pending', now())`,
          [ws, Buffer.alloc(12, 1), Buffer.alloc(40, 1), Buffer.alloc(64, 1)]
        );
        expect(await outcome(confirm('m9'))).toMatchObject({
          status: 409,
          code: 'sealed_state_mirrored_over_authored',
        });
        expect(await rows("status = 'current'")).toMatchObject([{ sessionId: 'a2' }]);
        warned(1);
      });
    });

    it('two heals of one empty scope: the second finds the record in place, exactly one row stays current', async () => {
      await put({ originHint: 'mirrored', sessionId: 'm1' });
      await confirm('m1');
      expect(await outcome(put({ originHint: 'mirrored', sessionId: 'm2' }))).toMatchObject({
        status: 409,
        code: 'sealed_state_counter_stale',
      });
      expect(await rows("status = 'current'")).toHaveLength(1);
      warned(1);
    });
  });

  it('reads the caller roles only from the community: a role id of another community grants nothing', async () => {
    // MUTATION: an unscoped role lookup honours a role row of ANOTHER community held in roleIds.
    const foreign = crypto.randomUUID();
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions)
       VALUES ($1, $2, 'Administrateur', 100, 'workspace.manage,channel.manage')`,
      [foreign, otherWs]
    );
    await q(
      `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds") VALUES ($1, $2, 'sneak', $3)`,
      [crypto.randomUUID(), ws, foreign]
    );
    expect(await outcome(writer.put(ws, 'sneak', body({ sessionId: 'x' })))).toMatchObject({
      status: 403,
    });
    expect(
      await outcome(writer.put(ws, 'sneak', salonBody(publicSalon, { sessionId: 'y' })))
    ).toMatchObject({ status: 403 });
    warned(2);
  });
  describe('the record write announces itself (sealed-names E2, ids only)', () => {
    const confirmed = async (dto: ReturnType<typeof body>, who = 'adm') => {
      await writer.put(ws, who, dto);
      await writer.confirm(ws, who, {
        kind: dto.kind,
        channelId: (dto as { channelId?: string }).channelId,
        sessionId: dto.sessionId as string,
      });
    };

    it('tells every member of the community of a community record, ids only, after the confirm', async () => {
      // MUTATION: dropping the announce call in confirm leaves publish uncalled.
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'sA' }));
      expect(publish).not.toHaveBeenCalled(); // a pending record is not served, so not announced
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'sA' });
      expect(publish).toHaveBeenCalledTimes(1);
      const [type, data, audience] = publish.mock.calls[0];
      expect(type).toBe('workspace.state.written');
      expect(data).toEqual({ workspaceId: ws, kind: 'community' });
      expect([...audience].sort((a: string, b: string) => a.localeCompare(b))).toEqual([
        'adm',
        'chm',
        'insider',
        'plain',
      ]);
    });

    it('tells a public salon of the community, a private salon only of who it is listed to', async () => {
      await confirmed(salonBody(publicSalon, { sessionId: 'sP' }));
      expect(publish.mock.calls[0][1]).toEqual({
        workspaceId: ws,
        kind: 'salon',
        channelId: publicSalon,
      });
      expect(
        [...publish.mock.calls[0][2]].sort((a: string, b: string) => a.localeCompare(b))
      ).toEqual(['adm', 'chm', 'insider', 'plain']);
      publish.mockClear();
      await confirmed(salonBody(privateSalon, { sessionId: 'sQ' }));
      // the reader (insider) and the community manager (adm: workspace.manage), never `plain`
      expect(
        [...publish.mock.calls[0][2]].sort((a: string, b: string) => a.localeCompare(b))
      ).toEqual(['adm', 'insider']);
    });

    it('a stale or not-pending confirm publishes nothing', async () => {
      await confirmed(body({ counter: 5, sessionId: 'sA' }));
      publish.mockClear();
      // not pending: no PUT for this session
      expect(
        (await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'nope' }))).status
      ).toBe(409);
      // stale: a pending row whose counter was passed meanwhile is dropped, then refused
      await writer.put(ws, 'adm', body({ counter: 6, sessionId: 'sB' }));
      await q(`UPDATE sealed_state_records SET counter = 9 WHERE status = 'current'`);
      expect(
        (await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'sB' }))).status
      ).toBe(409);
      expect(publish).not.toHaveBeenCalled();
      warned({ min: 1, max: 5 });
    });

    it('announces AFTER the commit: the record is already current when the publish runs', async () => {
      let statusAtPublish: string | undefined;
      publish.mockImplementationOnce(async () => {
        statusAtPublish = (await rows("kind = 'community'"))[0]?.status;
        return true;
      });
      await confirmed(body({ counter: 1, sessionId: 'sA' }));
      expect(statusAtPublish).toBe('current');
    });

    it('an audience read that throws after the commit never fails the confirm', async () => {
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'sA' }));
      const real = ds.manager.getRepository.bind(ds.manager);
      const spy = jest.spyOn(ds.manager, 'getRepository').mockImplementation(((target: unknown) => {
        if (target === ChannelMember) throw new Error('audience read failed');
        return real(target as never);
      }) as never);
      try {
        await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'sA' });
      } finally {
        spy.mockRestore();
      }
      expect((await rows("status = 'current'")).length).toBe(1);
      expect(publish).not.toHaveBeenCalled();
      warned(1);
    });

    it('a failing publish never fails the confirm (the record is already current)', async () => {
      publish.mockResolvedValueOnce(false); // RedisService swallows its own failure and says so
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'sA' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'sA' });
      expect((await rows("status = 'current'")).length).toBe(1);
      warned(1);
    });
  });

  describe('the counter', () => {
    const write = async (counter: number, extra: Record<string, unknown> = {}) => {
      const dto = body({ counter, ...extra });
      await writer.put(ws, 'adm', dto);
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: dto.sessionId as string });
    };

    it('refuses a counter not above the current one, with the current counter', async () => {
      await write(5);
      for (const counter of [1, 4, 5]) {
        expect(await outcome(writer.put(ws, 'adm', body({ counter })))).toMatchObject({
          status: 409,
          code: 'sealed_state_counter_stale',
          body: expect.objectContaining({ currentCounter: 5 }),
        });
      }
      warned(3);
    });

    it('accepts any counter above the current one up to the bound (a restored database never deadlocks a device)', async () => {
      await write(3);
      expect(await outcome(writer.put(ws, 'adm', body({ counter: 4 })))).toEqual({ status: 200 });
      expect(
        await outcome(writer.put(ws, 'adm', body({ counter: 3 + SEALED_STATE_MAX_COUNTER_STEP })))
      ).toEqual({ status: 200 });
    });

    it('refuses a jump beyond the bound, with a typed code', async () => {
      // MUTATION: dropping the upper bound lets a buggy writer burn the uint32 range.
      await write(3);
      expect(
        await outcome(
          writer.put(ws, 'adm', body({ counter: 3 + SEALED_STATE_MAX_COUNTER_STEP + 1 }))
        )
      ).toMatchObject({ status: 409, code: 'sealed_state_counter_jump' });
      expect(await outcome(writer.put(ws, 'adm', body({ counter: 4294967295 })))).toMatchObject({
        status: 409,
        code: 'sealed_state_counter_jump',
      });
      warned(2);
    });

    it('bounds the first record too: 1000 is the highest first counter', async () => {
      expect(await outcome(writer.put(ws, 'adm', body({ counter: 1001 })))).toMatchObject({
        code: 'sealed_state_counter_jump',
      });
      expect(await outcome(writer.put(ws, 'adm', body({ counter: 1000 })))).toEqual({
        status: 200,
      });
      warned(1);
    });
  });

  describe('the pending row', () => {
    it('is replaced by another writer, whose confirm then wins and the first writer learns it lost', async () => {
      // MUTATION: a plain INSERT (no ON CONFLICT ... DO UPDATE) makes the second PUT fail.
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'first' }));
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'second' }));
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'second', status: 'pending' }),
      ]);

      expect(
        await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'first' }))
      ).toMatchObject({
        status: 409,
        code: 'sealed_state_not_pending',
        body: expect.objectContaining({ currentSessionId: null }),
      });
      expect(
        await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'second' })
      ).toMatchObject({
        status: 'current',
        counter: 1,
        sessionId: 'second',
      });
      warned(1);
    });

    it('never goes BACKWARDS in plaintext revision: the older of two racing renames cannot replace the newer pending row', async () => {
      // Two administrators rename at once: the plaintext is at revision 2, the one that sealed
      // revision 2 PUT first, the one that sealed revision 1 arrives second on the same counter.
      // MUTATION: dropping `EXCLUDED."basedOnPlainRev" >= ...` from the DO UPDATE guard lets the older
      // revision overwrite the newer pending row.
      await q(`UPDATE channel_workspaces SET "plainRevState" = 2 WHERE id = $1`, [ws]);
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'newer', basedOnPlainRev: 2 }));
      expect(
        await outcome(
          writer.put(ws, 'adm', body({ counter: 1, sessionId: 'older', basedOnPlainRev: 1 }))
        )
      ).toMatchObject({ status: 409, code: 'sealed_state_superseded_pending' });
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'newer', status: 'pending' }),
      ]);
      // The same revision, or a higher one, still replaces it.
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'same', basedOnPlainRev: 2 }));
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'same', status: 'pending' }),
      ]);
      warned(1);
    });

    it('an idempotent replay of the same session answers the same and keeps one row', async () => {
      const dto = body({ counter: 2, sessionId: 'same' });
      const a = await writer.put(ws, 'adm', dto);
      const b = await writer.put(ws, 'adm', dto);
      expect(b).toEqual(a);
      expect(await rows()).toHaveLength(1);
    });
  });

  describe('the confirm', () => {
    it('promotes the pending row, deletes the previous current one and leaves exactly one row', async () => {
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 's1' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's1' });
      await writer.put(ws, 'adm', body({ counter: 2, sessionId: 's2' }));
      // Until it is confirmed the old record is the one served.
      expect(await rows(`status = 'current'`)).toEqual([
        expect.objectContaining({ sessionId: 's1' }),
      ]);
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's2' });
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 's2', status: 'current', counter: 2 }),
      ]);
    });

    it('refuses a pending row that fell behind the current one and drops it (a promotion landed between the PUT check and its insert)', async () => {
      await writer.put(ws, 'adm', body({ counter: 5, sessionId: 'now' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'now' });
      await q(
        `INSERT INTO sealed_state_records ("kind", "workspaceId", "counter", "sessionId", "minterUserId", "originHint", "nonce", "ciphertext", "signature", "status")
         VALUES ('community', $1, 3, 'late', 'adm', 'authored', '\\x00', '\\x01', '\\x02', 'pending')`,
        [ws]
      );
      expect(
        await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'late' }))
      ).toMatchObject({
        status: 409,
        code: 'sealed_state_counter_stale',
        body: expect.objectContaining({ currentCounter: 5 }),
      });
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'now', status: 'current' }),
      ]);
      warned(1);
    });

    it('a lost response is a win: the second confirm names the current session, its own', async () => {
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 's1' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's1' });
      const again = await outcome(
        writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's1' })
      );
      expect(again).toMatchObject({ status: 409, code: 'sealed_state_not_pending' });
      expect(again.body.currentSessionId).toBe('s1');
      warned(1);
    });

    it('refuses when the permission was lost since the PUT, leaving the row pending', async () => {
      // MUTATION: skipping the re-check at the confirm promotes a record its writer may no longer write.
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 's1' }));
      await q(`UPDATE channel_members SET "roleIds" = $1 WHERE "userId" = 'adm'`, [plainRole]);
      expect(
        await outcome(writer.confirm(ws, 'adm', { kind: 'community', sessionId: 's1' }))
      ).toMatchObject({ status: 403 });
      expect(await rows()).toEqual([expect.objectContaining({ status: 'pending' })]);
      warned(1);
    });

    it('refuses a salon the caller can no longer read, leaving the row pending', async () => {
      await writer.put(ws, 'chm', salonBody(publicSalon, { sessionId: 's1' }));
      await q(`UPDATE channels SET "isPrivate" = true, "allowedUsers" = 'insider' WHERE id = $1`, [
        publicSalon,
      ]);
      expect(
        await outcome(
          writer.confirm(ws, 'chm', { kind: 'salon', channelId: publicSalon, sessionId: 's1' })
        )
      ).toMatchObject({ status: 404 });
      expect(await rows()).toEqual([expect.objectContaining({ status: 'pending' })]);
      warned(1);
    });

    it('refuses when the plaintext moved under the write, leaving the row pending', async () => {
      // MUTATION: dropping the revision check promotes a record the plaintext has already passed.
      await writer.put(
        ws,
        'adm',
        body({ kind: 'roles', counter: 1, sessionId: 's1', basedOnPlainRev: 0 })
      );
      await q(`UPDATE channel_workspaces SET "plainRevRoles" = 1 WHERE id = $1`, [ws]);
      expect(
        await outcome(writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 's1' }))
      ).toMatchObject({ status: 409, code: 'sealed_state_plain_moved' });
      expect(await rows()).toEqual([expect.objectContaining({ status: 'pending' })]);

      await writer.put(
        ws,
        'adm',
        body({ kind: 'roles', counter: 1, sessionId: 's2', basedOnPlainRev: 1 })
      );
      expect(await writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 's2' })).toMatchObject({
        status: 'current',
      });
      warned(1);
    });

    it('A at revision 1 confirming AFTER B moved the plaintext to 2 is refused (two admins, one number)', async () => {
      // A renamed (rev 1) and sealed against it; B renamed (rev 2) before A confirmed. The sealed
      // "a" must never become current over the plaintext "b".
      await q(`UPDATE channel_workspaces SET "plainRevRoles" = 1 WHERE id = $1`, [ws]);
      await writer.put(
        ws,
        'adm',
        body({ kind: 'roles', counter: 1, sessionId: 'A', basedOnPlainRev: 1 })
      );
      await q(`UPDATE channel_workspaces SET "plainRevRoles" = 2 WHERE id = $1`, [ws]);
      expect(
        await outcome(writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 'A' }))
      ).toMatchObject({ status: 409, code: 'sealed_state_plain_moved' });
      expect(await rows(`status = 'current'`)).toEqual([]);
      warned(1);
    });

    it('waits for a plaintext write in flight and refuses on its revision (the revision is read FOR SHARE)', async () => {
      // MUTATION: reading the revision without the share lock lets the confirm see the OLD value
      // (MVCC) while the plaintext write is half way through, and promote a record already behind it.
      await writer.put(
        ws,
        'adm',
        body({ kind: 'roles', counter: 1, sessionId: 'S', basedOnPlainRev: 0 })
      );
      const writerTx = ds.createQueryRunner();
      await writerTx.connect();
      await writerTx.startTransaction();
      try {
        await writerTx.query(`UPDATE channel_workspaces SET "plainRevRoles" = 1 WHERE id = $1`, [
          ws,
        ]);
        let settled = false;
        const pending = outcome(writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 'S' })).then(
          (o) => {
            settled = true;
            return o;
          }
        );
        await new Promise((r) => setTimeout(r, 400));
        expect(settled).toBe(false);
        await writerTx.commitTransaction();
        expect(await pending).toMatchObject({ status: 409, code: 'sealed_state_plain_moved' });
      } finally {
        if (writerTx.isTransactionActive) await writerTx.rollbackTransaction();
        await writerTx.release();
      }
      expect(await rows(`status = 'current'`)).toEqual([]);
      warned(1);
    });

    it('shares ONE lock order with an account erasure: the workspace row first, then the records (no 40P01)', async () => {
      // MUTATION: locking the records BEFORE the workspace row in the confirm restores the cycle: the
      // confirm holds the records and waits for the workspace row, the erasure holds the workspace row
      // and waits for the records, and Postgres aborts one of them with 40P01.
      await writer.put(ws, 'adm', body({ kind: 'roles', counter: 1, sessionId: 'LO' }));
      const stamp = ERASURE_ROW_STATEMENTS.find(
        (st) => st.label === 'sealed_state_records_minter'
      )!;
      const erasure = ds.createQueryRunner();
      await erasure.connect();
      await erasure.startTransaction();
      try {
        // The erasure's own first step on the workspace row (the createdBy rewrite).
        await erasure.query(
          `UPDATE channel_workspaces SET "createdBy" = "createdBy" WHERE id = $1`,
          [ws]
        );
        let settled = false;
        const confirm = outcome(writer.confirm(ws, 'adm', { kind: 'roles', sessionId: 'LO' })).then(
          (o) => {
            settled = true;
            return o;
          }
        );
        await new Promise((r) => setTimeout(r, 400));
        expect(settled).toBe(false);
        // The erasure's second step: it must not wait for the confirm's records (it holds none yet).
        await erasure.query(stamp.sql, ['adm']);
        await erasure.commitTransaction();
        expect(await confirm).toEqual({ status: 200 });
      } finally {
        if (erasure.isTransactionActive) await erasure.rollbackTransaction();
        await erasure.release();
      }
      expect(await rows(`status = 'current' AND "sessionId" = 'LO'`)).toHaveLength(1);
    });

    it('takes the salon row before its records, as a salon deletion does (no 40P01)', async () => {
      await writer.put(ws, 'chm', salonBody(publicSalon, { sessionId: 'SD', counter: 1 }));
      const deletion = ds.createQueryRunner();
      await deletion.connect();
      await deletion.startTransaction();
      try {
        await deletion.query(`SELECT 1 FROM channels WHERE "id" = $1 FOR UPDATE`, [publicSalon]);
        let settled = false;
        const confirm = outcome(
          writer.confirm(ws, 'chm', { kind: 'salon', channelId: publicSalon, sessionId: 'SD' })
        ).then((o) => {
          settled = true;
          return o;
        });
        await new Promise((r) => setTimeout(r, 400));
        expect(settled).toBe(false);
        await deletion.query(`DELETE FROM sealed_state_records WHERE "channelId" = $1`, [
          publicSalon,
        ]);
        await deletion.query(`UPDATE channels SET "plainRev" = "plainRev" WHERE id = $1`, [
          publicSalon,
        ]);
        await deletion.commitTransaction();
        const result = await confirm;
        // The records went with the salon: the confirm finds nothing pending, and no deadlock.
        expect(result.status).toBe(409);
        expect(result.code).toBe('sealed_state_not_pending');
      } finally {
        if (deletion.isTransactionActive) await deletion.rollbackTransaction();
        await deletion.release();
      }
      warned(1);
    });

    it('an account erasure of a salon ALLOWLIST member who minted its record: the salon row, then the records (no 40P01)', async () => {
      // MUTATION: moving `sealed_state_records_minter` BEFORE `channel_allowed_users` in
      // ERASURE_ROW_STATEMENTS restores the cycle: the stamp holds the record and then waits for the
      // salon row, which the confirm holds `FOR SHARE` while it waits for the record (40P01).
      // The confirm's own locks are taken by hand here, in its order, so the overlap is not left to
      // timing: it holds the salon row, THEN the erasure runs, THEN the confirm asks for the record.
      await writer.put(ws, 'chm', salonBody(publicSalon, { sessionId: 'AL', counter: 1 }));
      await q(`UPDATE channels SET "isPrivate" = true, "allowedUsers" = 'chm' WHERE id = $1`, [
        publicSalon,
      ]);
      const labels = ['channel_allowed_users', 'sealed_state_records_minter'];
      const inListOrder = ERASURE_ROW_STATEMENTS.filter((st) => labels.includes(st.label));
      expect(inListOrder.map((st) => st.label)).toEqual(labels);

      const confirm = ds.createQueryRunner();
      await confirm.connect();
      await confirm.startTransaction();
      const erasure = ds.createQueryRunner();
      await erasure.connect();
      await erasure.startTransaction();
      try {
        // The confirm's first lock: the salon row, shared.
        await confirm.query(`SELECT 1 FROM channels WHERE "id" = $1 FOR SHARE`, [publicSalon]);
        // The erasure, statement by statement in the list's order, without waiting on a blocked one.
        const erasureRun = (async () => {
          for (const st of inListOrder) await erasure.query(st.sql, ['chm']);
          await erasure.commitTransaction();
        })();
        const erasureOutcome = erasureRun.then(
          () => 'done',
          (e: Error) => e.message
        );
        await new Promise((r) => setTimeout(r, 400));
        // The confirm's second lock: the records of the salon.
        const confirmOutcome = confirm
          .query(`SELECT 1 FROM sealed_state_records WHERE "channelId" = $1 FOR UPDATE`, [
            publicSalon,
          ])
          .then(
            () => 'locked',
            (e: Error) => e.message
          );
        // The confirm finishes first (the erasure waits for its share lock), then the erasure may go on.
        const second = await confirmOutcome;
        if (second === 'locked') await confirm.commitTransaction();
        else await confirm.rollbackTransaction();
        const first = await erasureOutcome;
        expect(second).toBe('locked');
        expect(first).toBe('done');
      } finally {
        if (erasure.isTransactionActive) await erasure.rollbackTransaction();
        if (confirm.isTransactionActive) await confirm.rollbackTransaction();
        await erasure.release();
        await confirm.release();
      }
      // The stamp landed once the erasure committed.
      expect(await rows(`"minterErasedAt" IS NOT NULL`)).toHaveLength(1);
    });

    it('a community deletion locks the workspace and every salon row before the records (no 40P01)', async () => {
      // MUTATION: removing the two locks from `deleteCommunitySealedStateRecords` makes the deletion
      // hold the record and then wait for the salon row the confirm holds `FOR SHARE` (40P01).
      await writer.put(ws, 'chm', salonBody(publicSalon, { sessionId: 'CD', counter: 1 }));
      const deletion = ds.createQueryRunner();
      await deletion.connect();
      await deletion.startTransaction();
      try {
        await deleteCommunitySealedStateRecords(deletion.manager, ws);
        const confirm = outcome(
          writer.confirm(ws, 'chm', { kind: 'salon', channelId: publicSalon, sessionId: 'CD' })
        );
        await new Promise((r) => setTimeout(r, 400));
        // What the service does next: the salon rows go (needs the lock the confirm may hold).
        await deletion.query(`DELETE FROM channels WHERE "workspaceId" = $1`, [ws]);
        await deletion.commitTransaction();
        // The salon went with the community: a refusal, and above all no deadlock.
        expect((await confirm).status).toBe(404);
      } finally {
        if (deletion.isTransactionActive) await deletion.rollbackTransaction();
        await deletion.release();
      }
      warned({ min: 0, max: 1 });
    });

    it('reads a salon revision from the salon, not the community', async () => {
      await writer.put(ws, 'chm', salonBody(publicSalon, { sessionId: 's1', basedOnPlainRev: 0 }));
      await q(`UPDATE channels SET "plainRev" = 2 WHERE id = $1`, [publicSalon]);
      expect(
        await outcome(
          writer.confirm(ws, 'chm', { kind: 'salon', channelId: publicSalon, sessionId: 's1' })
        )
      ).toMatchObject({ code: 'sealed_state_plain_moved' });
      warned(1);
    });
  });

  describe('two writers racing a first record', () => {
    const race = async (
      put: (sessionId: string) => Promise<unknown>,
      confirm: (sessionId: string) => Promise<unknown>
    ) => {
      // MUTATION: a plain unique index (NULL channelId defeats it) or a read-then-write PUT
      // lets both writers promote a record.
      const results = await Promise.all(
        ['wA', 'wB'].map(async (sessionId) => {
          const put1 = await outcome(put(sessionId));
          if (put1.status !== 200) return put1;
          return outcome(confirm(sessionId));
        })
      );
      return results;
    };

    it('community (a NULL channelId): exactly one record becomes current', async () => {
      const results = await race(
        (sessionId) => writer.put(ws, 'adm', body({ counter: 1, sessionId })),
        (sessionId) => writer.confirm(ws, 'adm', { kind: 'community', sessionId })
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      for (const loser of results.filter((r) => r.status !== 200)) {
        expect(loser.status).toBe(409);
        expect(['sealed_state_not_pending', 'sealed_state_counter_stale']).toContain(loser.code);
      }
      expect(await rows(`status = 'current'`)).toHaveLength(1);
      expect(await rows(`status = 'pending'`)).toHaveLength(0);
      warned({ min: 1, max: 2 });
    });

    it('salon: exactly one record becomes current', async () => {
      const results = await race(
        (sessionId) => writer.put(ws, 'adm', salonBody(publicSalon, { sessionId })),
        (sessionId) =>
          writer.confirm(ws, 'adm', { kind: 'salon', channelId: publicSalon, sessionId })
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await rows(`status = 'current'`)).toHaveLength(1);
      warned({ min: 1, max: 2 });
    });
  });

  describe('the plaintext revisions a writer seals against', () => {
    it('reads the community, the roles and each salon LISTED to the caller', async () => {
      await q(
        `UPDATE channel_workspaces SET "plainRevState" = 3, "plainRevRoles" = 4 WHERE id = $1`,
        [ws]
      );
      await q(`UPDATE channels SET "plainRev" = 5 WHERE id = $1`, [publicSalon]);
      await q(`UPDATE channels SET "plainRev" = 6 WHERE id = $1`, [privateSalon]);
      // An administrator is listed the private salon they never joined; a plain member is not.
      expect(await writer.plainRevsFor(ws, 'adm')).toEqual({
        community: 3,
        roles: 4,
        salons: { [publicSalon]: 5, [privateSalon]: 6 },
      });
      expect(await writer.plainRevsFor(ws, 'plain')).toEqual({
        community: 3,
        roles: 4,
        salons: { [publicSalon]: 5 },
      });
      expect(await writer.plainRevsFor(ws, 'stranger')).toEqual({
        community: 0,
        roles: 0,
        salons: {},
      });
    });
  });

  describe('the community rename statement', () => {
    it('answers the revision it PRODUCED (the post-increment value), read atomically with the write', async () => {
      // MUTATION: returning the pre-update row (or a separate read after) answers 4 here.
      await q(`UPDATE channel_workspaces SET "plainRevState" = 4 WHERE id = $1`, [ws]);
      expect(await channels.renameWorkspace(ws, 'adm', '  Nouveau  ')).toMatchObject({
        name: 'Nouveau',
        slug: 'w1',
        plainRev: 5,
      });
      expect(await channels.renameWorkspace(ws, 'adm', 'Encore')).toMatchObject({ plainRev: 6 });
      expect(
        await q(`SELECT name, "plainRevState"::int AS rev FROM channel_workspaces WHERE id = $1`, [
          ws,
        ])
      ).toEqual([{ name: 'Encore', rev: 6 }]);
    });
  });

  describe("the caller's own pending rows (myPending)", () => {
    it("lists the caller's own pending rows only, with no ciphertext, and nothing of anyone else's", async () => {
      // MUTATION: dropping the minterUserId filter lists another member's unconfirmed write.
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'mine-c' }));
      await writer.put(ws, 'adm', salonBody(privateSalon, { counter: 1, sessionId: 'mine-s' }));
      await writer.put(ws, 'chm', salonBody(publicSalon, { counter: 1, sessionId: 'theirs' }));
      const mine = await writer.myPendingFor(ws, ' ADM ');
      expect(mine).toEqual([
        { kind: 'community', channelId: null, counter: 1, sessionId: 'mine-c' },
        { kind: 'salon', channelId: privateSalon, counter: 1, sessionId: 'mine-s' },
      ]);
      expect(Object.keys(mine[0]).sort()).toEqual(['channelId', 'counter', 'kind', 'sessionId']);
      expect(await writer.myPendingFor(ws, 'plain')).toEqual([]);
      expect(await writer.myPendingFor(ws, 'stranger')).toEqual([]);
    });

    it('does not list a confirmed row, nor a pending row of a salon the caller can no longer read', async () => {
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'done' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'done' });
      await writer.put(ws, 'chm', salonBody(publicSalon, { counter: 1, sessionId: 'gone' }));
      expect(await writer.myPendingFor(ws, 'chm')).toHaveLength(1);
      // The salon turns private and its allowlist no longer names the minter, who manages channels
      // by role, so make them a plain member first.
      await q(
        `UPDATE channel_members SET "roleIds" = $1 WHERE "workspaceId" = $2 AND "userId" = 'chm'`,
        [plainRole, ws]
      );
      await q(`UPDATE channels SET "isPrivate" = true, "allowedUsers" = 'insider' WHERE id = $1`, [
        publicSalon,
      ]);
      expect(await writer.myPendingFor(ws, 'chm')).toEqual([]);
      expect(await writer.myPendingFor(ws, 'adm')).toEqual([]);
    });
  });

  describe('the list answer is ONE snapshot (records, myPending, plainRevs)', () => {
    it('a confirm committing between the reads cannot give the old current row and no pending row', async () => {
      // MUTATION: reading the three on the pool's manager instead of one REPEATABLE READ transaction
      // lets the confirm land between them: the records are the old ones and `myPending` is empty.
      const { SealedStateService } = await import('./sealed-state.service');
      const reader = new SealedStateService(
        ds.getRepository(SealedStateRecord),
        ds.getRepository(ChannelMember),
        ds.getRepository(Channel),
        ds.getRepository(ChannelRole)
      );
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 'old' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'old' });
      await writer.put(ws, 'adm', body({ counter: 2, sessionId: 'new' }));
      const snap = await writer.readSnapshot(
        ws,
        'adm',
        async (em) => {
          const records = await reader.listForUser(ws, 'adm', em);
          // Between the first read and the others, from ANOTHER connection: the pending row is promoted.
          await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'new' });
          return records;
        },
        (em) => reader.listErasedForUser(ws, 'adm', em)
      );
      expect(snap.records.map((r) => r.sessionId)).toEqual(['old']);
      expect(snap.myPending.map((r) => r.sessionId)).toEqual(['new']);
      // The next read sees the committed world: the new record, nothing pending.
      const after = await writer.readSnapshot(
        ws,
        'adm',
        (em) => reader.listForUser(ws, 'adm', em),
        (em) => reader.listErasedForUser(ws, 'adm', em)
      );
      expect(after.records.map((r) => r.sessionId)).toEqual(['new']);
      expect(after.myPending).toEqual([]);
    });
  });

  describe('the erased minter and the abandoned pending row', () => {
    const insertAged = (over: {
      status?: string;
      erasedDaysAgo?: number;
      updatedDaysAgo?: number;
      kind?: string;
      counter?: number;
    }) =>
      q(
        `INSERT INTO sealed_state_records
           ("kind", "workspaceId", "channelId", "counter", "sessionId", "minterUserId", "originHint",
            "nonce", "ciphertext", "signature", "status", "minterErasedAt", "updatedAt")
         VALUES ($1, $2, NULL, $7::bigint, $3, 'gone', 'authored', '\\x00', '\\x01', '\\x02', $4,
                 CASE WHEN $5::int IS NULL THEN NULL ELSE now() - make_interval(days => $5::int) END,
                 now() - make_interval(days => $6::int))`,
        [
          over.kind ?? 'community',
          ws,
          `s-${crypto.randomUUID().slice(0, 8)}`,
          over.status ?? 'current',
          over.erasedDaysAgo ?? null,
          over.updatedDaysAgo ?? 0,
          over.counter ?? 1,
        ]
      );

    it('the account erasure stamps the minter rows, and nobody else', async () => {
      await writer.put(ws, 'adm', body({ counter: 1, sessionId: 's1' }));
      await writer.put(ws, 'adm', body({ kind: 'roles', counter: 1, sessionId: 's2' }));
      await writer.put(ws, 'adm', salonBody(publicSalon, { sessionId: 's3' }));
      await q(`UPDATE sealed_state_records SET "minterUserId" = 'other' WHERE "sessionId" = 's3'`);
      const stamp = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'sealed_state_records_minter')!;
      await q(stamp.sql, ['adm']);
      const stamped = await rows(`"minterErasedAt" IS NOT NULL`);
      expect(stamped.map((r: { sessionId: string }) => r.sessionId).sort()).toEqual(['s1', 's2']);
      // The id itself stays: the sealed header binds it.
      expect(stamped.every((r: { minterUserId: string }) => r.minterUserId === 'adm')).toBe(true);
    });

    it('the sweep erases a record 30 days after the erasure to a counter-only tombstone, and keeps a younger one', async () => {
      // MUTATION: moving the window (30 -> 0) or dropping the stamp test erases live records.
      await insertAged({ erasedDaysAgo: 31, kind: 'community', counter: 9 });
      await insertAged({ erasedDaysAgo: 29, kind: 'roles' });
      await insertAged({ kind: 'community', status: 'pending' });
      const out = await writer.sweepOnce();
      expect(out.erasedMinter).toBe(1);
      const [tomb] = await q(
        `SELECT status, counter::int AS counter, "sessionId", "minterUserId",
                length(nonce) AS n, length(ciphertext) AS c, length(signature) AS g
           FROM sealed_state_records WHERE status = 'erased'`
      );
      // Only the counter survives: no id, no session, no content.
      expect(tomb).toEqual({
        status: 'erased',
        counter: 9,
        sessionId: '',
        minterUserId: '',
        n: 0,
        c: 0,
        g: 0,
      });
      expect(await rows()).toHaveLength(3);
    });

    it('the counter is never reset by the sweep: a PUT at 1 is refused, the writer max+1 is accepted and replaces the tombstone', async () => {
      // MUTATION: deleting the row instead of tombstoning it resets the floor to 0, accepts counter 1,
      // and every device that noted a higher counter then refuses the record as older.
      await insertAged({ erasedDaysAgo: 31, kind: 'community', counter: 40 });
      await writer.sweepOnce();
      expect(
        await outcome(writer.put(ws, 'adm', body({ counter: 1, sessionId: 'low' })))
      ).toMatchObject({
        status: 409,
        code: 'sealed_state_counter_stale',
        body: expect.objectContaining({ currentCounter: 40 }),
      });
      // At the floor itself is stale too; the bound still counts from the floor.
      expect(
        await outcome(writer.put(ws, 'adm', body({ counter: 40, sessionId: 'eq' })))
      ).toMatchObject({
        code: 'sealed_state_counter_stale',
      });
      expect(
        await outcome(
          writer.put(
            ws,
            'adm',
            body({ counter: 40 + SEALED_STATE_MAX_COUNTER_STEP + 1, sessionId: 'far' })
          )
        )
      ).toMatchObject({
        code: 'sealed_state_counter_jump',
        body: expect.objectContaining({ currentCounter: 40 }),
      });
      await writer.put(ws, 'adm', body({ counter: 41, sessionId: 'next' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'next' });
      // The new record is current and the tombstone is gone with the previous row.
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'next', status: 'current', counter: 41 }),
      ]);
      warned(3);
    });

    it('a tombstone is never served and never counted live', async () => {
      await insertAged({ erasedDaysAgo: 31, kind: 'community', counter: 5 });
      await writer.sweepOnce();
      const { SealedStateService } = await import('./sealed-state.service');
      const reader = new SealedStateService(
        ds.getRepository(SealedStateRecord),
        ds.getRepository(ChannelMember),
        ds.getRepository(Channel),
        ds.getRepository(ChannelRole)
      );
      expect(await reader.listForUser(ws, 'adm')).toEqual([]);
      expect(await reader.liveStateSessions('adm', [''])).toEqual([]);
    });

    it('an erased scope is served as a TOMBSTONE (kind and counter, no body), and not once a record is current again', async () => {
      // MUTATION: serving nothing for an erased scope leaves a device unable to tell it from a hidden row.
      await insertAged({ erasedDaysAgo: 31, kind: 'community', counter: 5 });
      await writer.sweepOnce();
      const { SealedStateService } = await import('./sealed-state.service');
      const reader = new SealedStateService(
        ds.getRepository(SealedStateRecord),
        ds.getRepository(ChannelMember),
        ds.getRepository(Channel),
        ds.getRepository(ChannelRole)
      );
      expect(await reader.listErasedForUser(ws, 'adm')).toEqual([
        { kind: 'community', channelId: null, counter: 5 },
      ]);
      // A non-member is served nothing of a community whose erased rows exist: refused, as the list is.
      await q(
        `INSERT INTO sealed_state_records ("kind", "workspaceId", "counter", "sessionId", "minterUserId", "originHint",
           "nonce", "ciphertext", "signature", "status", "updatedAt")
         VALUES ('community', $1, 9, '', '', 'authored', '\\x', '\\x', '\\x', 'erased', now())`,
        [otherWs]
      );
      await expect(reader.listErasedForUser(otherWs, 'adm')).rejects.toBeInstanceOf(
        ForbiddenException
      );
      warned(1);
      await writer.put(ws, 'adm', body({ counter: 6, sessionId: 'again' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'again' });
      expect(await reader.listErasedForUser(ws, 'adm')).toEqual([]);
    });

    it('a pending row of an erased minter goes with it (it was never served), logged with its id', async () => {
      await insertAged({ status: 'pending', erasedDaysAgo: 31, kind: 'roles' });
      const out = await writer.sweepOnce();
      expect(out).toEqual({ erasedMinter: 0, abandonedPending: 1 });
      expect(await rows()).toEqual([]);
      const logged = (Logger.prototype.log as jest.Mock).mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.startsWith('[STATE] sweep:'));
      expect(logged[logged.length - 1]).toMatch(/deleted 1 pending \[[0-9a-f]{8}\]/);
    });

    it('a deleted community or salon takes its records with it, tombstones included', async () => {
      await insertAged({ erasedDaysAgo: 31, kind: 'community' });
      await writer.sweepOnce();
      await writer.put(ws, 'adm', salonBody(publicSalon, { sessionId: 'sa' }));
      // The deletion paths name the table by hand (channel.service.ts): the same two statements.
      await ds.transaction(async (mgr) => {
        await mgr.delete(SealedStateRecord, { channelId: publicSalon });
      });
      expect(await rows(`kind = 'salon'`)).toEqual([]);
      await ds.transaction(async (mgr) => {
        await mgr.delete(SealedStateRecord, { workspaceId: ws });
      });
      expect(await rows()).toEqual([]);
    });

    it('a re-seal by a present holder clears the bound: the new row carries no stamp', async () => {
      await insertAged({ erasedDaysAgo: 29, kind: 'community' });
      await q(`UPDATE sealed_state_records SET counter = 1 WHERE kind = 'community'`);
      await writer.put(ws, 'adm', body({ counter: 2, sessionId: 'reseal' }));
      await writer.confirm(ws, 'adm', { kind: 'community', sessionId: 'reseal' });
      await q(`UPDATE sealed_state_records SET "updatedAt" = now() - interval '40 days'`);
      expect((await writer.sweepOnce()).erasedMinter).toBe(0);
      expect(await rows()).toEqual([
        expect.objectContaining({ sessionId: 'reseal', status: 'current' }),
      ]);
    });

    it('the sweep drops a pending row older than a week and keeps a fresher one', async () => {
      await insertAged({ status: 'pending', updatedDaysAgo: 8, kind: 'community' });
      await insertAged({ status: 'pending', updatedDaysAgo: 6, kind: 'roles' });
      await insertAged({ status: 'current', updatedDaysAgo: 400, kind: 'community' });
      const out = await writer.sweepOnce();
      expect(out.abandonedPending).toBe(1);
      expect(await rows()).toHaveLength(2);
    });
  });
});
