import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import { InternalController } from './internal.controller';
import { erasureSuccessor } from './account-erasure';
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
    {} as never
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

  it('reads no successor as none, and a live other account as itself', () => {
    expect(erasureSuccessor('dup', undefined)).toBeNull();
    expect(erasureSuccessor('dup', 'target')).toBe('target');
  });
});
