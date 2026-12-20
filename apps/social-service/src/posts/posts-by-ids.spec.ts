import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { POSTS_BY_IDS_MAX } from './dto/post.dto';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('PostsService.getByIds - many posts, one read, the single read verdicts', () => {
  function make(getById: jest.Mock) {
    const ctx = { getById, logger: { debug: jest.fn() } };
    return (ids: string[]) =>
      PostsService.prototype.getByIds.call(ctx as never, ids, { viewerId: 'reader' });
  }

  it('answers each id as getById does: the post, or the refusal status', async () => {
    const getById = jest.fn((id: string) => {
      if (id === A) return Promise.resolve({ id });
      if (id === B) return Promise.reject(new NotFoundException('Post not found'));
      return Promise.reject(new ForbiddenException('hidden'));
    });
    const out = await make(getById)([A, B, C]);
    expect(out).toEqual({ [A]: { post: { id: A } }, [B]: { status: 404 }, [C]: { status: 403 } });
  });

  it('asks the single read once per distinct id, with the reader', async () => {
    const getById = jest.fn((id: string) => Promise.resolve({ id }));
    await make(getById)([A, A, B]);
    expect(getById).toHaveBeenCalledTimes(2);
    expect(getById).toHaveBeenCalledWith(A, { viewerId: 'reader' });
  });

  it('fails the request on a defect: only an HTTP refusal is an answer', async () => {
    const getById = jest.fn(() => Promise.reject(new Error('db down')));
    await expect(make(getById)([A])).rejects.toThrow('db down');
  });
});

describe('PostsController.getPostsByIds - ONE request for N previews', () => {
  it('makes one service read for the whole list and passes the viewer and the replay flag', async () => {
    const getByIds = jest.fn(() => Promise.resolve({ [A]: { status: 404 } }));
    const controller = new PostsController(
      { getByIds } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const out = await controller.getPostsByIds(
      { ids: [A, B, C], withReplays: true },
      'true',
      'reader'
    );
    expect(getByIds).toHaveBeenCalledTimes(1);
    expect(getByIds).toHaveBeenCalledWith([A, B, C], {
      viewerId: 'reader',
      isGlobalAdmin: true,
      withReplays: true,
    });
    expect(out).toEqual({ results: { [A]: { status: 404 } } });
  });
});

describe('PostsByIdsDto (POST /api/posts/by-ids)', () => {
  const check = async (body: unknown) => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    const { PostsByIdsDto } = await import('./dto/post.dto');
    return validate(plainToInstance(PostsByIdsDto, body));
  };

  it('accepts uuids up to the cap', async () => {
    expect(await check({ ids: [A] })).toEqual([]);
    expect(await check({ ids: Array.from({ length: POSTS_BY_IDS_MAX }, () => A) })).toEqual([]);
  });

  it('refuses a missing list, a non-uuid and a list over the cap', async () => {
    expect((await check({})).length).toBeGreaterThan(0);
    expect((await check({ ids: ['nope'] })).length).toBeGreaterThan(0);
    expect(
      (await check({ ids: Array.from({ length: POSTS_BY_IDS_MAX + 1 }, () => A) })).length
    ).toBeGreaterThan(0);
  });
});

describe('PostsService.getByIds - bounded concurrency, answers kept in order', () => {
  it('overlaps the reads but never more than 8, and keeps the per-id answers', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `id-${i}`);
    let running = 0;
    let peak = 0;
    const getById = jest.fn(async (id: string) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setImmediate(r));
      running--;
      if (id === 'id-3') throw new NotFoundException('Post not found');
      return { id };
    });
    const ctx = { getById, logger: { debug: jest.fn() } };
    const out = await PostsService.prototype.getByIds.call(ctx as never, many, {});
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(Object.keys(out)).toEqual(many);
    expect(out['id-3']).toEqual({ status: 404 });
    expect(out['id-29']).toEqual({ post: { id: 'id-29' } });
  });
});
