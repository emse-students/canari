import { ForbiddenException, Logger } from '@nestjs/common';
import { ChannelService, COMMUNITY_BOOT_READS_MAX } from './channel.service';
import * as client from './distribution-group.client';

/**
 * `GET workspaces/key-group-reads` (weak-network audit C5): the key group's reference, the roster
 * and the revocation listing of several communities in one answer, each item its own verdict.
 */
describe('ChannelService.listKeyGroupReads', () => {
  const USER = 'u1';
  const ref = (ws: string) => ({
    groupId: `g-${ws}`,
    groupInfo: 'SECRET-GROUPINFO',
    baseEpoch: 2,
    activeEpoch: 3,
    memberDevices: ['d1'],
  });

  function makeService() {
    const service = new ChannelService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const keyGroup = jest.spyOn(
      service as unknown as {
        readMemberDistributionGroup: (ws: string, user: string) => Promise<unknown>;
      },
      'readMemberDistributionGroup'
    );
    const members = jest.spyOn(service, 'listWorkspaceMembers');
    const lists = jest.spyOn(client, 'readRevokedLeavesLists');
    return { service, keyGroup, members, lists, warn, error };
  }

  afterEach(() => jest.restoreAllMocks());

  it('answers the reference without the GroupInfo, the roster and the revocation listing of each community', async () => {
    const { service, keyGroup, members, lists } = makeService();
    keyGroup.mockImplementation((ws) => Promise.resolve(ref(ws as string)));
    members.mockResolvedValue([{ id: 'm1', userId: USER }] as never);
    lists.mockResolvedValue(
      new Map([
        ['g-a', { revoked: [{ userId: 'bob', deviceId: 'b1' }], held: ['bob:b1'] }],
        ['g-b', { revoked: [], held: [] }],
      ])
    );

    const { items } = await service.listKeyGroupReads(USER, ['a', 'b']);

    expect(items[0]).toMatchObject({
      workspaceId: 'a',
      groupRef: { groupId: 'g-a', activeEpoch: 3, baseEpoch: 2 },
      members: [{ id: 'm1', userId: USER }],
      revokedLeaves: { revoked: [{ userId: 'bob', deviceId: 'b1' }], held: ['bob:b1'] },
      refusal: null,
    });
    // The GroupInfo is the capability to external-join: never carried by a bulk read.
    expect(JSON.stringify(items)).not.toContain('SECRET-GROUPINFO');
    expect(items[1].revokedLeaves).toEqual({ revoked: [], held: [] });
    // Read as the pass reads them: no device (no seat), no presence.
    expect(keyGroup).toHaveBeenCalledWith('a', USER);
    expect(members).toHaveBeenCalledWith('a', USER);
    expect(lists).toHaveBeenCalledTimes(1);
  });

  it('carries a refusal on its own item, and asks the listing only of the groups it holds', async () => {
    const { service, keyGroup, members, lists, warn, error } = makeService();
    keyGroup.mockImplementation((ws) =>
      ws === 'left'
        ? Promise.reject(new ForbiddenException('nope'))
        : ws === 'bare'
          ? Promise.resolve(null)
          : Promise.resolve(ref(ws as string))
    );
    members.mockResolvedValue([] as never);
    lists.mockResolvedValue(new Map([['g-ok', { revoked: [], held: [] }]]));

    const { items } = await service.listKeyGroupReads(USER, ['ok', 'left', 'bare']);

    const byId = Object.fromEntries(items.map((i) => [i.workspaceId, i]));
    expect(byId.ok.revokedLeaves).not.toBeNull();
    expect(byId.left).toMatchObject({ groupRef: null, members: null, refusal: { status: 403 } });
    expect(byId.bare).toMatchObject({
      groupRef: null,
      refusal: { status: 404, code: 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP' },
    });
    expect(lists).toHaveBeenCalledWith(expect.anything(), ['g-ok'], USER);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('flags a group past the row bound and leaves a failed listing null - never "nobody revoked"', async () => {
    const { service, keyGroup, members, lists, warn } = makeService();
    keyGroup.mockImplementation((ws) => Promise.resolve(ref(ws as string)));
    members.mockResolvedValue([] as never);
    lists.mockResolvedValueOnce(new Map([['g-big', 'too-large' as const]]));

    const big = await service.listKeyGroupReads(USER, ['big']);
    expect(big.items[0]).toMatchObject({ revokedLeaves: null, revokedLeavesTooLarge: true });

    lists.mockRejectedValueOnce(new Error('delivery down'));
    const down = await service.listKeyGroupReads(USER, ['x']);
    expect(down.items[0]).toMatchObject({
      groupRef: { groupId: 'g-x' },
      members: [],
      revokedLeaves: null,
      revokedLeavesTooLarge: false,
    });
    expect(String(warn.mock.calls[warn.mock.calls.length - 1][0])).toContain('revocation listing');
  });

  it('reads a repeated id once and answers no more than the bound', async () => {
    const { service, keyGroup, members, lists } = makeService();
    keyGroup.mockImplementation((ws) => Promise.resolve(ref(ws as string)));
    members.mockResolvedValue([] as never);
    lists.mockResolvedValue(new Map());
    const many = Array.from({ length: COMMUNITY_BOOT_READS_MAX + 5 }, (_, i) => `w${i}`);

    const { items } = await service.listKeyGroupReads(USER, ['w0', 'w0', ...many]);

    expect(items).toHaveLength(COMMUNITY_BOOT_READS_MAX);
    expect(keyGroup).toHaveBeenCalledTimes(COMMUNITY_BOOT_READS_MAX);
  });
});
