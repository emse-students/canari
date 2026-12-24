import { Channel } from './entities/channel.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';

/** How a departure ended, keyed `groupId:userId:departure`, as `distribution_departures` holds it. */
export type DecidedDepartures = Map<string, 'departed' | 'cancelled'>;

/**
 * A fake of the manager `ChannelService.departDistributionGroups` and `decideDistributionDeparture`
 * run on - `memberRepo.manager` in the specs.
 *
 * WIRING, NOT THE RACE. Its job is to let the unit specs run the roster write: the transaction hands
 * its callback a manager whose `getRepository` returns the spec's own channel, member and role fakes, so
 * the write lands where the spec's assertions read. `distribution_departures` is the map `decided`,
 * keeping only its primary key's rule (the first writer of a `groupId:userId:departure` wins) so the
 * error path's steps can be pinned. The concurrency itself is proven on PostgreSQL, in
 * `distribution-departure.integration.spec.ts`.
 */
export function fakeDepartureManager(
  repos: () => {
    channelRepo: unknown;
    memberRepo: unknown;
    roleRepo: unknown;
    /** Given, the invite links an erasure deletes when it closes a community it is the last of. */
    inviteRepo?: unknown;
  }
): {
  query: jest.Mock;
  transaction: jest.Mock;
  decided: DecidedDepartures;
  /** Every community removal lock taken, in order. */
  locks: string[];
  /** Every unread floor a grant raised (`floorUnreadAtGrant`), in order: the salon and its members. */
  floors: { channelId: string; memberIds: string[] }[];
  /** Every closure of pending nickname reports, in order (`userId` null: the whole community). */
  nicknameClosures: { workspaceId: string; userId: string | null }[];
  /** Every deletion of a leaver's unread-mention entries, in order (`channel_unread_mentions`). */
  mentionDrops: { params: unknown[] }[];
  /**
   * The salon row the group retirement locks and reads (`SELECT ... FOR UPDATE`) and clears. With
   * `exclusive`, every transaction runs one at a time, as the one salon row lock makes them.
   */
  retirement: {
    row: { isPrivate: boolean; distributionGroupId: string | null };
    exclusive: boolean;
  };
} {
  const decided: DecidedDepartures = new Map();
  const locks: string[] = [];
  const floors: { channelId: string; memberIds: string[] }[] = [];
  const nicknameClosures: { workspaceId: string; userId: string | null }[] = [];
  const mentionDrops: { params: unknown[] }[] = [];
  const retirement = {
    row: { isPrivate: false, distributionGroupId: 'g-chan' as string | null },
    exclusive: false,
  };
  let tail: Promise<unknown> = Promise.resolve();
  const keyOf = (params: unknown[]) => params.slice(0, 3).map(String).join(':');
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const key = keyOf(params);
    if (sql.includes('INSERT INTO distribution_departures')) {
      if (decided.has(key)) return [];
      decided.set(key, sql.includes("'departed'") ? 'departed' : 'cancelled');
      return [{ departure: params[2] }];
    }
    if (sql.includes('pg_advisory_xact_lock')) {
      locks.push(`community_removal:${String(params[0])}`);
      return [];
    }
    if (sql.includes('DELETE FROM distribution_departures')) {
      const groups = params[0] as string[];
      for (const k of decided.keys()) {
        if (groups.includes(k.split(':')[0])) decided.delete(k);
      }
      return [];
    }
    if (sql.includes('SELECT "outcome" FROM distribution_departures')) {
      const outcome = decided.get(key);
      return outcome ? [{ outcome }] : [];
    }
    if (sql.includes('UPDATE channel_members') && sql.includes('"clearedMarks"')) {
      floors.push({ channelId: String(params[0]), memberIds: [...(params[1] as string[])] });
      return [];
    }
    if (sql.includes('UPDATE content_reports') && sql.includes("'nickname'")) {
      // The nickname reports of the members about to go are closed in the deleting transaction
      // (`closeNicknameReportsOfLeaving`); its effect is proved on PostgreSQL.
      nicknameClosures.push({
        workspaceId: String(params[0]),
        userId: (params[1] as string) ?? null,
      });
      return [];
    }
    if (sql.includes('FROM channels WHERE id = $1 FOR UPDATE')) {
      return [{ ...retirement.row }];
    }
    if (sql.includes('UPDATE channels SET "distributionGroupId" = NULL')) {
      retirement.row.distributionGroupId = null;
      return [];
    }
    if (sql.includes('DELETE FROM channel_unread_mentions')) {
      // The leaver's mention entries (migration 203) go in the departure's transaction; the effect
      // is proved on PostgreSQL (channel-unread-mentions.integration.spec.ts).
      mentionDrops.push({ params });
      return [];
    }
    throw new Error(`fakeDepartureManager: unexpected query ${sql}`);
  });
  const getRepository = (entity: unknown) => {
    if (entity === Channel) return repos().channelRepo;
    if (entity === ChannelMember) return repos().memberRepo;
    // The removal bound reads the roles it compares through the transaction, row-locked.
    if (entity === ChannelRole) return repos().roleRepo;
    const { inviteRepo } = repos();
    if (entity === WorkspaceInvite && inviteRepo) return inviteRepo;
    throw new Error(`fakeDepartureManager: no repository for ${String(entity)}`);
  };
  // A callback that throws rolls back what it recorded, as the real transaction does.
  const run = async (cb: (m: unknown) => Promise<unknown>) => {
    const before = new Map(decided);
    const floorsBefore = floors.length;
    try {
      return await cb({ query, getRepository });
    } catch (e) {
      decided.clear();
      before.forEach((outcome, key) => decided.set(key, outcome));
      floors.length = floorsBefore;
      throw e;
    }
  };
  const transaction = jest.fn((cb: (m: unknown) => Promise<unknown>) => {
    if (!retirement.exclusive) return run(cb);
    const turn = tail.then(() => run(cb));
    tail = turn.catch(() => undefined);
    return turn;
  });
  return { query, transaction, decided, locks, floors, nicknameClosures, mentionDrops, retirement };
}
