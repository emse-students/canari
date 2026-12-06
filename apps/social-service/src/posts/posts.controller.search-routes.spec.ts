import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Module, ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { Post } from './entities/post.entity';
import { AssociationsService } from '../associations/associations.service';
import { ModerationService } from '../moderation/moderation.service';
import { PostInteractionsService } from './post-interactions.service';
import { PostNotificationsService } from './post-notifications.service';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { SEARCH_OFFSET_MAX, SEARCH_QUERY_MAX_LENGTH } from './dto/post.dto';

/**
 * THE SEARCH ROUTES ARE REACHED OVER REAL HTTP, through the real router and the app's validation
 * pipe: `GET /posts/search/comments` must land on `searchComments`, never on `:postId/comments`
 * (a path `search/comments` would otherwise be read as post `search`), and the words and the
 * offset are bounded - a longer string or a deeper offset is a 400 before any query runs.
 *
 * The two guards are lifted for the test (their own specs prove them); only routing and
 * validation are under test here. Route matching is declaration order in Express, so moving
 * `search/comments` below `:postId/comments` turns the first test red.
 */
describe('PostsController search routes over HTTP', () => {
  const searchComments = jest.fn(() => Promise.resolve({ items: [] }));
  const searchPosts = jest.fn(() => Promise.resolve([]));
  const listComments = jest.fn(() => Promise.resolve({ items: [] }));
  const service = { searchComments, searchPosts, assertVisible: jest.fn() };
  const interactions = { listComments };

  const handlers = ['searchComments', 'searchPosts'] as const;
  const savedGuards = new Map<string, unknown>();
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    for (const name of handlers) {
      const fn = PostsController.prototype[name] as unknown as object;
      savedGuards.set(name, Reflect.getMetadata(GUARDS_METADATA, fn));
      Reflect.defineMetadata(GUARDS_METADATA, [], fn);
    }
    @Module({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
      controllers: [PostsController],
      providers: [
        { provide: PostsService, useValue: service },
        { provide: PostInteractionsService, useValue: interactions },
        { provide: PostNotificationsService, useValue: {} },
        { provide: AssociationsService, useValue: {} },
        // Only the other routes' guards ask for it; the two routes under test have none here.
        { provide: getRepositoryToken(Post), useValue: {} },
        { provide: ModerationService, useValue: {} },
      ],
    })
    class SearchRoutesModule {}
    app = await NestFactory.create(SearchRoutesModule, { logger: ['error'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(async () => {
    for (const name of handlers) {
      const fn = PostsController.prototype[name] as unknown as object;
      Reflect.defineMetadata(GUARDS_METADATA, savedGuards.get(name), fn);
    }
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const get = (path: string) => fetch(`${base}/posts${path}`, { headers: { 'x-user-id': 'u1' } });

  it('routes search/comments to searchComments, not to the comments of a post called "search"', async () => {
    const res = await get('/search/comments?q=hello');
    expect(res.status).toBe(200);
    expect(searchComments).toHaveBeenCalledTimes(1);
    expect(searchComments.mock.calls[0]).toEqual(['hello', 20, 0, expect.anything()]);
    expect(listComments).not.toHaveBeenCalled();
  });

  it('routes search to searchPosts', async () => {
    const res = await get('/search?q=hello');
    expect(res.status).toBe(200);
    expect(searchPosts).toHaveBeenCalledTimes(1);
  });

  it.each(['/search', '/search/comments'])(
    '%s refuses words past the cap with a 400',
    async (p) => {
      const res = await get(`${p}?q=${'a'.repeat(SEARCH_QUERY_MAX_LENGTH + 1)}`);
      expect(res.status).toBe(400);
      expect(searchPosts).not.toHaveBeenCalled();
      expect(searchComments).not.toHaveBeenCalled();
    }
  );

  it.each(['/search', '/search/comments'])(
    '%s refuses an offset past the cap with a 400',
    async (p) => {
      const res = await get(`${p}?q=a&offset=${SEARCH_OFFSET_MAX + 1}`);
      expect(res.status).toBe(400);
      expect(searchPosts).not.toHaveBeenCalled();
      expect(searchComments).not.toHaveBeenCalled();
      const ok = await get(`${p}?q=a&offset=${SEARCH_OFFSET_MAX}`);
      expect(ok.status).toBe(200);
    }
  );
});
