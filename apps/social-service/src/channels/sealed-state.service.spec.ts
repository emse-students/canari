import { ForbiddenException, Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { SealedStateService } from './sealed-state.service';
import type { SealedStateRecord } from './entities/sealed-state-record.entity';
import type { Channel } from './entities/channel.entity';
import type { ChannelMember } from './entities/channel-member.entity';
import type { ChannelRole } from './entities/channel-role.entity';
import { CHANNEL_PERMISSIONS } from './permissions';

/**
 * WHAT A MEMBER IS SERVED OF THE SEALED STATE (sealed-names, slice E1a).
 *
 * Each record is served under the rule of the plaintext it mirrors: a community's and its roles'
 * records to every member, a salon's to whoever `channelIsReadableBy` lets read the salon - the
 * same pure function the salon list uses. Only `current` rows are served, and the retention
 * sweep's live list answers the session of a current record the caller may read.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const PUBLIC_SALON = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';
const PRIVATE_SALON = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

function record(over: Partial<SealedStateRecord>): SealedStateRecord {
  return {
    id: 'r',
    kind: 'community',
    workspaceId: WS,
    channelId: null,
    counter: '3',
    sessionId: 's-community',
    minterUserId: 'carol',
    basedOnPlainRev: '1',
    originHint: 'authored',
    nonce: Buffer.from('nonce'),
    ciphertext: Buffer.from('cipher'),
    signature: Buffer.from('sig'),
    status: 'current',
    updatedAt: new Date('2026-12-16T10:00:00Z'),
    ...over,
  } as SealedStateRecord;
}

const ROWS: SealedStateRecord[] = [
  record({}),
  record({ id: 'roles', kind: 'roles', sessionId: 's-roles' }),
  record({ id: 'pub', kind: 'salon', channelId: PUBLIC_SALON, sessionId: 's-pub' }),
  record({ id: 'priv', kind: 'salon', channelId: PRIVATE_SALON, sessionId: 's-priv' }),
];

const SALONS = [
  { id: PUBLIC_SALON, isPrivate: false, allowedUsers: [] },
  { id: PRIVATE_SALON, isPrivate: true, allowedUsers: ['insider'] },
] as unknown as Channel[];

function makeService(isMember = true) {
  const records = {
    // `In([...])` reaches the mock as a FindOperator; its list is `value`.
    find: jest.fn((opts: { where: { status?: string; sessionId?: { value: string[] } } }) =>
      Promise.resolve(
        ROWS.filter(
          (r) =>
            r.status === opts.where.status &&
            (!opts.where.sessionId || opts.where.sessionId.value.includes(r.sessionId))
        )
      )
    ),
  };
  const members = {
    findOne: jest.fn(() => Promise.resolve(isMember ? { workspaceId: WS } : null)),
    // 'boss' holds the manager role of the community; everyone else holds none.
    find: jest.fn((opts?: { where?: { userId?: string } }) =>
      Promise.resolve([
        {
          workspaceId: WS,
          userId: opts?.where?.userId,
          roleIds: opts?.where?.userId === 'boss' ? ['admin'] : [],
        },
      ])
    ),
  };
  const roles = {
    find: jest.fn(() =>
      Promise.resolve([
        { id: 'admin', workspaceId: WS, permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE] },
        { id: 'plain', workspaceId: WS, permissions: [] },
      ])
    ),
  };
  const channels = { find: jest.fn(() => Promise.resolve(SALONS)) };
  const service = new SealedStateService(
    records as unknown as Repository<SealedStateRecord>,
    members as unknown as Repository<ChannelMember>,
    channels as unknown as Repository<Channel>,
    roles as unknown as Repository<ChannelRole>
  );
  return { service, records, members };
}

describe('SealedStateService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('serves a community member the community, the roles and the salons it may read', async () => {
    const { service } = makeService();

    const served = await service.listForUser(WS, 'Outsider-of-the-private-salon ');

    expect(served.map((r) => r.id).sort()).toEqual(['pub', 'r', 'roles']);
  });

  it("serves a private salon's record to a member of its roster, and to nobody else", async () => {
    const { service } = makeService();

    const insider = await service.listForUser(WS, 'insider');

    expect(insider.map((r) => r.id)).toContain('priv');
    // MUTATION: dropping the readability filter serves 'priv' to the outsider too.
    const outsider = await service.listForUser(WS, 'someone');
    expect(outsider.map((r) => r.id)).not.toContain('priv');
  });

  it("serves a private salon's record to an UNJOINED community manager, as the salon list shows them its name", async () => {
    const { service } = makeService();

    // MUTATION: serving by readability alone (dropping the manager clause) loses the name the owner
    // refused to lose (2026-12-16).
    const boss = await service.listForUser(WS, 'boss');
    expect(boss.map((r) => r.id)).toContain('priv');
    const live = await service.liveStateSessions('boss', ['s-priv']);
    expect(live).toEqual(['s-priv']);
  });

  it('refuses a caller who is not a member of the community', async () => {
    const { service } = makeService(false);
    await expect(service.listForUser(WS, 'stranger')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('serves ciphertext and clear columns only, never an endorsement, a seed or a plaintext', async () => {
    const { service } = makeService();
    const [first] = await service.listForUser(WS, 'insider');
    expect(Object.keys(first).sort()).toEqual(
      [
        'basedOnPlainRev',
        'channelId',
        'ciphertext',
        'counter',
        'id',
        'kind',
        'minterUserId',
        'nonce',
        'originHint',
        'sessionId',
        'signature',
        'updatedAt',
        'workspaceId',
      ].sort()
    );
    expect(first.counter).toBe(3);
    expect(first.nonce).toBe(Buffer.from('nonce').toString('base64'));
  });

  it('never serves a pending row', async () => {
    const { service, records } = makeService();
    await service.listForUser(WS, 'insider');
    expect(records.find).toHaveBeenCalledWith({ where: { workspaceId: WS, status: 'current' } });
  });

  it("answers live the session of a current record the caller may read, and not a private salon's it may not", async () => {
    const { service } = makeService();

    const live = await service.liveStateSessions('someone', [
      's-community',
      's-pub',
      's-priv',
      's-unknown',
    ]);

    expect(live.sort()).toEqual(['s-community', 's-pub']);
  });

  it('answers nothing live for a caller who belongs to no community', async () => {
    const { service, members } = makeService();
    members.find.mockResolvedValue([]);
    await expect(service.liveStateSessions('someone', ['s-community'])).resolves.toEqual([]);
  });
});
