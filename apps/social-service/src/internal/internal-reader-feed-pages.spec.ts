import { ForbiddenException } from '@nestjs/common';
import { InternalController } from './internal.controller';
import type { RedisService } from '../common/redis/redis.service';
import { postListCacheKey } from '../posts/post-list-cache';

/**
 * `POST internal/users/:userId/feed-pages/invalidate` is what core-service calls after a profile
 * correction (audit 2026-11-14): ONE reader's cached feed pages go, every other reader keeps theirs.
 */
describe('InternalController.invalidateReaderFeedPages', () => {
  const redis = {
    incrEach: jest.fn(async () => undefined),
    deleteMatching: jest.fn(async () => 2),
  };
  const controller = new InternalController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    redis as unknown as RedisService,
    {} as never,
    {} as never,
    { deliverOwedTopUpsBeforeErasure: async () => ({ delivered: 0, stillOwed: 0 }) } as never
  );

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    jest.clearAllMocks();
  });

  it("moves that reader's generation and sweeps only that reader's keys", async () => {
    await expect(controller.invalidateReaderFeedPages('u-1', 'shared-secret')).resolves.toEqual({
      ok: true,
      dropped: 2,
    });
    expect(redis.incrEach).toHaveBeenCalledTimes(1);
    expect((redis.incrEach.mock.calls[0] as unknown[])[0]).toHaveLength(1);
    const keep = (redis.deleteMatching.mock.calls[0] as unknown[])[1] as (key: string) => boolean;
    const page = (viewerUserId: string | undefined) =>
      postListCacheKey({
        feed: 'all',
        viewerUserId,
        promo: undefined,
        formation: undefined,
        limit: 20,
        offset: 0,
        kind: undefined,
        singleMedia: undefined,
      });
    expect(keep(page('u-1'))).toBe(true);
    expect(keep(page('u-2'))).toBe(false);
    expect(keep(page(undefined))).toBe(false);
  });

  it('refuses a caller without the internal secret, touching nothing', async () => {
    await expect(controller.invalidateReaderFeedPages('u-1', 'wrong')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(redis.incrEach).not.toHaveBeenCalled();
    expect(redis.deleteMatching).not.toHaveBeenCalled();
  });
});
