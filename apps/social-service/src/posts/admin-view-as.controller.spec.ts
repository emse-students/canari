import { readFileSync } from 'fs';
import { join } from 'path';
import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common/enums/request-method.enum';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { AdminViewAsController } from './admin-view-as.controller';
import { ViewAsExplainQueryDto, ViewAsListQueryDto } from './admin-view-as.dto';
import { PostsService } from './posts.service';
import type { Post } from './entities/post.entity';
import type { Repository } from 'typeorm';
import type { RedisService } from '../common/redis/redis.service';
import type { FollowsService } from '../follows/follows.service';
import type { AssociationsService } from '../associations/associations.service';
import type { PostNotificationsService } from './post-notifications.service';
import type { PostMediaRetentionService } from './post-media-retention.service';
import { VIEW_AS_FEEDS } from './list-feed';

/**
 * "VOIR EN TANT QUE": THE WALLS (owner, 2026-12-17, docs/wiki/decisions/2026-12-17/
 * admin-view-as-member-design.md). Global admins only, read-only, feeds and posts only, one feed
 * implementation, no cache, no ranked list, no trace.
 */
/** A source file without its comments: the walls are about code, and the comments name what they refuse. */
const codeOf = (file: string) =>
  readFileSync(join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('AdminViewAsController', () => {
  const ctx = (headers: Record<string, string>) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext;

  it('guards the whole controller: nginx identity, then the platform admin, then the per-user throttle', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, AdminViewAsController) as unknown[];
    expect(guards).toEqual([NginxAuthGuard, GlobalAdminGuard, UserResourceThrottlerGuard]);
  });

  it('refuses a caller who is not a platform admin, and the header is the only thing it reads', () => {
    const guard = new GlobalAdminGuard();
    expect(() => guard.canActivate(ctx({ 'x-user-id': 'member' }))).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(ctx({ 'x-user-id': 'member', 'x-global-admin': 'false' }))
    ).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx({ 'x-global-admin': 'true' }))).toBe(true);
  });

  it('EVERY route is a GET: no write verb exists on this controller', () => {
    const proto = AdminViewAsController.prototype;
    const handlers = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== 'constructor' && typeof (proto as never)[n] === 'function'
    );
    expect(handlers.sort()).toEqual(['explain', 'list']);
    for (const name of handlers) {
      const verb = Reflect.getMetadata(METHOD_METADATA, (proto as never)[name]) as number;
      expect(verb).toBe(RequestMethod.GET);
    }
  });

  it('the subject is the query, never the caller: no handler reads x-user-id', () => {
    const src = codeOf('admin-view-as.controller.ts');
    expect(src).not.toMatch(/x-user-id/i);
    expect(src).not.toMatch(/@Headers/);
  });

  it('reaches posts and their audience only: no chat, media, session or notification module is imported', () => {
    for (const file of ['admin-view-as.controller.ts', 'admin-view-as.dto.ts']) {
      const imports = [...codeOf(file).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      for (const spec of imports) {
        expect(spec).not.toMatch(/chat|media|session|notification|push|message|mail|call/i);
      }
    }
  });

  it('NO TRACE: no journal and no log line names a person', () => {
    const src = codeOf('admin-view-as.controller.ts');
    const logs = src.match(/this\.logger\.\w+\([^;]*\);/g) ?? [];
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toMatch(/asUserId|userId|query\.as/);
    }
    expect(src).not.toMatch(/INSERT|journal|\.save\(/i);
  });

  it('serves the page through the ONE service function, with the subject from the query', async () => {
    const service = {
      listPostsAsMember: jest.fn(() => Promise.resolve([{ id: 'p1' }])),
      explainPostAsMember: jest.fn(),
    };
    const controller = new AdminViewAsController(service as never);
    const out = await controller.list({
      asUserId: 'member-7',
      feed: 'reels',
      limit: 10,
      offset: 5,
    } as ViewAsListQueryDto);
    expect(out).toEqual({ posts: [{ id: 'p1' }] });
    expect(service.listPostsAsMember).toHaveBeenCalledWith(
      expect.objectContaining({ asUserId: 'member-7', feed: 'reels', limit: 10, offset: 5 })
    );
  });

  it('answers 404 for a post or member that does not exist', async () => {
    const service = { explainPostAsMember: jest.fn(() => Promise.resolve(null)) };
    const controller = new AdminViewAsController(service as never);
    await expect(
      controller.explain('00000000-0000-4000-8000-000000000001', { asUserId: 'm' })
    ).rejects.toThrow('Post or member not found');
  });
});

describe('the view-as query', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const run = (value: object) =>
    pipe.transform(value, { type: 'query', metatype: ViewAsListQueryDto }) as Promise<
      Record<string, unknown>
    >;

  it('refuses the ranked "Pour toi" feed and a missing subject', async () => {
    await expect(run({ asUserId: 'm', feed: 'foryou' })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(run({ feed: 'all' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('strips every ranked-list key, so the tool can neither ask for a snapshot nor write one', async () => {
    const got = await run({
      asUserId: 'm',
      feed: 'reels',
      ranked: 'true',
      asOf: '2026-12-17T10:00:00.000Z',
      cursor: 'x',
    });
    expect(got).not.toHaveProperty('ranked');
    expect(got).not.toHaveProperty('asOf');
    expect(got).not.toHaveProperty('cursor');
  });

  it('offers exactly the chronological feeds', () => {
    expect([...VIEW_AS_FEEDS]).toEqual(['all', 'followed', 'custom', 'associations', 'reels']);
  });

  it('the explain query needs a subject too', async () => {
    const explain = new ValidationPipe({ whitelist: true, transform: true });
    await expect(
      explain.transform({}, { type: 'query', metatype: ViewAsExplainQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PostsService.listPostsAsMember', () => {
  /** A redis that fails the test on ANY use: the tool reads and writes no cache. */
  const noRedis = new Proxy(
    {},
    {
      get: (_t, prop) => {
        throw new Error(`redis touched: ${String(prop)}`);
      },
    }
  ) as unknown as RedisService;

  function build() {
    const sql: string[] = [];
    const manager = {
      query: jest.fn((text: string) => {
        sql.push(text);
        return Promise.resolve([]);
      }),
    };
    const service = new PostsService(
      { manager } as unknown as Repository<Post>,
      noRedis,
      {} as FollowsService,
      {} as AssociationsService,
      {} as PostNotificationsService,
      {} as PostMediaRetentionService
    );
    const priv = service as unknown as Record<string, jest.Mock>;
    priv.listPostRows = jest.fn(() =>
      Promise.resolve([
        { id: 'p1', anonymous: false },
        { id: 'p2', anonymous: false },
      ])
    );
    priv.decorateListRows = jest.fn((rows: unknown) => Promise.resolve(rows));
    priv.withReplayRowFacts = jest.fn((rows: unknown) => Promise.resolve(rows));
    priv.withAuthorFollowFacts = jest.fn((rows: unknown) => Promise.resolve(rows));
    return { service, sql, priv };
  }

  it('reads the member as the reader, as an ordinary member, through the feed functions', async () => {
    const { service, priv } = build();
    await service.listPostsAsMember({ asUserId: 'm1', feed: 'all', limit: 20, offset: 0 });
    expect(priv.listPostRows).toHaveBeenCalledWith(
      expect.objectContaining({ viewerUserId: 'm1', isAdmin: false, feed: 'all' })
    );
    expect(priv.decorateListRows).toHaveBeenCalledWith(expect.anything(), 'm1', false);
    expect(priv.withAuthorFollowFacts).toHaveBeenCalledWith(expect.anything(), 'm1');
  });

  it('touches no cache and writes nothing: every statement is a SELECT and redis is never used', async () => {
    const { service, sql } = build();
    await service.listPostsAsMember({ asUserId: 'm1', feed: 'followed', limit: 5, offset: 0 });
    expect(sql.length).toBeGreaterThan(0);
    for (const text of sql) {
      expect(text.trimStart()).toMatch(/^SELECT/);
      expect(text).not.toMatch(/\b(INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM)\b/);
    }
  });

  it('puts the doors that open each row on the row, and an empty list when none does', async () => {
    const { service } = build();
    (service as unknown as { postRepo: { manager: { query: jest.Mock } } }).postRepo.manager.query =
      jest.fn(() => Promise.resolve([{ id: 'p1', reasons: ['shared_space'] }]));
    const page = await service.listPostsAsMember({
      asUserId: 'm1',
      feed: 'all',
      limit: 5,
      offset: 0,
    });
    expect(page).toEqual([
      { id: 'p1', anonymous: false, viewAsReasons: ['shared_space'] },
      { id: 'p2', anonymous: false, viewAsReasons: [] },
    ]);
  });

  it('refuses a ranked feed at runtime too, before anything is read', async () => {
    const { service, priv } = build();
    await expect(
      service.listPostsAsMember({
        asUserId: 'm1',
        feed: 'foryou' as never,
        limit: 5,
        offset: 0,
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(priv.listPostRows).not.toHaveBeenCalled();
  });
});

describe('view-as never unmasks an anonymous post (principle 1: the writer stays hidden)', () => {
  function build(query: jest.Mock): any {
    const manager = { query };
    const service = new PostsService(
      { manager } as unknown as Repository<Post>,
      {} as RedisService,
      {} as FollowsService,
      {} as AssociationsService,
      {} as PostNotificationsService,
      {} as PostMediaRetentionService
    );
    return service;
  }

  it('the served row loses its writer for the member as reader, admin flag off', () => {
    const service = build(jest.fn());
    const row = {
      id: 'p1',
      anonymous: true,
      associationId: null,
      authorId: 'writer-1',
      authorDisplayName: 'Writer',
      authorFirstName: 'W',
      authorLastName: 'R',
    };
    const served = (
      service as unknown as Record<string, (r: unknown, v: unknown) => any>
    ).shapeListRow(row, {
      viewerId: 'member-1',
      isGlobalAdmin: false,
      moderatedIds: new Set<string>(),
      managedAssociationIds: new Set<string>(),
      pinSpaces: new Map(),
      participableIds: null,
      republishAsIds: new Set<string>(),
      grantFreeIds: new Set<string>(),
      firstHandIds: new Set<string>(),
      personalRepublishAsIds: new Set<string>(),
      requestablePersonalIds: new Set<string>(),
      personalRequests: new Map(),
      pinnedIds: new Set<string>(),
      commentsWithheldIds: new Set<string>(),
      memberReposts: {
        repostable: new Set<string>(),
        mine: new Set<string>(),
        reposters: new Map(),
        consent: new Map(),
        reposterCount: new Map(),
      },
      muted: false,
    });
    expect(served.authorId).toBeUndefined();
    expect(served.authorDisplayName).toBeUndefined();
    expect(served.authorFirstName).toBeUndefined();
    expect(served.authorLastName).toBeUndefined();
  });

  it('the doors of an anonymous row collapse: "author" and "follower" never name the writer (list)', async () => {
    const query = jest.fn(() =>
      Promise.resolve([
        { id: 'p1', reasons: ['author', 'follower'] },
        { id: 'p2', reasons: ['follower'] },
      ])
    );
    const service = build(query);
    service.listPostRows = jest.fn(() => Promise.resolve([{ id: 'p1' }, { id: 'p2' }]));
    service.decorateListRows = jest.fn(() =>
      Promise.resolve([
        { id: 'p1', anonymous: true },
        { id: 'p2', anonymous: false },
      ])
    );
    service.withReplayRowFacts = jest.fn((r: unknown) => Promise.resolve(r));
    service.withAuthorFollowFacts = jest.fn((r: unknown) => Promise.resolve(r));
    const page = await service.listPostsAsMember({
      asUserId: 'm1',
      feed: 'followed',
      limit: 5,
      offset: 0,
    });
    expect(page).toEqual([
      { id: 'p1', anonymous: true, viewAsReasons: ['anonymous'] },
      { id: 'p2', anonymous: false, viewAsReasons: ['follower'] },
    ]);
  });

  it('explain answers the same neutral door for an anonymous post, and nothing about its writer', async () => {
    const query = jest.fn(() =>
      Promise.resolve([{ visible: true, reasons: ['author'], publicGate: true, anonymous: true }])
    );
    const answer = await build(query).explainPostAsMember('m1', 'p1');
    expect(answer).toEqual({ visible: true, reasons: ['anonymous'], publicGate: true });
  });
});
