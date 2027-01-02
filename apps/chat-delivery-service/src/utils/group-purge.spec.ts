/// <reference types="jest" />

import type { EntityManager } from 'typeorm';
import type Redis from 'ioredis';
import {
  GROUP_REDIS_KEY_PREFIXES,
  deleteGroupOwnedRows,
  deleteGroupRedisKeys,
  scanGroupRedisKeyOwners,
  sealedSkipKey,
  tombstoneGroups,
  totalGroupOwnedRows,
} from './group-purge';
import { memoryRedis } from '../testing/memoryRedis';
import { Group } from '../entities/group.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { SeatEviction } from '../entities/seat-eviction.entity';
import { GroupDeparture } from '../entities/group-departure.entity';
import { JoinAskPush } from '../entities/join-ask-push.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';

/**
 * This function is the single definition of "what a group owns", so what is pinned here is the
 * LIST, not the SQL - a mocked manager never runs a query.
 *
 * It is worth pinning because the omission is invisible: prod carried 21 orphaned `mls_group_info`
 * rows out of 69 and 293 of 452 `mls_commit_log` for as long as those two tables were missing from
 * the reaper, and nothing anywhere said so. A table dropped from this list would regress exactly
 * that way, silently, so the test names every one.
 */
describe('deleteGroupOwnedRows', () => {
  /**
   * Every entity a group owns. Deliberately spelled out rather than imported from the module. IN
   * THE ONE DELETE ORDER (`utils/seat-eviction.ts`): the roster row, the queue, the device rows, and
   * the eviction records after them - the order a removal and an eviction take, so a group's end
   * and either of them never wait on each other in a cycle.
   */
  const OWNED = [
    GroupMember,
    QueuedMessage,
    // After the records that reference it, so a group's payloads go with its queue.
    QueuedPayload,
    DeviceGroupMembership,
    MlsCommitLog,
    MlsGroupInfo,
    GroupInvite,
    GroupMembershipInterval,
    SeatEviction,
    JoinAskPush,
    RevokedDeviceGroup,
    SentFrameReceipt,
    UninvitedEntry,
    GroupLastMessage,
    GroupDeparture,
    UserDismissedGroup,
  ];

  const makeManager = (affected = 1) => {
    const asked: unknown[] = [];
    const manager = {
      getRepository: jest.fn((entity: unknown) => {
        asked.push(entity);
        return { delete: jest.fn().mockResolvedValue({ affected }) };
      }),
    } as unknown as EntityManager;
    return { manager, asked };
  };

  it('deletes from every table a group owns, and from no other', async () => {
    const { manager, asked } = makeManager();

    await deleteGroupOwnedRows(manager, ['g1', 'g2']);

    expect(asked).toEqual(OWNED);
  });

  it('reports what each table gave up, so the caller can log evidence', async () => {
    const { manager } = makeManager(3);

    const counts = await deleteGroupOwnedRows(manager, ['g1']);

    expect(counts).toEqual({
      queuedMessages: 3,
      queuedPayloads: 3,
      members: 3,
      deviceMemberships: 3,
      commitLog: 3,
      groupInfo: 3,
      invites: 3,
      membershipIntervals: 3,
      seatEvictions: 3,
      joinAskPushes: 3,
      revokedDeviceGroups: 3,
      sentFrameReceipts: 3,
      uninvitedEntries: 3,
      lastMessages: 3,
      departures: 3,
      dismissals: 3,
    });
    expect(totalGroupOwnedRows(counts)).toBe(48);
  });

  it('spares the per-user dismissal markers when the group row SURVIVES', async () => {
    // `UserDismissedGroup` is not a fact about the group - it is a fact about a PERSON, recording
    // that they asked for a conversation to be gone from all their devices. Its entity says so
    // twice: text rather than a foreign key "so it outlives the group row", and "independent of the
    // group's own lifecycle". Discovery reads it to tell "I dismissed this" from "somebody else
    // deleted it", and only the first may be purged silently - so a soft delete that took the
    // marker with it would show a deleted banner to the one person who had asked for silence.
    //
    // Measured the day this option was added: three delete routes had just been moved onto this
    // list, all three soft, all three dropping the marker.
    const { manager, asked } = makeManager();

    const counts = await deleteGroupOwnedRows(manager, ['g1'], { groupRowSurvives: true });

    expect(asked).toEqual(OWNED.filter((e) => e !== UserDismissedGroup));
    expect(counts.dismissals).toBe(0);
    // Everything else still goes: sparing one table is not softening the sweep.
    expect(counts.queuedMessages).toBe(1);
    expect(counts.groupInfo).toBe(1);
  });

  it('takes them when the group row goes too, because nothing will ever ask again', async () => {
    const { manager, asked } = makeManager();

    const counts = await deleteGroupOwnedRows(manager, ['g1']);

    expect(asked).toContain(UserDismissedGroup);
    expect(counts.dismissals).toBe(1);
  });

  it('touches nothing when there are no groups', async () => {
    const { manager, asked } = makeManager();

    const counts = await deleteGroupOwnedRows(manager, []);

    expect(asked).toEqual([]);
    expect(totalGroupOwnedRows(counts)).toBe(0);
  });

  it('scopes every delete to the given groups', async () => {
    const deletes: unknown[] = [];
    const manager = {
      getRepository: jest.fn(() => ({
        delete: jest.fn((where: unknown) => {
          deletes.push(where);
          return Promise.resolve({ affected: 0 });
        }),
      })),
    } as unknown as EntityManager;

    await deleteGroupOwnedRows(manager, ['g1', 'g2']);

    // An allowlist: fifteen deletes, each carrying the same explicit id set and nothing else.
    expect(deletes).toHaveLength(16);
    for (const where of deletes) {
      expect(Object.keys(where as object)).toEqual(['groupId']);
      expect(JSON.stringify(where)).toContain('g1');
      expect(JSON.stringify(where)).toContain('g2');
    }
  });
});

describe('deleteGroupRedisKeys', () => {
  const makeRedis = () => {
    const calls: string[][] = [];
    const redis = {
      del: jest.fn((...keys: string[]) => {
        calls.push(keys);
        return Promise.resolve(keys.length);
      }),
    } as unknown as Redis;
    return { redis, calls };
  };

  it('deletes the three keys a group owns', async () => {
    const { redis, calls } = makeRedis();

    await deleteGroupRedisKeys(redis, ['g1']);

    expect(calls.flat()).toEqual([
      'history:g1',
      'group:members:g1',
      'pending_welcome:g1',
      'group:parting:g1',
    ]);
  });

  it('does not name the MLS locks, which expire on their own', async () => {
    const { redis, calls } = makeRedis();

    await deleteGroupRedisKeys(redis, ['g1']);

    expect(calls.flat().join(' ')).not.toContain('mls:');
  });

  it('chunks a large reap rather than building one huge argument list', async () => {
    const { redis, calls } = makeRedis();
    const ids = Array.from({ length: 400 }, (_, i) => `g${i}`);

    await deleteGroupRedisKeys(redis, ids);

    expect(calls.flat()).toHaveLength(400 * GROUP_REDIS_KEY_PREFIXES.length);
    for (const chunk of calls) expect(chunk.length).toBeLessThanOrEqual(500);
  });

  it('issues no command at all when there are no groups', async () => {
    const { redis, calls } = makeRedis();

    await deleteGroupRedisKeys(redis, []);

    expect(calls).toEqual([]);
  });
});

describe('the sealed-before-admission skip keys and the group sweep', () => {
  const G = '68227a77-0515-43d7-b7ee-2943bfa78f1f';

  it('a skip key is no group-owned key: scanning finds no owner for it', async () => {
    const mem = memoryRedis();
    await mem.sadd(sealedSkipKey(G, 'dev-1'), 'x');
    await mem.sadd(`history:${G}`, 'x');
    const warn = jest.fn();

    const owners = await scanGroupRedisKeyOwners(mem as unknown as Redis, warn);

    expect([...owners]).toEqual([G]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never yields a non-uuid owner (it would abort the SQL sweep), and says so once with the count', async () => {
    const mem = memoryRedis();
    await mem.sadd(`history:skip:${G}:dev-1`, 'x');
    await mem.sadd('group:members:not-a-group', 'x');
    const warn = jest.fn();

    const owners = await scanGroupRedisKeyOwners(mem as unknown as Redis, warn);

    expect(owners.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('2 Redis key(s)');
  });
});

describe('tombstoneGroups and the group avatar', () => {
  /** A transaction whose group repository holds `sealed` as the ended groups' encrypted pictures. */
  function harness(sealed: Array<{ id: string; imageMediaId: string }>) {
    const updates: Array<Record<string, unknown>> = [];
    const tx = {
      query: jest.fn(async (sql: string) =>
        sql.includes('"imageSealed" = true')
          ? sealed.map((g) => ({ imageMediaId: g.imageMediaId }))
          : []
      ),
      getRepository: (entity: unknown) => ({
        update: jest.fn(async (_where: unknown, patch: Record<string, unknown>) => {
          if (entity === Group) updates.push(patch);
          return { affected: 1 };
        }),
        delete: jest.fn().mockResolvedValue({ affected: 0 }),
      }),
    };
    const manager = {
      transaction: jest.fn(async (work: (m: typeof tx) => Promise<unknown>) => work(tx)),
    } as unknown as EntityManager;
    const redis = {
      scan: jest.fn().mockResolvedValue(['0', []]),
      del: jest.fn(),
    } as unknown as Redis;
    return { updates, manager, redis };
  }

  it('clears the avatar column of an ended group, so the delete queue finds it uncited', async () => {
    const { updates, manager, redis } = harness([]);
    await tombstoneGroups(manager, redis, ['g1']);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toHaveProperty('imageMediaId', null);
    expect(updates[0]).toHaveProperty('imageSealed', false);
    expect(updates[0].deletedAt).toBeInstanceOf(Date);
  });

  it('releases the ENCRYPTED picture of an ended group to the idle clock, after the commit', async () => {
    const realFetch = global.fetch;
    process.env.INTERNAL_SECRET = 'purge-secret';
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ changed: 1 }) };
    }) as never;
    try {
      const { manager, redis } = harness([{ id: 'g1', imageMediaId: 'sealed-pic' }]);
      await tombstoneGroups(manager, redis, ['g1']);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain('media/internal/retention-class');
      expect(calls[0].body).toEqual({ mediaIds: ['sealed-pic'], retentionClass: 'ephemeral' });
    } finally {
      global.fetch = realFetch;
    }
  });
});
