/**
 * A NAMED SEND COSTS ONE CONNECTION, AGAINST A REAL POSTGRESQL.
 *
 * A named send holds its message's session advisory lock on a connection and used to run the send's
 * own queries on a SECOND one, so a burst of sends taking the pool's connections for their locks left
 * none for their work: every lock holder waited on a connection no other holder would give back. A
 * gate (`NamedSendGate`, a third of the pool, then 503 `send_busy`) bounded it. The send now runs on
 * the lock's own connection, so the bound is structural: this suite runs MORE concurrent named sends
 * than the named sends' pool has connections (a pool of 3, twelve sends) and every one finishes, deterministically
 * - no timer in the code under test, the pool's own acquire timeout is only the test's tripwire so a
 * regression fails loudly instead of hanging.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, like every chat-delivery integration spec:
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- named-send-pool
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type Redis from 'ioredis';
import { MessagingService } from './messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { GroupEnding } from '../entities/group-ending.entity';
import { EndedFeedCursor } from '../entities/ended-feed-cursor.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { DeviceSignatureKey } from '../entities/device-signature-key.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { DeviceRoutesOwed } from '../entities/device-routes-owed.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const GROUP = '00000000-0000-4000-8000-0000000000a1';
const SENDER = { userId: 'sender', deviceId: 'dev-s' };
const PEER = { userId: 'peer', deviceId: 'dev-p' };
/** The named sends' pool: fewer connections than concurrent sends, the whole point. */
const POOL = 3;
/** The main pool, which a burst of sends must never take. */
const MAIN_POOL = 4;
const SENDS = 12;

maybe('a named send runs on its lock connection alone (PostgreSQL)', () => {
  const schema = `nsend_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  /** The named sends' own data source (a pool of {@link POOL}), as the module wires it. */
  let sendDs: DataSource;
  let service: MessagingService;
  const sets = new Map<string, Set<string>>();
  const setOf = (key: string): Set<string> => {
    let set = sets.get(key);
    if (!set) sets.set(key, (set = new Set()));
    return set;
  };
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** The pipeline the history append uses: every command answers, nothing is stored. */
  const pipeline = () => {
    const chain: Record<string, unknown> = {};
    for (const cmd of ['xadd', 'xtrim', 'expire']) chain[cmd] = () => chain;
    chain.exec = async () => [
      [null, '1-0'],
      [null, 0],
      [null, 1],
    ];
    return chain;
  };
  const redis = {
    smembers: async (key: string) => [...setOf(key)],
    sadd: async (key: string, ...members: string[]) => {
      members.forEach((m) => setOf(key).add(m));
      return members.length;
    },
    smismember: async (_key: string, ...members: string[]) => members.map(() => 1),
    // Nobody is online: every copy is queued and left to a push the service finds no token for.
    exists: async () => 0,
    hdel: async () => 0,
    publish: async () => 0,
    pipeline,
    set: async () => 'OK',
    eval: async () => 1,
    incr: async () => 1,
    expire: async () => 1,
  };

  /** The most send-pool connections busy at once, and every checkout of the send pool. */
  let peakBusy = 0;
  let acquired = 0;
  /** Every checkout of the MAIN pool. */
  let mainAcquired = 0;

  const send = (messageId: string) =>
    service.sendMessage(
      {
        groupId: GROUP,
        senderId: SENDER.userId,
        senderDeviceId: SENDER.deviceId,
        proto: Buffer.from(`ciphertext-${messageId}`).toString('base64'),
        messageId,
        durable: true,
        silent: false,
      },
      SENDER.userId
    );
  const count = async (sql: string, params: unknown[] = []): Promise<number> => {
    const [row]: { n: string }[] = await q(sql, params);
    return Number(row.n);
  };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    const entities = [
      QueuedMessage,
      QueuedPayload,
      KeyPackage,
      OneTimeKeyPackage,
      GroupMember,
      Group,
      DeviceGroupMembership,
      PushToken,
      RevokedDevice,
      MlsCommitLog,
      MlsGroupInfo,
      GroupInvite,
      GroupMembershipInterval,
      GroupEnding,
      EndedFeedCursor,
      // The rest of what an account erasure deletes, for `deleteUserData` run whole.
      PinVerifier,
      DeviceSignatureKey,
      NotificationPreference,
      UserDismissedGroup,
      // The key groups a revoked device held (migration 041), which an erasure deletes too.
      RevokedDeviceGroup,
      DeviceRoutesOwed,
      // One row per named application frame (migration 048): the send route records it, and an erasure deletes it.
      SentFrameReceipt,
      // The uninvited-entry count (migration 053): an erasure deletes the account's rows.
      UninvitedEntry,
      // The newest visible frame's time (migration 057), swept with a group.
      GroupLastMessage,
    ];
    const source = (max: number) =>
      new DataSource({
        type: 'postgres',
        url: URL,
        entities,
        synchronize: false,
        uuidExtension: 'pgcrypto',
        installExtensions: false,
        extra: {
          options: `-c search_path=${schema}`,
          application_name: schema,
          // The acquire timeout is a TRIPWIRE only: with the send on one connection nothing waits on it.
          max,
          connectionTimeoutMillis: 15_000,
        },
      });
    ds = source(MAIN_POOL);
    sendDs = source(POOL);
    await ds.initialize();
    await ds.synchronize();
    await sendDs.initialize();
    const pool = (sendDs.driver as unknown as { master: import('pg').Pool }).master;
    (ds.driver as unknown as { master: import('pg').Pool }).master.on('acquire', () => {
      mainAcquired++;
    });
    pool.on('acquire', () => {
      acquired++;
      peakBusy = Math.max(peakBusy, pool.totalCount - pool.idleCount);
    });
    service = new MessagingService(
      ds.getRepository(QueuedMessage),
      ds.getRepository(GroupMember),
      ds.getRepository(Group),
      ds.getRepository(KeyPackage),
      ds.getRepository(DeviceGroupMembership),
      ds.getRepository(PushToken),
      ds.getRepository(MlsCommitLog),
      ds.getRepository(MlsGroupInfo),
      ds.getRepository(RevokedDevice),
      redis as unknown as Redis,
      undefined,
      sendDs
    );
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [GROUP]);
    for (const who of [SENDER, PEER]) {
      await q(
        `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status)
         VALUES ($1, $2, $3, 'active')`,
        [who.userId, who.deviceId, GROUP]
      );
      await q(
        `INSERT INTO key_package ("userId", "deviceId", "keyPackage") VALUES ($1, $2, 'kp')`,
        [who.userId, who.deviceId]
      );
    }
  });

  beforeEach(async () => {
    await q(`DELETE FROM queued_message`);
    await q(`DELETE FROM dm_sent_frame_receipt`);
    peakBusy = 0;
    acquired = 0;
    mainAcquired = 0;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (sendDs?.isInitialized) await sendDs.destroy();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('twelve concurrent named sends through a pool of three all finish, none refused', async () => {
    const ids = Array.from({ length: SENDS }, () => randomUUID());

    const results = await Promise.all(ids.map((id) => send(id)));

    expect(SENDS).toBeGreaterThan(POOL);
    for (const r of results) expect(r).toMatchObject({ status: 'processed', queued: 1 });
    // ONE CHECKOUT PER SEND, exactly: the lock's connection runs the whole send, and nothing else of
    // it touches the named sends' pool.
    expect(acquired).toBe(SENDS);
    // Nothing of a send reaches the main pool but the detached push read of an offline recipient (at
    // most one per send): a send that fell back to the pool's repositories would take several each.
    expect(mainAcquired).toBeLessThanOrEqual(SENDS);
    expect(peakBusy).toBeLessThanOrEqual(POOL);
    // Every message has its one queued copy for the peer and a SETTLED receipt: each send ran every
    // step, on the connection that held its lock.
    expect(
      await count(`SELECT count(*) AS n FROM queued_message WHERE "groupId" = $1`, [GROUP])
    ).toBe(SENDS);
    expect(
      await count(`SELECT count(*) AS n FROM dm_sent_frame_receipt WHERE "settled" = true`)
    ).toBe(SENDS);
    // And no advisory lock outlives its send: a lock left on a pooled connection would refuse the
    // next send of that id as in flight for ever.
    expect(
      await count(
        `SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid IN
           (SELECT pid FROM pg_stat_activity WHERE application_name = $1)`,
        [schema]
      )
    ).toBe(0);
    // Report what a flush of this size cost the pool (read in the test output when run by hand).
    process.stdout.write(
      `named-send flush: sends=${SENDS} pool=${POOL} sendPoolCheckouts=${acquired} peakBusy=${peakBusy}\n`
    );
  }, 60_000);

  it('a burst of named sends beyond their pool delays no unrelated main-pool query', async () => {
    // Every connection of the named sends' pool is held by the test, so each send must wait for one.
    const held = await Promise.all(
      Array.from({ length: POOL }, async () => {
        const runner = sendDs.createQueryRunner();
        await runner.connect();
        return runner;
      })
    );
    const sendPool = (sendDs.driver as unknown as { master: import('pg').Pool }).master;
    const mainPool = (ds.driver as unknown as { master: import('pg').Pool }).master;
    const burst = Array.from({ length: SENDS }, () => send(randomUUID()));
    const done = Promise.allSettled(burst);
    let settled = false;
    void done.then(() => (settled = true));
    try {
      // The sends are PARKED on the send pool: read from the pool itself, no sleep.
      for (let i = 0; i < 200 && sendPool.waitingCount < SENDS; i++)
        await new Promise((r) => setImmediate(r));
      expect(sendPool.waitingCount).toBe(SENDS);

      // An unrelated route's reads, on the main pool, answer while the whole burst waits.
      const started = Date.now();
      for (let i = 0; i < 20; i++) {
        await expect(ds.getRepository(Group).find({ where: { id: GROUP } })).resolves.toHaveLength(
          1
        );
      }
      const elapsed = Date.now() - started;
      expect(settled).toBe(false);
      expect(mainPool.waitingCount).toBe(0);
      process.stdout.write(
        `isolation: ${SENDS} sends parked on the send pool (waiting=${sendPool.waitingCount}), 20 main-pool reads answered in ${elapsed} ms, main waiting=${mainPool.waitingCount}\n`
      );
    } finally {
      for (const runner of held) await runner.release();
    }
    // Freed, the burst completes: nothing was refused, nothing lost.
    const results = await done;
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      await count(`SELECT count(*) AS n FROM queued_message WHERE "groupId" = $1`, [GROUP])
    ).toBe(SENDS);
  }, 60_000);

  it('several sends of ONE messageId at once store it once, whatever the pool', async () => {
    const id = randomUUID();

    const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => send(id)));

    const answered = outcomes.filter(
      (o): o is PromiseFulfilledResult<Awaited<ReturnType<typeof send>>> => o.status === 'fulfilled'
    );
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    // Exactly one send did the work; the others met its lock (503 send_in_flight, the sender retries)
    // or its committed receipt (answered as a repeat with the first copy's instant).
    expect(answered.filter((o) => o.value.queued === 1)).toHaveLength(1);
    for (const o of refused) {
      expect(o.reason).toMatchObject({ response: { error: 'send_in_flight' } });
    }
    expect(
      await count(`SELECT count(*) AS n FROM queued_message WHERE "groupId" = $1`, [GROUP])
    ).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM dm_sent_frame_receipt`)).toBe(1);

    // The retry of a refused one finds the settled receipt and is answered alone.
    await expect(send(id)).resolves.toMatchObject({ status: 'processed', queued: 0 });
    expect(
      await count(`SELECT count(*) AS n FROM queued_message WHERE "groupId" = $1`, [GROUP])
    ).toBe(1);
  }, 60_000);

  it('a mixed burst - repeats and distinct messages - beyond the pool finishes, and every message is stored once', async () => {
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const burst = [...ids, ...ids, ...ids].map((id) =>
      send(id).then(
        () => 'ok',
        () => 'refused'
      )
    );

    const settled = await Promise.all(burst);

    expect(settled.length).toBeGreaterThan(POOL);
    // Retry what was refused in flight: after the burst the answer is always the stored message.
    for (const id of ids) await send(id);
    expect(
      await count(`SELECT count(*) AS n FROM queued_message WHERE "groupId" = $1`, [GROUP])
    ).toBe(ids.length);
    expect(
      await count(`SELECT count(*) AS n FROM dm_sent_frame_receipt WHERE "settled" = true`)
    ).toBe(ids.length);
  }, 60_000);
});
