/**
 * A PUBLISHER'S PROFILE LISTS ONLY WHAT ITS READER MAY SEE (owner, 2026-12-05), against a REAL
 * PostgreSQL - migrations 071, 072, 073, 078, 121, 123 and 127 applied.
 *
 * The security property, on the REAL `listPublishedByRows` of `PostsService` (the shipped query,
 * not a copy): for every reader and every publisher, the profile is a SUBSET of what the feeds
 * (Associations, Suivis, Mon espace - the real `listPostRows` arms) show that reader. And, so the
 * inclusion is not vacuous, the exact list each reader gets, one rule at a time:
 *
 *   audience      - a reader outside the publisher's spaces reads nothing of it (gx on au, sc on A5)
 *   follow        - an accepted follower reads a person's posts, a pending one does not (of, pf)
 *   anonymity     - an anonymous post, or one written as an association, is never under a person
 *   moderation    - a hidden post is listed to nobody
 *   schedule      - a post scheduled later is listed to nobody, its author included
 *   expiry        - an expired reel is listed to nobody
 *   blocks        - either way, a person's posts and what an association carries of them (bl, bb, gb);
 *                   an association's own post stays (a block is no de-anonymisation oracle)
 *   review cohort - a review account's posts reach nobody outside the cohort
 *   promo cutoff  - nothing before the August the reader's promo opens on (nw)
 *   republication - an association's profile lists what it republished, placed at that date, and
 *                   only to a reader who sees the association
 *
 * and a keyset page that neither repeats nor skips, a tie broken by the id, a post published
 * between two pages included.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every integration spec here. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- published-by.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import { REVIEW_A } from '../spaces/review-cohort.it-fixture';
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
import type { ListPostsFeed, ListPostsParams } from './list-feed';
import type { PublishedBy } from './published-by';
import { forYouCursorOf } from './for-you-feed';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const SE = 'saint-etienne';
const GA = 'gardanne';
/** The cast. Readable ids: a failure names a person. */
const USERS: Record<
  string,
  { campus: string; formation: string | null; promo?: number; admin?: boolean }
> = {
  au: { campus: SE, formation: 'ICM' }, // the PERSON whose profile is read; A1's officer too
  sc: { campus: SE, formation: 'ICM' }, // shares au's space and A1's
  of: { campus: GA, formation: 'ISMIN' }, // another campus, ACCEPTED follower of au; in A5's
  pf: { campus: GA, formation: 'ISMIN' }, // another campus, PENDING follower of au; in A5's
  gx: { campus: GA, formation: 'ISMIN' }, // another campus, no door to au; in A5's
  bl: { campus: SE, formation: 'ICM' }, // shares au's space, BLOCKED au
  bb: { campus: SE, formation: 'ICM' }, // shares au's space, blocked BY au
  gb: { campus: GA, formation: 'ISMIN' }, // in A5's space, BLOCKED au
  nw: { campus: SE, formation: 'ICM', promo: 2026 }, // shares au's space, promo 2026: a cutoff
  [REVIEW_A]: { campus: SE, formation: null }, // a review account
  ad: { campus: SE, formation: 'ICM', admin: true }, // a platform admin, as a READER
};
const READERS = ['au', 'sc', 'of', 'pf', 'gx', 'bl', 'bb', 'gb', 'nw'] as const;
/** The subset property holds for every reader, the review cohort and a platform admin included. */
const ALL_READERS: string[] = [...READERS, REVIEW_A, 'ad'];
/** Who reads as a platform admin (`x-global-admin`). */
const isAdminReader = (who: string) => who === 'ad';
type Reader = (typeof READERS)[number];

const A1 = '00000000-0000-4000-8000-0000000d0001'; // reaches Saint-Etienne (071's rule)
const A5 = '00000000-0000-4000-8000-0000000d0005'; // reaches ISMIN Gardanne, REPUBLISHES au's post

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const R = {
  personal: P(1), // au's post
  anonymous: P(2), // au's ANONYMOUS post
  a1Post: P(3), // A1's post, written by au as its officer
  hidden: P(4), // au's post, hidden by moderation
  scheduled: P(5), // au's post, scheduled tomorrow
  republished: P(6), // au's post, republished by A5 LATER than everything else
  old: P(7), // au's post of 2025: before nw's cutoff (2026-08-01)
  review: P(8), // the review account's post
  a5Post: P(9), // A5's own post
  tieA: P(10), // two posts of au's at the SAME instant: the id breaks the tie
  tieB: P(11),
  expiredReel: P(12), // au's reel past its month
  a1Hidden: P(13), // A1's post, hidden
  a1Scheduled: P(14), // A1's post, scheduled tomorrow
};
const NAME = Object.fromEntries(Object.entries(R).map(([k, v]) => [v, k]));
const names = (ids: string[]) => ids.map((id) => NAME[id] ?? id);

const AU: PublishedBy = { kind: 'person', id: 'au' };
const ASSO1: PublishedBy = { kind: 'association', id: A1 };
const ASSO5: PublishedBy = { kind: 'association', id: A5 };
const REVIEWER: PublishedBy = { kind: 'person', id: REVIEW_A };

/** au's profile as each reader must read it, newest first. */
const AU_SEES: Record<Reader, string[]> = {
  // Their own profile: every published, visible post of theirs; never the anonymous, the
  // association's, the hidden, the scheduled one, nor the dead reel.
  au: ['tieB', 'tieA', 'republished', 'personal', 'old'],
  sc: ['tieB', 'tieA', 'republished', 'personal', 'old'],
  // The accepted follower on another campus: the follow opens them.
  of: ['tieB', 'tieA', 'republished', 'personal', 'old'],
  // Pending, or no door: only what A5 carried to Gardanne.
  pf: ['republished'],
  gx: ['republished'],
  // A block either way: nothing of au's, carried or not.
  bl: [],
  bb: [],
  gb: [],
  // The promo cutoff: nothing before 2026-08-01.
  nw: ['tieB', 'tieA', 'republished', 'personal'],
};

/** A1's profile: Saint-Etienne only; its post stays for a reader who blocked its officer. */
const A1_SEES: Record<Reader, string[]> = {
  au: ['a1Post'],
  sc: ['a1Post'],
  of: [],
  pf: [],
  gx: [],
  bl: ['a1Post'],
  bb: ['a1Post'],
  gb: [],
  nw: ['a1Post'],
};

/** A5's profile: its own post, and au's that it republished - placed at the republication. */
const A5_SEES: Record<Reader, string[]> = {
  au: [],
  sc: [],
  of: ['republished', 'a5Post'],
  pf: ['republished', 'a5Post'],
  gx: ['republished', 'a5Post'],
  bl: [],
  bb: [],
  // A block on au takes au's post off A5's profile too; A5's own post stays.
  gb: ['a5Post'],
  nw: [],
};

maybe("a publisher's profile against PostgreSQL (GET /posts/published-by)", () => {
  const schema = `published_by_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let service: PostsService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** THE SHIPPED PROFILE QUERY (private: the decoration around it reads other tables). */
  async function profileRows(
    publisher: PublishedBy,
    viewerUserId: string,
    page: { limit: number; cursor?: string } = { limit: 100 }
  ): Promise<{ id: string; profileAt: string }[]> {
    return (
      service as unknown as {
        listPublishedByRows(p: unknown): Promise<{ id: string; profileAt: string }[]>;
      }
    ).listPublishedByRows({
      publisher,
      viewerUserId,
      isAdmin: isAdminReader(viewerUserId),
      withReplays: false,
      ...page,
    });
  }
  const profile = async (publisher: PublishedBy, who: string) =>
    (await profileRows(publisher, who)).map((r) => r.id);

  /** The REAL arm query of a feed. */
  async function feed(feedName: ListPostsFeed, viewerUserId: string): Promise<string[]> {
    const params: ListPostsParams = {
      feed: feedName,
      viewerUserId,
      isAdmin: isAdminReader(viewerUserId),
      limit: 100,
      offset: 0,
    };
    const got: { id: string }[] = await (
      service as unknown as { listPostRows(p: ListPostsParams): Promise<{ id: string }[]> }
    ).listPostRows(params);
    return got.map((r) => r.id);
  }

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
    await q(migration('121_member_reposts.sql'));
    await q(migration('123_member_repost_notices.sql'));
    // The feeds this is compared with order their pinned posts first (WP-PIN).
    await q(migration('127_post_space_pins.sql'));
    // The feed's select reads `posts."liveId"` (migration 156), which needs the whole `lives` table.
    await q(`ALTER TABLE posts ADD COLUMN IF NOT EXISTS "liveId" uuid NULL`);
    await q(`INSERT INTO associations (id, name, slug) VALUES ($1, 'A5', 'a5')`, [A5]);
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus)
         VALUES ($1, 'ISMIN', 'gardanne')`,
      [A5]
    );
    for (const [id, u] of Object.entries(USERS)) {
      await q(
        `INSERT INTO users (id, campus, cursus, promo, admin, "firstName", "lastName")
           VALUES ($1, $2, $3, $4, $5, $1, 'X')`,
        [
          id,
          u.campus,
          JSON.stringify(u.formation ? [{ formation: u.formation, promo: 2024 }] : []),
          u.promo ?? null,
          u.admin ?? false,
        ]
      );
    }
    await q(
      `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES
         ('of', 'au', 'accepted'), ('pf', 'au', 'pending')`
    );
    await q(
      `INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('bl', 'au'), ('au', 'bb'), ('gb', 'au')`
    );

    const at = (n: number) => new Date(Date.UTC(2026, 10, 1, 12, n)).toISOString();
    const posts: {
      id: string;
      authorId: string;
      kind?: string;
      associationId?: string;
      anonymous?: boolean;
      hidden?: boolean;
      expired?: boolean;
      scheduled?: boolean;
      at: string;
    }[] = [
      { id: R.personal, authorId: 'au', at: at(1) },
      { id: R.anonymous, authorId: 'au', anonymous: true, at: at(2) },
      { id: R.a1Post, authorId: 'au', associationId: A1, at: at(3) },
      { id: R.hidden, authorId: 'au', hidden: true, at: at(4) },
      { id: R.scheduled, authorId: 'au', scheduled: true, at: at(5) },
      { id: R.republished, authorId: 'au', at: at(6) },
      { id: R.old, authorId: 'au', at: new Date(Date.UTC(2025, 2, 1)).toISOString() },
      { id: R.review, authorId: REVIEW_A, at: at(8) },
      { id: R.a5Post, authorId: 'gx', associationId: A5, at: at(9) },
      { id: R.tieA, authorId: 'au', at: at(10) },
      { id: R.tieB, authorId: 'au', at: at(10) },
      { id: R.expiredReel, authorId: 'au', kind: 'reel', expired: true, at: at(11) },
      { id: R.a1Hidden, authorId: 'au', associationId: A1, hidden: true, at: at(12) },
      { id: R.a1Scheduled, authorId: 'au', associationId: A1, scheduled: true, at: at(13) },
    ];
    for (const p of posts) {
      const isReel = p.kind === 'reel';
      await q(
        `INSERT INTO posts (id, "authorId", "associationId", anonymous, "hiddenByModeration", kind,
                            "expiresAt", "scheduledAt", images, markdown, "publishedAt", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6,
                   CASE WHEN NOT $7::boolean THEN NULL
                        WHEN $8::boolean THEN now() - interval '1 day'
                        ELSE now() + interval '20 days' END,
                   CASE WHEN $9::boolean THEN now() + interval '1 day' END,
                   $10::jsonb, '', $11::timestamptz, $11::timestamptz)`,
        [
          p.id,
          p.authorId,
          p.associationId ?? null,
          p.anonymous ?? false,
          p.hidden ?? false,
          p.kind ?? 'post',
          isReel,
          p.expired ?? false,
          p.scheduled ?? false,
          isReel ? JSON.stringify([{ type: 'video', mediaId: 'v' }]) : '[]',
          p.at,
        ]
      );
    }
    // A5 republishes au's post (D38b) AFTER every other post: on A5's profile it sits first.
    await q(
      `INSERT INTO post_republications ("postId", "associationId", "republishedBy", "republishedAt")
         VALUES ($1, $2, 'officer', $3::timestamptz)`,
      [R.republished, A5, at(30)]
    );

    const follows = {
      getFollowedAssociationIdsForUser: () => Promise.resolve([] as string[]),
      getFollowedUserIdsForUser: async (viewer: string) =>
        (
          (await q(
            `SELECT "followedUserId" FROM user_follows WHERE "followerUserId" = $1 AND status = 'accepted'`,
            [viewer]
          )) as { followedUserId: string }[]
        ).map((r) => r.followedUserId),
    } as unknown as FollowsService;
    service = new PostsService(
      { manager: ds.manager } as unknown as Repository<Post>,
      {} as RedisService,
      follows,
      {} as AssociationsService,
      {} as PostNotificationsService,
      {} as PostMediaRetentionService
    );
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds.destroy();
  });

  const PUBLISHERS: [string, PublishedBy][] = [
    ['au', AU],
    ['A1', ASSO1],
    ['A5', ASSO5],
    ['the review account', REVIEWER],
  ];

  it.each(ALL_READERS)(
    '%s: every profile is a subset of what the feeds show this reader',
    async (who) => {
      const feeds = new Set([
        ...(await feed('associations', who)),
        ...(await feed('followed', who)),
        ...(await feed('all', who)),
      ]);
      for (const [, publisher] of PUBLISHERS) {
        const listed = await profile(publisher, who);
        expect(names(listed.filter((id) => !feeds.has(id)))).toEqual([]);
        // One row per post.
        expect(new Set(listed).size).toBe(listed.length);
      }
    }
  );

  it.each(READERS)("%s reads au's profile exactly, newest first", async (who) => {
    expect(names(await profile(AU, who))).toEqual(AU_SEES[who]);
  });

  it.each(READERS)("%s reads A1's profile exactly", async (who) => {
    expect(names(await profile(ASSO1, who))).toEqual(A1_SEES[who]);
  });

  it.each(READERS)("%s reads A5's profile exactly, its republication at its date", async (who) => {
    expect(names(await profile(ASSO5, who))).toEqual(A5_SEES[who]);
  });

  it("never an anonymous post, nor one written as an association, under a person's name", async () => {
    for (const who of READERS) {
      const listed = await profile(AU, who);
      expect(listed).not.toContain(R.anonymous);
      expect(listed).not.toContain(R.a1Post);
    }
  });

  it('never a hidden, scheduled or expired post, for anyone, the author included', async () => {
    for (const who of READERS) {
      for (const [, publisher] of PUBLISHERS) {
        const listed = await profile(publisher, who);
        for (const id of [R.hidden, R.scheduled, R.expiredReel, R.a1Hidden, R.a1Scheduled]) {
          expect(listed).not.toContain(id);
        }
      }
    }
  });

  it("a review account's posts reach nobody outside the cohort", async () => {
    for (const who of READERS) expect(await profile(REVIEWER, who)).toEqual([]);
  });

  it('the keyset neither repeats nor skips, and a post published between two pages is not served twice', async () => {
    const whole = await profileRows(AU, 'sc');
    const walk = async (): Promise<string[]> => {
      const out: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard++) {
        const rows = await profileRows(AU, 'sc', { limit: 2, cursor });
        // The service reads ONE more row than the page to know a next page exists.
        const page = rows.slice(0, 2);
        out.push(...page.map((r) => r.id));
        if (rows.length <= 2) return out;
        const last = page[page.length - 1];
        cursor = forYouCursorOf(last.profileAt, last.id);
      }
      throw new Error('the walk did not end');
    };
    expect(await walk()).toEqual(whole.map((r) => r.id));

    // A post published after the first page: the walk below the cursor does not meet it.
    const first = await profileRows(AU, 'sc', { limit: 2 });
    const NEW = P(99);
    await q(
      `INSERT INTO posts (id, "authorId", markdown, "publishedAt") VALUES ($1, 'au', '', now())`,
      [NEW]
    );
    try {
      const last = first[1];
      const rest = await profileRows(AU, 'sc', {
        limit: 100,
        cursor: forYouCursorOf(last.profileAt, last.id),
      });
      const seen = [...first.slice(0, 2), ...rest].map((r) => r.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).not.toContain(NEW);
      expect(names(seen)).toEqual(AU_SEES.sc);
    } finally {
      await q(`DELETE FROM posts WHERE id = $1`, [NEW]);
    }
  });

  it('a platform admin reads hidden posts as the feed shows them to it, never a scheduled one', async () => {
    expect(names(await profile(AU, 'ad'))).toEqual([
      'tieB',
      'tieA',
      'republished',
      'hidden',
      'personal',
      'old',
    ]);
    expect(names(await profile(ASSO1, 'ad'))).toEqual(['a1Hidden', 'a1Post']);
  });

  it('the review account reads its own post; nobody outside the cohort does', async () => {
    expect(names(await profile(REVIEWER, REVIEW_A))).toEqual(['review']);
    expect(await profile(REVIEWER, 'ad')).toEqual([]);
  });

  it("an association's rows come from an index, never from a scan of every post", async () => {
    // The production indexes of the entity (`@Index()` on both columns).
    await q(`CREATE INDEX IF NOT EXISTS it_posts_association ON posts ("associationId")`);
    await q(`CREATE INDEX IF NOT EXISTS it_posts_author ON posts ("authorId")`);
    const runner = ds.createQueryRunner();
    await runner.connect();
    try {
      // With sequential scans priced out, a predicate no index serves still scans: the plan's
      // shape is the proof, whatever the size of the table.
      await runner.query('SET enable_seqscan = off');
      const explained: string[] = [];
      const probe = new PostsService(
        {
          manager: {
            query: async (sql: string, params?: unknown[]) => {
              if (!sql.includes('"profileAt"')) return runner.query(sql, params);
              const plan: { 'QUERY PLAN': string }[] = await runner.query(`EXPLAIN ${sql}`, params);
              explained.push(plan.map((r) => r['QUERY PLAN']).join(' | '));
              return [];
            },
          },
        } as unknown as Repository<Post>,
        {} as RedisService,
        {} as FollowsService,
        {} as AssociationsService,
        {} as PostNotificationsService,
        {} as PostMediaRetentionService
      );
      for (const publisher of [ASSO5, AU]) {
        await (
          probe as unknown as { listPublishedByRows(p: unknown): Promise<unknown> }
        ).listPublishedByRows({
          publisher,
          viewerUserId: 'gx',
          isAdmin: false,
          withReplays: false,
          limit: 10,
        });
      }
      expect(explained).toHaveLength(2);
      for (const plan of explained) {
        expect(plan).not.toMatch(/Seq Scan on posts /);
      }
      expect(explained[0]).toMatch(/it_posts_association|IDX_post_republications_association/);
      // A person's rows: an index on posts either way (on a handful of rows the planner may prefer
      // the association index's NULL range to the author's; production's selectivity picks the author).
      expect(explained[1]).toMatch(/Index Scan using it_posts_(author|association) on posts/);
    } finally {
      await runner.query('RESET enable_seqscan');
      await runner.release();
    }
  });
});
