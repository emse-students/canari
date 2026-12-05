import { Repository } from 'typeorm';
import { pinnedForViewerSql } from './space-pins';
import { PostsService } from './posts.service';
import { Post } from './entities/post.entity';
import { RedisService } from '../common/redis/redis.service';
import { FollowsService } from '../follows/follows.service';
import { AssociationsService } from '../associations/associations.service';
import { PostNotificationsService } from './post-notifications.service';
import { PostMediaRetentionService } from './post-media-retention.service';
import {
  inAssociationsFeedSql,
  republishedFeedAtSql,
  followedRepostLateralSql,
  FOLLOWED_REPOST_AT,
  MEMBER_REPOSTED_BY_FOLLOWED_SQL,
  republishedForViewerSql,
} from './republished-feed-sql';
import { postVisibleToViewerSql } from '../spaces/reader-spaces';

/**
 * "ASSOCIATIONS" AND "SUIVIS" HOLD WHAT ASSOCIATIONS REPUBLISH, AT THE REPUBLICATION'S DATE (user,
 * 2026-10-24). Both arms read `posts."associationId"` alone, so a member's post the BDE republished
 * entered neither. What the clauses SELECT is proven against PostgreSQL in
 * `republished-feed-sql.integration.spec.ts`; this proves each arm is built from them, with the
 * viewer's own placeholder, on the SQL text - the filtering happens inside the query.
 *
 * Nobody is blocked and no promo cutoff applies here, so the viewer is the first free placeholder:
 * `$3` in "Associations", `$5` in "Suivis" (whose `$3` is the followed associations).
 */
describe('PostsService feeds of what associations republish', () => {
  function makeService() {
    const calls: { sql: string; params: unknown[] }[] = [];
    const query = jest.fn((sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return Promise.resolve([]);
    });
    const service = new PostsService(
      { manager: { query }, findOne: jest.fn() } as unknown as Repository<Post>,
      { get: jest.fn(), setex: jest.fn() } as unknown as RedisService,
      {
        getFollowedAssociationIdsForUser: jest.fn(() => Promise.resolve(['bde'])),
        getFollowedUserIdsForUser: jest.fn(() => Promise.resolve(['member-1'])),
        userFollowStatuses: jest.fn(() => Promise.resolve({})),
      } as unknown as FollowsService,
      {
        mayActOnAny: jest.fn(() => Promise.resolve(new Set<string>())),
        isContentModerator: jest.fn(() => Promise.resolve(false)),
        moderatedPostIds: () => Promise.resolve(new Set<string>()),
        mayModeratePost: () => Promise.resolve(false),
      } as unknown as AssociationsService,
      {} as PostNotificationsService,
      { release: jest.fn() } as unknown as PostMediaRetentionService
    );
    const feed = () => calls.find((c) => c.sql.includes('LIMIT $1 OFFSET $2'))!;
    return { service, feed };
  }

  describe('Associations', () => {
    it('takes a post republished by an association the reader sees, not only an association one', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'associations', viewerUserId: 'v1' });

      const { sql, params } = feed();
      expect(sql).toContain(inAssociationsFeedSql('$3'));
      expect(sql).not.toMatch(/WHERE posts\."associationId" IS NOT NULL\s+AND/);
      expect(params[2]).toBe('v1');
    });

    it('places each row at its latest counted republication, pinned posts still first', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'associations', viewerUserId: 'v1' });

      expect(feed().sql).toContain(
        `ORDER BY ${pinnedForViewerSql('posts', '$3')} DESC, ${republishedFeedAtSql('$3')} DESC, posts.id DESC`
      );
    });

    it('the CanaReels list of this feed keeps the same date, with no pin', async () => {
      const { service, feed } = makeService();
      await service.listPosts({
        limit: 10,
        offset: 0,
        feed: 'associations',
        viewerUserId: 'v1',
        kind: 'reel',
      });

      expect(feed().sql).toContain(`ORDER BY ${republishedFeedAtSql('$3')} DESC, posts.id DESC`);
    });

    it("leaves a MEMBER repost's reach out: it appears in Suivis only (WP-F6)", async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'associations', viewerUserId: 'v1' });

      const { sql } = feed();
      expect(sql).toContain(postVisibleToViewerSql('posts', '$3', { memberReposts: false }));
      expect(sql).not.toContain('vis_mrep');
      expect(sql).not.toContain('member_reposts');
    });
  });

  describe('Suivis', () => {
    it('takes what a FOLLOWED association republished, never an anonymous post', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'followed', viewerUserId: 'v1' });

      const { sql, params } = feed();
      expect(sql).toContain(
        `OR (NOT COALESCE(posts.anonymous, false)
             AND ${republishedForViewerSql('$5', '$3')})`
      );
      expect(params[2]).toEqual(['bde']);
      expect(params[4]).toBe('v1');
    });

    it('takes what a FOLLOWED PERSON reposted (WP-F6), never an anonymous post', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'followed', viewerUserId: 'v1' });

      const { sql } = feed();
      expect(sql).toContain(followedRepostLateralSql('$4', '$5'));
      expect(sql).toContain(`OR ${MEMBER_REPOSTED_BY_FOLLOWED_SQL}`);
      expect(followedRepostLateralSql('$4', '$5')).toContain(
        'NOT COALESCE(posts.anonymous, false)'
      );
    });

    it('evaluates the followed-repost carry check ONCE per row, for admission and placement', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'followed', viewerUserId: 'v1' });

      // The lateral is the only `mf_at` subquery: admission and the ORDER BY read its column.
      expect(feed().sql.match(/FROM member_reposts mf_at/g)).toHaveLength(1);
    });

    it('places a row at the latest republication by a followed association', async () => {
      const { service, feed } = makeService();
      await service.listPosts({ limit: 10, offset: 0, feed: 'followed', viewerUserId: 'v1' });

      expect(feed().sql).toContain(
        `ORDER BY ${pinnedForViewerSql('posts', '$5')} DESC, ${republishedFeedAtSql('$5', '$3', FOLLOWED_REPOST_AT)} DESC, posts.id DESC`
      );
    });
  });

  it('leaves "Tout" at its publication date and out of the republication clauses', async () => {
    const { service, feed } = makeService();
    await service.listPosts({ limit: 10, offset: 0, feed: 'all', viewerUserId: 'v1' });

    const { sql } = feed();
    expect(sql).not.toContain('post_republications rf_');
    expect(sql).toContain(
      `ORDER BY ${pinnedForViewerSql('posts', '$3')} DESC, posts."publishedAt" DESC, posts.id DESC`
    );
    // A feed of SPACES (decision 5): neither follower door.
    expect(sql).toContain(postVisibleToViewerSql('posts', '$3', { followers: false }));
  });

  it('the CanaReels viewer ("reels") asks the WHOLE predicate, reels only, newest first then id', async () => {
    const { service, feed } = makeService();
    // `kind` is not sent: the feed names its kind itself.
    await service.listPosts({ limit: 10, offset: 0, feed: 'reels', viewerUserId: 'v1' });

    const { sql } = feed();
    expect(sql).toContain(`AND ${postVisibleToViewerSql('posts', '$3')}`);
    expect(sql).not.toContain(postVisibleToViewerSql('posts', '$3', { followers: false }));
    expect(sql).toContain(`AND posts.kind IN ('reel', 'replay')`);
    expect(sql).toContain('ORDER BY posts."publishedAt" DESC, posts.id DESC');
  });
});
