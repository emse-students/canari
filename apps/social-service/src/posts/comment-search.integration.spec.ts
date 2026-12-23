/**
 * A COMMENT IS FOUND ONLY WHERE THE FEED WOULD SHOW IT (universal search, `1.9.0`), against a REAL
 * PostgreSQL - migrations 071, 072, 073, 078, 121, 123, 127 and 132 applied.
 *
 * The shipped `PostsService.searchComments` and `searchPosts` (not copies) over one fixture, every
 * text carrying the same word, so the only thing deciding a hit is the audience. For each reader,
 * the EXACT list of comments found, one rule at a time:
 *
 *   visible       - a plain comment on a post the reader sees is found
 *   hidden        - a comment hidden by moderation is found by nobody (its text is served to who may
 *                   restore it, never to a search)
 *   tombstone     - a moderation tombstone has no text and is found by nobody
 *   blocked       - a comment by a writer the reader blocked is not found; an anonymous one, which
 *                   names nobody, is (a block is no de-anonymisation probe)
 *   unseen post   - a comment on a post outside the reader's audience is not found
 *   read grant    - a reader whose only door is a nominative read grant finds the comments like
 *                   anyone (owner, 2026-12-23: the "voit les commentaires" switch is retired)
 *
 * and `searchPosts` returns, for the same readers, the same posts it did before the audience became
 * one shared predicate (`readableByReaderSql`): the expected sets below are those of the code of
 * `main` at the parent of this change, which the same assertions were run against.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every integration spec here. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- comment-search.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import '../spaces/review-cohort.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource, type Repository } from 'typeorm';
import { PostsService } from './posts.service';
import type { Post } from './entities/post.entity';
import type { RedisService } from '../common/redis/redis.service';
import type { FollowsService } from '../follows/follows.service';
import type { AssociationsService } from '../associations/associations.service';
import type { PostNotificationsService } from './post-notifications.service';
import type { PostMediaRetentionService } from './post-media-retention.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const SE = 'saint-etienne';
const GA = 'gardanne';
/** The one word every text carries: the audience alone decides a hit. */
const WORD = 'zebra';

/** The cast. Readable ids: a failure names a person. */
const USERS: Record<string, { campus: string; formation: string }> = {
  wr: { campus: SE, formation: 'ICM' }, // writes the comments
  rd: { campus: SE, formation: 'ICM' }, // an ordinary reader of Saint-Etienne
  bl: { campus: SE, formation: 'ICM' }, // the same, who BLOCKED wr
  gr: { campus: GA, formation: 'ICM' }, // another campus and formation: reads A1 through a READ GRANT only
  ot: { campus: GA, formation: 'ISMIN' }, // another campus, no door to A1; in A5's space
};
const READERS = ['rd', 'bl', 'gr', 'ot'] as const;
type Reader = (typeof READERS)[number];

const A1 = '00000000-0000-4000-8000-0000000d0001'; // reaches Saint-Etienne (071's rule)
const A5 = '00000000-0000-4000-8000-0000000d0005'; // reaches ISMIN Gardanne
const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POST = { a1: P(1), a5: P(2), hiddenPost: P(3) };
const NAME_OF_POST = Object.fromEntries(Object.entries(POST).map(([k, v]) => [v, k]));

const comment = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  userId: 'wr',
  text: `${WORD} ${id}`,
  createdAt: '2026-11-01T12:00:00.000Z',
  ...extra,
});

/** Every comment of the fixture, by the post it sits under. */
const COMMENTS: Record<string, ReturnType<typeof comment>[]> = {
  [POST.a1]: [
    comment('c-plain'),
    comment('c-hidden', { hidden: { by: 'mod', at: '2026-11-02T00:00:00.000Z' } }),
    comment('c-tomb', { removedByModeration: true, text: '' }),
    comment('c-blocked-writer', { userId: 'wr' }),
    comment('c-anon', { userId: 'wr', anonymous: true }),
    comment('c-other-writer', { userId: 'au' }),
  ],
  // A post outside the Saint-Etienne readers' audience: ISMIN Gardanne only.
  [POST.a5]: [comment('c-unseen')],
  // A post hidden by moderation: no reader finds a comment under it.
  [POST.hiddenPost]: [comment('c-under-hidden')],
};

/** What each reader finds, by comment id, in the order the search returns them. */
const FOUND: Record<Reader, string[]> = {
  // Newest first within the post (`ord DESC`): the fixture's order reversed.
  rd: ['c-other-writer', 'c-anon', 'c-blocked-writer', 'c-plain'],
  // bl blocked wr: wr's plain comments are gone, the anonymous one stays, au's stays.
  bl: ['c-other-writer', 'c-anon'],
  // gr reads the A1 post through a grant: the comments are found like a student's.
  gr: ['c-other-writer', 'c-anon', 'c-blocked-writer', 'c-plain'],
  // ot is in A5's space, outside A1's: finds A5's comment only.
  ot: ['c-unseen'],
};

/** What `searchPosts` returns each reader for the same word, by post name. */
const POSTS_FOUND: Record<Reader, string[]> = {
  rd: ['a1'],
  bl: ['a1'],
  gr: ['a1'],
  ot: ['a5'],
};

maybe('the comment search against PostgreSQL (GET /posts/search/comments)', () => {
  const schema = `comment_search_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let service: PostsService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  const commentsFor = async (who: string) =>
    (await service.searchComments(WORD, 50, 0, { viewerUserId: who })).map((h) => h.commentId);
  const postsFor = async (who: string) =>
    (await service.searchPosts(WORD, 50, 0, { viewerUserId: who })).map(
      (p: { id: string }) => NAME_OF_POST[p.id] ?? p.id
    );

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, "displayName" varchar,
        "firstName" varchar, "lastName" varchar, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL, slug varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', archived boolean NOT NULL DEFAULT false,
        "logoUrl" varchar, "logoMediaId" varchar, "isBDE" boolean NOT NULL DEFAULT false,
        "createdBy" varchar(255));
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
        "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb, anonymous boolean NOT NULL DEFAULT false,
        "hiddenByModeration" boolean NOT NULL DEFAULT false, "scheduledAt" timestamptz,
        kind varchar NOT NULL DEFAULT 'post', "expiresAt" timestamptz, "durationMs" int,
        markdown text, mentions text, links jsonb, "attachedFormId" uuid,
        "linkedCalendarEventId" uuid, images jsonb NOT NULL DEFAULT '[]',
        polls jsonb NOT NULL DEFAULT '[]', forms jsonb NOT NULL DEFAULT '[]',
        reactions jsonb NOT NULL DEFAULT '{}', comments jsonb NOT NULL DEFAULT '[]',
        "feedNotifiedAt" timestamptz, "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        "publishedAt" timestamptz NOT NULL DEFAULT now());
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE user_blocks ("blockerId" varchar(255) NOT NULL, "blockedId" varchar(255) NOT NULL);
      CREATE TABLE user_follows ("followerUserId" varchar(255) NOT NULL,
        "followedUserId" varchar(255) NOT NULL, status varchar(16) NOT NULL);
      CREATE TABLE post_notifications (id serial PRIMARY KEY, "recipientId" varchar(255) NOT NULL,
        type varchar NOT NULL, "postId" varchar, "actorId" varchar(255));
      CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY,
        "isMuted" boolean NOT NULL DEFAULT false);
    `);
    // A1 exists BEFORE 071, which gives it its Saint-Etienne rule.
    await q(`INSERT INTO associations (id, name, slug) VALUES ($1, 'A1', 'a1')`, [A1]);
    await q(migration('071_spaces.sql'));
    await q(migration('072_drop_is_bde.sql'));
    await q(migration('073_republications.sql'));
    await q(migration('078_read_grants.sql'));
    // The named reader's comment switch: its absence of a row is what withholds a grant's comments.
    await q(migration('132_read_grant_readers.sql'));
    await q(migration('121_member_reposts.sql'));
    await q(migration('123_member_repost_notices.sql'));
    await q(migration('127_post_space_pins.sql'));
    await q(`ALTER TABLE posts ADD COLUMN IF NOT EXISTS "liveId" uuid NULL`);
    await q(`INSERT INTO associations (id, name, slug) VALUES ($1, 'A5', 'a5')`, [A5]);
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus)
         VALUES ($1, 'ISMIN', 'gardanne')`,
      [A5]
    );
    for (const [id, u] of Object.entries({ ...USERS, au: { campus: SE, formation: 'ICM' } })) {
      await q(
        `INSERT INTO users (id, campus, cursus, "firstName", "lastName")
           VALUES ($1, $2, $3, $1, 'X')`,
        [id, u.campus, JSON.stringify([{ formation: u.formation, promo: 2024 }])]
      );
    }
    // bl blocked the writer; gr's ONLY door to A1 is a nominative read grant on Saint-Etienne.
    await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('bl', 'wr')`);
    await q(
      `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ('gr', $1, NULL, 'au')`,
      [SE]
    );

    const posts = [
      { id: POST.a1, authorId: 'au', associationId: A1, hidden: false },
      { id: POST.a5, authorId: 'ot', associationId: A5, hidden: false },
      { id: POST.hiddenPost, authorId: 'au', associationId: A1, hidden: true },
    ];
    for (const p of posts) {
      await q(
        `INSERT INTO posts (id, "authorId", "associationId", "hiddenByModeration", markdown, comments,
                            "publishedAt", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, now() - interval '1 hour', now() - interval '1 hour')`,
        [
          p.id,
          p.authorId,
          p.associationId,
          p.hidden,
          `${WORD} ${NAME_OF_POST[p.id]}`,
          JSON.stringify(COMMENTS[p.id]),
        ]
      );
    }

    const follows = {
      getFollowedAssociationIdsForUser: () => Promise.resolve([] as string[]),
      getFollowedUserIdsForUser: () => Promise.resolve([] as string[]),
    } as unknown as FollowsService;
    service = new PostsService(
      { manager: ds.manager } as unknown as Repository<Post>,
      {} as RedisService,
      follows,
      {
        mayActOnAny: () => Promise.resolve(new Set<string>()),
        isContentModerator: () => Promise.resolve(false),
        moderatedPostIds: () => Promise.resolve(new Set<string>()),
        mayModeratePost: () => Promise.resolve(false),
        commentStandings: () =>
          Promise.resolve({ postAs: new Set<string>(), moderatedInstitutions: new Set<string>() }),
      } as unknown as AssociationsService,
      {} as PostNotificationsService,
      {} as PostMediaRetentionService
    );
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds.destroy();
  });

  it.each(READERS)('%s finds exactly the comments the feed would show', async (who) => {
    expect(await commentsFor(who)).toEqual(FOUND[who]);
  });

  it('no reader ever finds a hidden comment, a tombstone, or a comment under a hidden post', async () => {
    for (const who of READERS) {
      const found = await commentsFor(who);
      for (const id of ['c-hidden', 'c-tomb', 'c-under-hidden']) expect(found).not.toContain(id);
    }
  });

  it('a hit names nobody', async () => {
    const hits = await service.searchComments(WORD, 50, 0, { viewerUserId: 'rd' });
    for (const hit of hits)
      expect(Object.keys(hit).sort()).toEqual(['commentId', 'createdAt', 'postId', 'text']);
  });

  it('a read-grant reader finds the POST and its comments', async () => {
    expect(await postsFor('gr')).toEqual(['a1']);
    expect(await commentsFor('gr')).toEqual(FOUND.rd);
  });

  it.each(READERS)(
    '%s: searchPosts returns the same posts as before the shared audience',
    async (who) => {
      expect(await postsFor(who)).toEqual(POSTS_FOUND[who]);
    }
  );
});
