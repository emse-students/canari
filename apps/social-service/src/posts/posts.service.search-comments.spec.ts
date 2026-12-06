import { Repository } from 'typeorm';
import { PostsService } from './posts.service';
import { Post } from './entities/post.entity';
import { RedisService } from '../common/redis/redis.service';
import { FollowsService } from '../follows/follows.service';
import { AssociationsService } from '../associations/associations.service';
import { PostNotificationsService } from './post-notifications.service';
import { PostMediaRetentionService } from './post-media-retention.service';
import { postVisibleToViewerSql, commentsWithheldFromViewerSql } from '../spaces/reader-spaces';
import { commentSearchableSql, escapeLike } from './comment-search';

/**
 * A COMMENT IS FOUND ONLY UNDER THE AUDIENCE OF ITS POST (universal search, `1.9.0`).
 *
 * The filtering is in the query, so - like the promo spec next door - it is asserted on the SQL text
 * and on the parameters the placeholders name. The two properties that matter:
 *  1. the comment search carries EXACTLY the audience `searchPosts` carries (one predicate,
 *     `readableByReaderSql`), so a comment on a post outside the reader's audience is not returned;
 *  2. the comment-level rules (read-grant withholding, blocked writer, tombstone, hidden) ride beside it.
 */
describe('PostsService.searchComments', () => {
  function makeService(blocks: string[] = []) {
    const query = jest.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes('SELECT promo FROM users')) return Promise.resolve([{ promo: null }]);
      if (sql.includes('FROM user_blocks')) {
        return Promise.resolve(blocks.map((otherId) => ({ otherId })));
      }
      return Promise.resolve([]);
    });
    const service = new PostsService(
      { manager: { query } } as unknown as Repository<Post>,
      { get: jest.fn(), setex: jest.fn() } as unknown as RedisService,
      {} as FollowsService,
      {
        mayActOnAny: jest.fn(() => Promise.resolve(new Set<string>())),
        isContentModerator: jest.fn(() => Promise.resolve(false)),
        moderatedPostIds: () => Promise.resolve(new Set<string>()),
        mayModeratePost: () => Promise.resolve(false),
      } as unknown as AssociationsService,
      {} as PostNotificationsService,
      { release: jest.fn() } as unknown as PostMediaRetentionService
    );
    return { service, query };
  }

  const postsCall = (query: jest.Mock): [string, unknown[]] =>
    query.mock.calls.find(
      (c: unknown[]) => typeof c[0] === 'string' && (c[0] as string).includes('FROM posts')
    ) as [string, unknown[]];

  it('asks nothing for an empty query', async () => {
    const { service, query } = makeService();
    expect(await service.searchComments('  ', 20, 0, { viewerUserId: 'v1' })).toEqual([]);
    expect(postsCall(query)).toBeUndefined();
  });

  it('carries the post audience of the post search, at the viewer placeholder', async () => {
    const { service, query } = makeService();
    await service.searchComments('gala', 20, 0, { viewerUserId: 'viewer-1' });
    const [sql, params] = postsCall(query);
    // The audience predicate is the post search's: the very fragment, whatever the placeholder.
    const audience = postVisibleToViewerSql('posts', '$X')
      .replace(/\s+/g, ' ')
      .split('$X')[0]
      .slice(0, 80);
    expect(sql.replace(/\s+/g, ' ')).toContain(audience);
    expect(sql).toContain('hiddenByModeration');
    expect(sql).toContain('"scheduledAt"');
    expect(params).toContain('viewer-1');
  });

  it('withholds a named read-grant reader the comments, and tombstones and hidden ones', async () => {
    const { service, query } = makeService();
    await service.searchComments('gala', 20, 0, { viewerUserId: 'viewer-1' });
    const [sql] = postsCall(query);
    const flat = (s: string) => s.replace(/\$\d+/g, '$N').replace(/\s+/g, ' ');
    expect(flat(sql)).toContain(flat(commentsWithheldFromViewerSql('posts', '$1')));
    expect(flat(sql)).toContain(flat(commentSearchableSql(null)));
  });

  it('filters a blocked writer at the placeholder that holds the blocked ids', async () => {
    const { service, query } = makeService(['blocked-1']);
    await service.searchComments('gala', 20, 0, { viewerUserId: 'viewer-1' });
    const [sql, params] = postsCall(query);
    const blocked = /elem->>'userId', ''\) <> ALL\(\$(\d+)::text\[\]\)/.exec(sql);
    expect(blocked).not.toBeNull();
    expect(params[Number(blocked![1]) - 1]).toEqual(['blocked-1']);
  });

  it('matches the typed words literally, and names no writer in a hit', async () => {
    const { service, query } = makeService();
    query.mockImplementation((sql: string) => {
      if (sql.includes('SELECT promo FROM users')) return Promise.resolve([{ promo: null }]);
      if (sql.includes('FROM user_blocks') && !sql.includes('FROM posts'))
        return Promise.resolve([]);
      return Promise.resolve([
        { postId: 'p1', commentId: 'c1', text: '100% gala', createdAt: '2026-01-01', userId: 'u1' },
      ]);
    });
    const hits = await service.searchComments('100%', 20, 0, { viewerUserId: 'viewer-1' });
    const [, params] = postsCall(query);
    expect(params).toContain('%100\\%%');
    expect(hits).toEqual([
      { postId: 'p1', commentId: 'c1', text: '100% gala', createdAt: '2026-01-01' },
    ]);
  });
});

describe('escapeLike', () => {
  it('escapes the three LIKE metacharacters', () => {
    expect(escapeLike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
  });
});
