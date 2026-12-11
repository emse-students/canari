/**
 * THE POST SEARCH'S TWO FILTERS AGAINST A REAL POSTGRESQL (owner, 2026-11-19: *"filtrer les posts
 * d'une personne, ou d'une asso"*) - migrations 071, 072, 073, 078, 121, 123, 127, 132, 133 and 162
 * applied. `post-search-filters.spec.ts` asserts the SQL TEXT; this runs the SHIPPED statement of
 * `PostsService.searchPosts` and reads the rows it returns.
 *
 * The cast, one reader in the audience of everything (`rd`), one who blocked the person (`bk`):
 *
 *   p1 au, personal, "rentree"      p4 association A, written by au as its officer, "rentree"
 *   p2 au, personal, "beta"         p5 association B, written by ot as its officer, "gamma"
 *   p3 ot, personal, "rentree"      p6 au, ANONYMOUS, "rentree"      p7 au, hidden by moderation
 *
 * What each filter means, one rule at a time:
 *
 *   authorId       - a person is their PERSONAL, non-anonymous, visible posts: never an association's
 *                    post their officer typed (it would name the officer), never an anonymous one
 *   associationId  - the posts published as that association, whoever typed them
 *   both           - a person never lists an association's post, so the intersection is empty
 *   with words     - the filter and the words are ANDed
 *   narrowing      - every filtered answer is a subset of the unfiltered one, and a block still wins
 *                    on a person (an association's own post stays: a block is no oracle on its officer)
 *   no criteria    - a blank filter alone is no search at all
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every integration spec here. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- post-search-filters.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import '../spaces/review-cohort.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PG_SESSION_OPTIONS } from '../common/pg-session-options';
import { DataSource, type Repository } from 'typeorm';
import { PostsService } from './posts.service';
import type { Post } from './entities/post.entity';
import type { RedisService } from '../common/redis/redis.service';
import type { FollowsService } from '../follows/follows.service';
import type { AssociationsService } from '../associations/associations.service';
import type { PostNotificationsService } from './post-notifications.service';
import type { PostMediaRetentionService } from './post-media-retention.service';
import type { PostSearchFilters } from './post-search-filters';
import { createPostNotificationsTable } from './post-notifications.it-schema';
import { applyFormationFisa } from '../spaces/formation-fisa.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const SE = 'saint-etienne';
/** The cast. Everyone shares one space (ICM x Saint-Etienne), so the audience is never the variable. */
const USERS = ['au', 'ot', 'rd', 'bk'] as const;

const A = '00000000-0000-4000-8000-0000000f0001'; // association A, ICM x Saint-Etienne; au is its officer
const B = '00000000-0000-4000-8000-0000000f0002'; // association B, ICM x Saint-Etienne; ot is its officer

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POSTS = {
  p1: P(1),
  p2: P(2),
  p3: P(3),
  p4: P(4),
  p5: P(5),
  p6: P(6),
  p7: P(7),
} as const;
const NAME = Object.fromEntries(Object.entries(POSTS).map(([k, v]) => [v, k]));

maybe('the post search filters against PostgreSQL (authorId, associationId)', () => {
  const schema = `post_search_filters_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /**
   * THE ROWS THE SHIPPED SEARCH STATEMENT RETURNS (`searchPosts` decorates them with tables this
   * schema does not build, so the call is stopped right after the statement under test).
   */
  async function search(
    word: string,
    filters: PostSearchFilters,
    reader = 'rd',
    expectStatement = true
  ): Promise<string[]> {
    const stop = new Error('stopped after the statement under test');
    let captured: { id: string }[] | null = null;
    const probe = new PostsService(
      {
        manager: {
          query: async (sql: string, params?: unknown[]) => {
            const rows = await q(sql, params ?? []);
            if (/WHERE TRUE\s/.test(sql)) {
              captured = rows;
              throw stop;
            }
            return rows;
          },
        },
      } as unknown as Repository<Post>,
      {} as RedisService,
      {} as FollowsService,
      {} as AssociationsService,
      {} as PostNotificationsService,
      {} as PostMediaRetentionService
    );
    const answer = await probe
      .searchPosts(word, 50, 0, { viewerUserId: reader }, filters)
      .catch((e: unknown) => {
        if (e !== stop) throw e;
        return null;
      });
    // The shipped statement is recognised by its `WHERE TRUE` marker. If it is reworded the marker
    // stops matching and nothing is captured: that must fail loudly, never read as an empty result.
    // Only a search with no criteria (blank filter alone) legitimately runs no statement.
    if (captured === null) {
      if (expectStatement)
        throw new Error(
          'the search statement was not captured: was it reworded (marker WHERE TRUE)?'
        );
      if (answer?.length)
        throw new Error(`no statement ran, yet the search returned ${answer.length}`);
      return [];
    }
    return (captured as { id: string }[]).map((r) => NAME[r.id] ?? r.id).sort();
  }

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      extra: { options: `${PG_SESSION_OPTIONS} -c search_path=${schema},public` },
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
        "associationId" uuid, anonymous boolean NOT NULL DEFAULT false,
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
      CREATE TABLE user_moderation ("userId" varchar(255) PRIMARY KEY,
        "isMuted" boolean NOT NULL DEFAULT false);
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY,
        presentation varchar(16) NOT NULL DEFAULT 'association');
    `);
    await createPostNotificationsTable(q);
    for (const file of [
      '071_spaces.sql',
      '072_drop_is_bde.sql',
      '073_republications.sql',
      '078_read_grants.sql',
      '121_member_reposts.sql',
      '148_profile_birthdays.sql',
      '123_member_repost_notices.sql',
      '127_post_space_pins.sql',
      '132_read_grant_readers.sql',
      '133_post_students_only.sql',
      '162_institution_post_reach.sql',
    ]) {
      await q(migration(file));
    }
    await applyFormationFisa(q);
    await q(`ALTER TABLE posts ADD COLUMN IF NOT EXISTS "liveId" uuid NULL`);
    for (const [id, name] of [
      [A, 'A'],
      [B, 'B'],
    ] as const) {
      await q(
        `INSERT INTO associations (id, name, slug, type) VALUES ($1, $2, $2, 'association')`,
        [id, name]
      );
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', $2)`,
        [id, SE]
      );
    }
    for (const id of USERS) {
      await q(
        `INSERT INTO users (id, campus, cursus, "firstName", "lastName", posts)
           VALUES ($1, $2, $3, $1, 'X', '{}')`,
        [id, SE, JSON.stringify([{ formation: 'ICM', promo: 2024 }])]
      );
    }
    await q(
      `INSERT INTO association_members ("associationId", "userId") VALUES ($1, 'au'), ($2, 'ot')`,
      [A, B]
    );
    await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('bk', 'au')`);
    const rows: [
      string,
      string,
      string | null,
      string,
      { anonymous?: boolean; hidden?: boolean },
    ][] = [
      [POSTS.p1, 'au', null, 'la rentree des classes', {}],
      [POSTS.p2, 'au', null, 'beta', {}],
      [POSTS.p3, 'ot', null, 'la rentree de ot', {}],
      [POSTS.p4, 'au', A, 'la rentree de l association', {}],
      [POSTS.p5, 'ot', B, 'gamma', {}],
      [POSTS.p6, 'au', null, 'la rentree en secret', { anonymous: true }],
      [POSTS.p7, 'au', null, 'la rentree cachee', { hidden: true }],
    ];
    for (const [id, author, association, markdown, flags] of rows) {
      await q(
        `INSERT INTO posts (id, "authorId", "associationId", markdown, anonymous, "hiddenByModeration")
           VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, author, association, markdown, flags.anonymous === true, flags.hidden === true]
      );
    }
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds.destroy();
  });

  it('the baseline: the words alone find every visible "rentree", an association or a person alike', async () => {
    const found = await search('rentree', {});
    // The hidden post never shows; the others the reader's audience reaches do.
    expect(found).toContain('p1');
    expect(found).toContain('p3');
    expect(found).toContain('p4');
    expect(found).not.toContain('p7');
    expect(found).not.toContain('p5');
  });

  it("authorId alone: the person's personal, non-anonymous, visible posts, never an association's", async () => {
    expect(await search('', { authorId: 'au' })).toEqual(['p1', 'p2']);
    expect(await search('', { authorId: 'ot' })).toEqual(['p3']);
  });

  it('authorId with words: the person AND the words', async () => {
    expect(await search('rentree', { authorId: 'au' })).toEqual(['p1']);
    expect(await search('gamma', { authorId: 'au' })).toEqual([]);
  });

  it('associationId alone: the posts published as it, whoever typed them', async () => {
    expect(await search('', { associationId: A })).toEqual(['p4']);
    expect(await search('', { associationId: B })).toEqual(['p5']);
  });

  it('associationId with words: the association AND the words', async () => {
    expect(await search('rentree', { associationId: A })).toEqual(['p4']);
    expect(await search('gamma', { associationId: A })).toEqual([]);
    expect(await search('gamma', { associationId: B })).toEqual(['p5']);
  });

  it("both filters: a person never lists an association's post, so the intersection is empty", async () => {
    // au typed p4 as A's officer: if the person filter matched on `authorId` alone it would be here.
    expect(await search('', { authorId: 'au', associationId: A })).toEqual([]);
    expect(await search('rentree', { authorId: 'au', associationId: A })).toEqual([]);
  });

  it('a filter only narrows: every filtered answer is inside the unfiltered one', async () => {
    const wide = await search('rentree', {});
    for (const filters of [{ authorId: 'au' }, { authorId: 'ot' }, { associationId: A }]) {
      const narrow = await search('rentree', filters);
      expect(narrow.length).toBeGreaterThan(0);
      for (const id of narrow) expect(wide).toContain(id);
    }
  });

  it('a block still wins on a person: the reader who blocked them lists nothing of theirs', async () => {
    expect(await search('', { authorId: 'au' }, 'bk')).toEqual([]);
    // An association's own post stays: a block is no oracle on which officer typed it.
    expect(await search('', { associationId: A }, 'bk')).toEqual(['p4']);
    expect(await search('', { authorId: 'ot' }, 'bk')).toEqual(['p3']);
  });

  it('an unknown person or association, and a blank filter alone, find nothing', async () => {
    expect(await search('', { authorId: 'nobody' })).toEqual([]);
    expect(await search('', { associationId: '00000000-0000-4000-8000-0000000f00ff' })).toEqual([]);
    expect(await search('', { authorId: '   ', associationId: ' ' }, 'rd', false)).toEqual([]);
  });
});
