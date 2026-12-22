import { Repository } from 'typeorm';
import { ChannelService, UNREAD_TRACKED_SINCE_MS, cleanMentionIds } from './channel.service';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';

/**
 * The durable unread count of a salon (2026-10-08). The client's own tally lives in memory and
 * dies with a reload; the server holds the reader's mark and the rows. What is worth protecting
 * here is WHICH salons are asked about - a private salon the caller is not in must never be
 * counted, or the count would leak that it has traffic - and the shape the client merges.
 *
 * The comparison itself (silent, own, mark, membership floor) is SQL and is measured against the
 * real database by `tools/cross-client-harness/unread-communities.mjs`, not mocked here.
 */
describe('ChannelService - unread counts', () => {
  const ME = 'me';
  const member = { id: 'm1', workspaceId: 'ws', userId: ME, roleIds: [], readMarks: {} };

  function makeService(
    channels: object[],
    rows: { channelId: string; n: string }[],
    members: object[] = [member],
    lastRows: { channelId: string; at: string; messageId?: string; tipId?: string }[] = []
  ) {
    const memberRepo = { find: jest.fn().mockResolvedValue(members) };
    const channelRepo = {
      find: jest.fn().mockResolvedValue(channels),
      findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
        return (channels as { id: string }[]).find((c) => c.id === where.id) ?? null;
      }),
    };
    // The first query is the count, the second the newest row's time per salon.
    const messageRepo = {
      query: jest.fn().mockResolvedValueOnce(rows).mockResolvedValue(lastRows),
    };
    const noop = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    const service = new ChannelService(
      noop as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      noop as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      messageRepo as unknown as Repository<ChannelMessage>,
      noop as unknown as Repository<WorkspaceInvite>,
      {} as unknown as RedisService
    );
    return { service, messageRepo, channelRepo, memberRepo };
  }

  it('asks only about the salons the caller may read, and maps the rows by channel id', async () => {
    const channels = [
      { id: 'open', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'mine', workspaceId: 'ws', isPrivate: true, allowedUsers: [ME] },
      { id: 'closed', workspaceId: 'ws', isPrivate: true, allowedUsers: ['someone'] },
    ];
    const { service, messageRepo } = makeService(
      channels,
      [
        { channelId: 'open', n: '3' },
        { channelId: 'mine', n: '1' },
      ],
      [member],
      [
        { channelId: 'open', at: '1790000000000' },
        { channelId: 'mine', at: '1790000000001' },
      ]
    );

    const answer = await service.listUnreadCounts(ME);

    expect(answer.counts).toEqual({ open: 3, mine: 1 });
    const [, params] = messageRepo.query.mock.calls[0] as [string, unknown[]];
    expect(params[0]).toBe(ME);
    expect(params[1]).toEqual(['open', 'mine']);
    expect(params[2]).toBe(UNREAD_TRACKED_SINCE_MS);
    // The newest-row query names the same readable ids only, and `lastAt` has no key for `closed`.
    const [, lastParams] = messageRepo.query.mock.calls[1] as [string, unknown[]];
    expect(lastParams[1]).toEqual(['open', 'mine']);
    expect(answer.lastAt).toEqual({ open: 1790000000000, mine: 1790000000001 });
    expect(answer.lastAt).not.toHaveProperty('closed');
    expect(answer.asOf).toBeGreaterThan(UNREAD_TRACKED_SINCE_MS);
  });

  // "Marquer tout comme lu" raises `clearedMarks`, never the read mark (the receipt others see), so
  // the count must skip what the member cleared as well as what they read.
  it('counts from the later of the read mark and the cleared mark', async () => {
    const { service, messageRepo } = makeService(
      [{ id: 'open', workspaceId: 'ws', isPrivate: false, allowedUsers: [] }],
      []
    );
    await service.listUnreadCounts(ME);
    const [sql] = messageRepo.query.mock.calls[0] as [string];
    expect(sql).toMatch(
      /GREATEST\(\s*COALESCE\(\(cm\."readMarks" ->> ch\.id::text\)::bigint, 0\),\s*COALESCE\(\(cm\."clearedMarks" ->> ch\.id::text\)::bigint, 0\),/
    );
  });

  // 2026-10-18: a salon the member set to `none` shows no badge. Told to the client too, so its
  // live tally stays quiet for the salon instead of re-raising what the server left out.
  it('leaves a muted salon out of the count and names it in `muted`', async () => {
    const channels = [
      { id: 'loud', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'quiet', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'mentions', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
    ];
    const { service, messageRepo } = makeService(
      channels,
      [{ channelId: 'loud', n: '2' }],
      [{ ...member, notifLevels: { quiet: 'none', mentions: 'mentions' } }]
    );

    const answer = await service.listUnreadCounts(ME);

    const [, params] = messageRepo.query.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toEqual(['loud', 'mentions']);
    expect(answer.muted).toEqual(['quiet']);
    expect(answer.counts).toEqual({ loud: 2 });
  });

  it('asks nothing when every readable salon is muted', async () => {
    const { service, messageRepo } = makeService(
      [{ id: 'quiet', workspaceId: 'ws', isPrivate: false, allowedUsers: [] }],
      [],
      [{ ...member, notifLevels: { quiet: 'none' } }]
    );

    const answer = await service.listUnreadCounts(ME);

    expect(messageRepo.query).not.toHaveBeenCalled();
    expect(answer.counts).toEqual({});
    expect(answer.muted).toEqual(['quiet']);
  });

  it('still excludes silent rows (membership notices are sent silent) in the SQL', async () => {
    const { service, messageRepo } = makeService(
      [{ id: 'open', workspaceId: 'ws', isPrivate: false, allowedUsers: [] }],
      []
    );
    await service.listUnreadCounts(ME);
    const [sql] = messageRepo.query.mock.calls[0] as [string];
    expect(sql).toMatch(/m\.silent = false/);
  });

  // 2026-12-05: the home card orders salons by their newest visible row, which the device does not hold.
  // 2026-12-08: an edit is a silent row the server cannot recognise, so a visible row followed by ANY
  // silent row is not proven current: its pre-edit copy on a device must not be drawn.
  it('names no `lastId` for a salon whose newest row of any kind is not its newest visible row', async () => {
    const { service } = makeService(
      [{ id: 'busy', workspaceId: 'ws', isPrivate: false, allowedUsers: [] }],
      [],
      [member],
      [{ channelId: 'busy', at: '1790000000000', messageId: 'msg-9', tipId: 'edit-10' }]
    );

    const answer = await service.listUnreadCounts(ME);

    expect(answer.lastAt).toEqual({ busy: 1790000000000 });
    expect(answer.lastId).toEqual({});
  });

  it('names the newest visible row time of each countable salon in `lastAt`, never a muted one', async () => {
    const channels = [
      { id: 'busy', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'quiet', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
    ];
    const { service, messageRepo } = makeService(
      channels,
      [],
      [{ ...member, notifLevels: { quiet: 'none' } }],
      [{ channelId: 'busy', at: '1790000000000', messageId: 'msg-9', tipId: 'msg-9' }]
    );

    const answer = await service.listUnreadCounts(ME);

    expect(answer.lastAt).toEqual({ busy: 1790000000000 });
    // The id of that row rides with its time, so a client can prove a stored copy is current.
    expect(answer.lastId).toEqual({ busy: 'msg-9' });
    const [sql, params] = messageRepo.query.mock.calls[1] as [string, unknown[]];
    expect(params[1]).toEqual(['busy']);
    expect(sql).toMatch(/m\.silent = false/);
    expect(sql).toMatch(/LIMIT 1/);
    expect(sql).toMatch(/ORDER BY m."createdAt" DESC, m.id DESC/);
    // The newest row of ANY kind is probed too, to tell whether a silent row follows the visible one.
    expect(sql).toMatch(/AS "tipId"/);
    // The caller's membership is joined again, so the ids alone never decide who may be named.
    expect(sql).toMatch(/WHERE cm\."userId" = \$1/);
    expect(params[0]).toBe(ME);
  });

  it('answers empty, without a query, for a caller in no community', async () => {
    const { service, messageRepo } = makeService([], [], []);
    await expect(service.listUnreadCounts(ME)).resolves.toMatchObject({ counts: {} });
    expect(messageRepo.query).not.toHaveBeenCalled();
  });
  // 2026-12-08: a salon at `mentions` counts only the rows naming the member, read from the
  // `channel_unread_mentions` table (migration 203) - never from a list on the message. The SQL itself
  // runs in channel-unread-mentions.integration.spec.ts.
  it('names the salons at `mentions` and hands them to the count', async () => {
    const channels = [
      { id: 'loud', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'pings', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'quiet', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
    ];
    const { service, messageRepo } = makeService(
      channels,
      [],
      [{ ...member, notifLevels: { pings: 'mentions', quiet: 'none' } }]
    );

    const answer = await service.listUnreadCounts(ME);

    const [sql, params] = messageRepo.query.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toEqual(['loud', 'pings']);
    expect(params[3]).toEqual(['pings']);
    expect(answer.mentionsOnly).toEqual(['pings']);
    // The row must have an entry for the member, or call everyone vouched; a row without the
    // 'mentionsTracked' flag predates the table and is counted.
    expect(sql).toMatch(/NOT \(ch\.id = ANY\(\$4::uuid\[\]\)\)/);
    expect(sql).toMatch(/NOT \(m\.metadata \? 'mentionsTracked'\)/);
    expect(sql).toMatch(
      /FROM channel_unread_mentions n\s+WHERE n\."messageId" = m\.id AND n\."userId" = \$1/
    );
    // The list itself is never read from the message.
    expect(sql).not.toMatch(/metadata -> 'mentions'/);
    expect(sql).toMatch(/m\.metadata ->> 'mentionsEveryone' = 'true'/);
  });

  // THE SEND'S LOCK ORDER AND FRESH READ (review of 2026-12-08): the salon row is share-locked FIRST
  // (the row an access edit locks first), the members after it in id order, and readability is
  // judged on the FRESH row, never on the copy loaded before the transaction.
  describe('namedReaders', () => {
    type Probe = (
      tx: unknown,
      channel: object,
      senderId: string,
      input: { mentionedUserIds?: unknown[] }
    ) => Promise<string[]>;

    function run(fresh: object | null, memberRows: { userId: string }[]) {
      const order: string[] = [];
      const tx = {
        getRepository: () => ({
          findOne: jest.fn(async (opts: { lock?: { mode: string } }) => {
            order.push(`channel:${opts.lock?.mode}`);
            return fresh;
          }),
        }),
        query: jest.fn(async (sql: string) => {
          order.push(`members:${/ORDER BY id FOR SHARE/.test(sql) ? 'ordered-share' : 'other'}`);
          return memberRows;
        }),
      };
      const { service } = makeService([], []);
      const call = (service as unknown as { namedReaders: Probe }).namedReaders.bind(service);
      const stale = { id: 'c1', workspaceId: 'ws', isPrivate: true, allowedUsers: ['a', 'b'] };
      return { order, result: call(tx, stale, 'sender', { mentionedUserIds: ['a', 'b'] }) };
    }

    it('locks the salon row before the members, in id order', async () => {
      const { order, result } = run(
        { id: 'c1', workspaceId: 'ws', isPrivate: true, allowedUsers: ['a', 'b'] },
        [{ userId: 'a' }, { userId: 'b' }]
      );
      await expect(result).resolves.toEqual(['a', 'b']);
      expect(order).toEqual(['channel:pessimistic_read', 'members:ordered-share']);
    });

    it('drops a name the FRESH row no longer allows, whatever the stale copy says', async () => {
      const { result } = run(
        { id: 'c1', workspaceId: 'ws', isPrivate: true, allowedUsers: ['a'] },
        [{ userId: 'a' }, { userId: 'b' }]
      );
      await expect(result).resolves.toEqual(['a']);
    });

    it('records nobody when the salon is gone', async () => {
      const { result } = run(null, [{ userId: 'a' }]);
      await expect(result).resolves.toEqual([]);
    });
  });

  it('cleans the sender mention list: lowercased, de-duplicated and bounded', () => {
    expect(cleanMentionIds(undefined)).toEqual([]);
    expect(cleanMentionIds([' AbC ', 'abc', '', 7, 'def'])).toEqual(['abc', 'def']);
    const many = Array.from({ length: 900 }, (_, i) => `u${i}`);
    expect(cleanMentionIds(many)).toHaveLength(500);
  });

  // 2026-12-22: the live frame that raises a re-read names the salon, and the client asks for that
  // salon alone (GET /api/channels/:id/unread-count). Same rules, same shape, one salon.
  describe('one salon (listUnreadCounts with a channel id)', () => {
    const channels = [
      { id: 'open', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'other', workspaceId: 'ws', isPrivate: false, allowedUsers: [] },
      { id: 'closed', workspaceId: 'ws', isPrivate: true, allowedUsers: ['someone'] },
    ];

    it('counts only the named salon, never the whole batch', async () => {
      const { service, messageRepo, channelRepo } = makeService(
        channels,
        [{ channelId: 'open', n: '4' }],
        [member],
        [{ channelId: 'open', at: '1790000000000' }]
      );
      const answer = await service.listUnreadCounts(ME, 'open');
      expect(answer.counts).toEqual({ open: 4 });
      const [, params] = messageRepo.query.mock.calls[0] as [string, unknown[]];
      expect(params[1]).toEqual(['open']);
      const [, lastParams] = messageRepo.query.mock.calls[1] as [string, unknown[]];
      expect(lastParams[1]).toEqual(['open']);
      // The community's salon list is never loaded: one row by id.
      expect(channelRepo.find).not.toHaveBeenCalled();
    });

    it('carries the level of that salon in the same answer shape', async () => {
      const { service } = makeService(
        channels,
        [],
        [{ ...member, notifLevels: { open: 'none', other: 'mentions' } }]
      );
      expect((await service.listUnreadCounts(ME, 'open')).muted).toEqual(['open']);
      expect((await service.listUnreadCounts(ME, 'other')).mentionsOnly).toEqual(['other']);
    });

    it('answers a non-member exactly as the batch would: nothing, and no count query', async () => {
      const { service, messageRepo, memberRepo } = makeService(channels, [], []);
      const answer = await service.listUnreadCounts(ME, 'open');
      expect(answer).toMatchObject({ counts: {}, muted: [], lastAt: {}, lastId: {} });
      expect(memberRepo.find).toHaveBeenCalledWith({ where: { userId: ME, workspaceId: 'ws' } });
      expect(messageRepo.query).not.toHaveBeenCalled();
    });

    it('answers a private salon the caller may not read with nothing, never its traffic', async () => {
      const { service, messageRepo } = makeService(channels, [{ channelId: 'closed', n: '9' }]);
      const answer = await service.listUnreadCounts(ME, 'closed');
      expect(answer.counts).toEqual({});
      expect(messageRepo.query).not.toHaveBeenCalled();
    });

    it('answers an unknown salon with nothing', async () => {
      const { service, messageRepo } = makeService(channels, []);
      await expect(service.listUnreadCounts(ME, 'nope')).resolves.toMatchObject({ counts: {} });
      expect(messageRepo.query).not.toHaveBeenCalled();
    });
  });
});
