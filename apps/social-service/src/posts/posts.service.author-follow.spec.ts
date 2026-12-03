import { Repository } from 'typeorm';
import { PostsService } from './posts.service';
import { Post } from './entities/post.entity';
import { RedisService } from '../common/redis/redis.service';
import { FollowsService } from '../follows/follows.service';
import { AssociationsService } from '../associations/associations.service';
import { PostNotificationsService } from './post-notifications.service';
import { PostMediaRetentionService } from './post-media-retention.service';

/**
 * A FEED PAGE CARRIES WHERE THE READER STANDS WITH EACH AUTHOR (`authorFollow`), so the "Suivre"
 * chips draw with the page and the client does not ask `me/follow-statuses` one round trip later
 * (weak-network audit C2). Added at serve time, on the cached page too, never stored with it.
 */
describe('PostsService feed rows carry authorFollow', () => {
  const row = (id: string, authorId: string | null, associationId: string | null = null) => ({
    id,
    authorId,
    anonymous: false,
    associationId,
    markdown: 'x',
    mentions: [],
    links: null,
    attachedFormId: null,
    images: [],
    polls: [],
    forms: [],
    reactions: [],
    scheduledAt: null,
    hiddenByModeration: false,
    commentCount: 0,
    comments: [],
    assocJoinId: null,
    assocName: null,
    assocSlug: null,
    assocLogoUrl: null,
  });

  function makeService(
    rows: Record<string, unknown>[],
    userFollowStatuses: jest.Mock,
    redisGet: jest.Mock = jest.fn()
  ) {
    const query = jest.fn((sql: string) => {
      if (sql.includes('FROM posts')) return Promise.resolve(rows.map((r) => ({ ...r })));
      return Promise.resolve([]);
    });
    const associations = {
      mayActOnAny: jest.fn(() => Promise.resolve(new Set<string>())),
      isContentModerator: jest.fn(() => Promise.resolve(false)),
      moderatedPostIds: jest.fn(() => Promise.resolve(new Set<string>())),
    };
    const follows = {
      getFollowedAssociationIdsForUser: jest.fn(() => Promise.resolve([])),
      getFollowedUserIdsForUser: jest.fn(() => Promise.resolve([])),
      userFollowStatuses,
    };
    return new PostsService(
      { manager: { query } } as unknown as Repository<Post>,
      { get: redisGet, setex: jest.fn() } as unknown as RedisService,
      follows as unknown as FollowsService,
      associations as unknown as AssociationsService,
      {} as PostNotificationsService,
      { release: jest.fn() } as unknown as PostMediaRetentionService
    );
  }

  const page = [
    row('p1', 'ann'),
    row('p2', 'bob'),
    row('p3', 'ann'),
    row('p4', 'me'),
    row('p5', null, 'assoc-1'),
  ];

  it('reads every distinct author once and names each as accepted, pending or none', async () => {
    const statuses = jest.fn(() => Promise.resolve({ ann: 'accepted', bob: 'pending' }));
    const service = makeService(page, statuses);

    const out = await service.listPosts({ limit: 10, offset: 0, feed: 'all', viewerUserId: 'me' });

    expect(statuses).toHaveBeenCalledTimes(1);
    expect(statuses).toHaveBeenCalledWith('me', ['ann', 'bob']);
    const by = Object.fromEntries(out.map((r: any) => [r.id, r.authorFollow]));
    expect(by).toEqual({
      p1: 'accepted',
      p2: 'pending',
      p3: 'accepted',
      p4: undefined, // the reader's own post
      p5: undefined, // an association's post has no person author
    });
  });

  it('says none for an author the reader has no row with', async () => {
    const service = makeService(
      [row('p1', 'carl')],
      jest.fn(() => Promise.resolve({}))
    );
    const [r] = await service.listPosts({ limit: 10, offset: 0, feed: 'all', viewerUserId: 'me' });
    expect(r.authorFollow).toBe('none');
  });

  it('asks nothing of an anonymous reader, and serves no field', async () => {
    const statuses = jest.fn();
    const service = makeService(page, statuses);
    const out = await service.listPosts({ limit: 10, offset: 0, feed: 'all' });
    expect(statuses).not.toHaveBeenCalled();
    expect(out.every((r: any) => r.authorFollow === undefined)).toBe(true);
  });

  it('serves the rows without the field, and says so, when the read fails', async () => {
    const statuses = jest.fn(() => Promise.reject(new Error('db down')));
    const service = makeService(page, statuses);
    const errors = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

    const out = await service.listPosts({ limit: 10, offset: 0, feed: 'all', viewerUserId: 'me' });

    expect(out).toHaveLength(5);
    expect(out.every((r: any) => r.authorFollow === undefined)).toBe(true);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('[FEED_FOLLOW]'));
  });

  it('is read on a CACHED page too, and never stored with a computed one', async () => {
    const cachedRows = [{ ...row('p1', 'ann'), authorDisplayName: 'Ann' }];
    const statuses = jest.fn(() => Promise.resolve({ ann: 'pending' }));
    const service = makeService([], statuses);
    const redis = (service as any).redis;
    redis.mget = jest.fn(() =>
      Promise.resolve(['1', '1', JSON.stringify({ g: '1.1', page: cachedRows })])
    );

    const [r] = await service.listPosts({ limit: 10, offset: 0, feed: 'all', viewerUserId: 'me' });
    expect(r.authorFollow).toBe('pending');

    // A computed page is stored without the field: the follow is read per serve.
    redis.mget = jest.fn(() => Promise.resolve(['1', '1', null]));
    const computed = makeService(
      [row('p2', 'bob')],
      jest.fn(() => Promise.resolve({ bob: 'accepted' }))
    );
    const r2 = (computed as any).redis;
    r2.mget = redis.mget;
    const [served] = await computed.listPosts({
      limit: 10,
      offset: 0,
      feed: 'all',
      viewerUserId: 'me',
    });
    expect(served.authorFollow).toBe('accepted');
    const stored = JSON.parse(r2.setex.mock.calls[0][2]);
    expect(JSON.stringify(stored)).not.toContain('authorFollow');
  });
});
