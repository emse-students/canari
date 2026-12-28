import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import { InternalController } from './internal.controller';
import {
  MOVE_OWED_CERCLE_DELIVERIES_SQL,
  erasureSuccessor,
  unknownErasureParams,
} from './account-erasure';
import type { Post as PostEntity } from '../posts/entities/post.entity';
import type { ChannelService } from '../channels/channel.service';

/**
 * `DELETE internal/users/:userId?successor=<id>` - the erasure core-service's queue calls, carrying
 * the account an Alumni duplicate was merged into (D52): its owed Le Cercle top-ups follow it. A
 * call without the internal secret is a 403 and a malformed successor a 400, both before anything
 * is erased.
 */
describe('InternalController.deleteUserData - the successor of an erased duplicate', () => {
  const removeAccountFromWorkspaces = jest.fn(async () => 0);
  const controller = new InternalController(
    { manager: {} } as unknown as Repository<PostEntity>,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { removeAccountFromWorkspaces } as unknown as ChannelService,
    {} as never,
    {} as never,
    {} as never,
    { deliverOwedTopUpsBeforeErasure: async () => ({ delivered: 0, stillOwed: 0 }) } as never
  );
  let warn: jest.SpyInstance;

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    removeAccountFromWorkspaces.mockClear();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('403: no internal secret, nothing erased', async () => {
    await expect(controller.deleteUserData('dup', 'wrong', 'target')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(removeAccountFromWorkspaces).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty successor', ''],
    ['the erased account itself', 'dup'],
    ['an erased id', '[deleted]'],
    ['a repeated parameter', ['a', 'b']],
    ['an oversized id', 'x'.repeat(256)],
  ])('400: %s, nothing erased, at warning', async (_what, successor) => {
    await expect(
      controller.deleteUserData('dup', 'shared-secret', successor)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(removeAccountFromWorkspaces).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('a malformed successor'));
  });

  it('400: an unknown parameter is refused before anything is erased, at warning', async () => {
    await expect(
      controller.deleteUserData('dup', 'shared-secret', 'target', {
        successor: 'target',
        mode: 'x',
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(removeAccountFromWorkspaces).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown parameter(s) mode'));
  });

  it('knows exactly the successor parameters', () => {
    expect(unknownErasureParams({ successor: 'a', successorErased: '1' })).toEqual([]);
    expect(unknownErasureParams({ successor: 'a' })).toEqual([]);
    expect(unknownErasureParams({})).toEqual([]);
    expect(unknownErasureParams(undefined)).toEqual([]);
    expect(unknownErasureParams({ successor: 'a', dryRun: '1' })).toEqual(['dryRun']);
  });

  /** A controller whose erasure runs to its end over fakes: every read empty, every write 0 rows. */
  function erasing() {
    const query = jest.fn(async (sql: string) =>
      /^\s*(UPDATE|DELETE|INSERT)/i.test(sql) ? [[], 0] : []
    );
    const manager = { query, transaction: async (cb: (m: unknown) => unknown) => cb(manager) };
    const ctrl = new InternalController(
      { manager } as unknown as Repository<PostEntity>,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        removeAccountFromWorkspaces: async () => 0,
        announceErasedPins: async () => 0,
      } as unknown as ChannelService,
      { incr: async () => 1, deleteByPattern: async () => 0 } as never,
      { keepForAssociation: async () => undefined } as never,
      { revokeBeforeErasure: async () => new Set() } as never,
      { deliverOwedTopUpsBeforeErasure: async () => ({ delivered: 0, stillOwed: 0 }) } as never
    );
    return { ctrl, query };
  }

  it('ECHOES the successor it applied, so core can tell a drift from a success', async () => {
    const { ctrl, query } = erasing();
    await expect(ctrl.deleteUserData('dup', 'shared-secret', 'target')).resolves.toEqual({
      ok: true,
      successor: 'target',
      successorErased: false,
      webhookDeliveriesMoved: 0,
    });
    expect(query.mock.calls.some(([sql]) => String(sql) === MOVE_OWED_CERCLE_DELIVERIES_SQL)).toBe(
      true
    );
  });

  it('an erased successor: moves, closes under the successor, and ECHOES successorErased', async () => {
    const { ctrl, query } = erasing();
    await expect(
      ctrl.deleteUserData('dup', 'shared-secret', 'target', undefined, '1')
    ).resolves.toMatchObject({ ok: true, successor: 'target', successorErased: true });
    const sqls = query.mock.calls.map(([sql]) => String(sql));
    expect(sqls).toContain(MOVE_OWED_CERCLE_DELIVERIES_SQL);
    expect(
      (query.mock.calls as unknown as Array<[string, unknown[]?]>).some(
        ([, params]) => params?.[0] === 'target'
      )
    ).toBe(true);
  });

  it.each([
    ['a value other than 1', 'target', 'yes'],
    ['one without a successor', undefined, '1'],
  ])('400: successorErased %s, nothing erased', async (_what, successor, flag) => {
    const { ctrl, query } = erasing();
    await expect(
      ctrl.deleteUserData('dup', 'shared-secret', successor, undefined, flag)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('echoes none for an erasure that named none', async () => {
    const { ctrl } = erasing();
    await expect(ctrl.deleteUserData('dup', 'shared-secret', undefined)).resolves.toMatchObject({
      ok: true,
      successor: null,
    });
  });

  it('reads no successor as none, and a live other account as itself', () => {
    expect(erasureSuccessor('dup', undefined)).toBeNull();
    expect(erasureSuccessor('dup', 'target')).toBe('target');
  });
});
