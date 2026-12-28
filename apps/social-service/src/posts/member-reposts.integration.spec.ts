/**
 * MEMBER REPOSTS WITH THE AUTHOR'S CONSENT (WP-F6), against a REAL PostgreSQL - migrations 071,
 * 072, 073, 078, 121 and 123 applied.
 *
 * Drives `MemberRepostsService` through a real TypeORM connection, so the reader predicate
 * (`memberRepostReachesUserSql`), the newly-reached rule, the consent lock and the cascades are
 * PostgreSQL's. Notifications are recorded; Redis is a stub holding real feed-cache keys.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- member-reposts.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import { eventSliceSetupSql } from '../spaces/event-slices.it-fixture';
import { REVIEW_A } from '../spaces/review-cohort.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PG_SESSION_OPTIONS } from '../common/pg-session-options';
import { DataSource } from 'typeorm';
import { createBellTargetTables } from './post-notifications.it-schema';
import { HttpException } from '@nestjs/common';
import type { RedisService } from '../common/redis/redis.service';
import {
  ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL,
  NEWLY_REACHED_BY_MEMBER_REPOST_SQL,
  postVisibleToViewerSql,
} from '../spaces/reader-spaces';
import { postListCacheKey } from './post-list-cache';
import {
  FOLLOWED_REPOST_AT,
  MEMBER_REPOSTED_BY_FOLLOWED_SQL,
  followedRepostLateralSql,
  inAssociationsFeedSql,
} from './republished-feed-sql';
import { MemberRepost } from './entities/member-repost.entity';
import { bellRowShownSql } from './post-notifications.service';
import { memberRepostContext } from './member-repost-card';
import {
  MEMBER_REPOST_CODES,
  MEMBER_REPOST_NOTIFICATION,
  MemberRepostsService,
  severMemberRepostsBetween,
} from './member-reposts.service';
import type { PostNotificationsService } from './post-notifications.service';
import { dropRepublicationsOf } from './republication-sql';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

/** The cast. Readable ids: a failure names a person. */
const USERS: Record<string, { campus: string | null; formation: string | null }> = {
  // The AUTHOR of the personal posts (ICM Saint-Etienne).
  au: { campus: 'saint-etienne', formation: 'ICM' },
  // The REPOSTER: shares au's space, so sees au's posts and A1's.
  rp: { campus: 'saint-etienne', formation: 'ICM' },
  // Gardanne readers who share no space with au, rp or A1:
  fo: { campus: 'gardanne', formation: 'ISMIN' }, // follows rp (accepted)
  fp: { campus: 'gardanne', formation: 'ISMIN' }, // only ASKED to follow rp (pending)
  fa: { campus: 'gardanne', formation: 'ISMIN' }, // follows rp AND au (accepted)
  sb: { campus: 'gardanne', formation: 'ISMIN' }, // follows rp, blocked au
  sr: { campus: 'gardanne', formation: 'ISMIN' }, // follows rp, rp blocked them (row left behind)
  out: { campus: 'gardanne', formation: 'ISMIN' }, // follows nobody
  // An ICM author the reposter blocked, and one who blocked the reposter.
  b1: { campus: 'saint-etienne', formation: 'ICM' },
  b2: { campus: 'saint-etienne', formation: 'ICM' },
  // An author who withdraws consent account-wide.
  nc: { campus: 'saint-etienne', formation: 'ICM' },
  // A Gardanne author rp cannot see; also the officer of A2, A3 and A4.
  gx: { campus: 'gardanne', formation: 'ISMIN' },
  // Authors in NO space, whom rp sees ONLY as their accepted follower: one removes rp, rp unfollows
  // the other.
  gy: { campus: null, formation: null },
  gz: { campus: null, formation: null },
};

const A1 = '00000000-0000-4000-8000-0000000c0001'; // association, reaches ICM Saint-Etienne (071)
// Created after 071 with ONE rule (ISMIN x saint-etienne) that reaches nobody in the cast: rp sees
// its posts only as a member.
const A2 = '00000000-0000-4000-8000-0000000c0002';
// MEMBERS-ONLY (no rule): its posts are never repostable (owner, 2026-11-02). A LIST's are, like an
// association's (owner, the same day: "Oui partout sans exception"); renamed to a type nobody listed,
// they are refused again.
const A3 = '00000000-0000-4000-8000-0000000c0003';
const A4 = '00000000-0000-4000-8000-0000000c0004'; // a list addressing ICM x saint-etienne

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POSTS: {
  id: string;
  authorId: string;
  associationId?: string;
  anonymous?: boolean;
  hidden?: boolean;
  announced?: boolean;
  allowReposts?: boolean;
}[] = [
  { id: P(1), authorId: 'au', announced: true }, // the main repost, then hidden
  { id: P(2), authorId: 'au', anonymous: true, announced: true },
  { id: P(3), authorId: 'au', hidden: true, announced: true },
  { id: P(4), authorId: 'gx', announced: true }, // unseen by rp
  { id: P(5), authorId: 'rp', announced: true }, // rp's own
  { id: P(6), authorId: 'b1', announced: true }, // rp blocked b1
  { id: P(7), authorId: 'b2', announced: true }, // b2 blocked rp
  { id: P(8), authorId: 'au', announced: true, allowReposts: false }, // override off
  { id: P(9), authorId: 'nc', announced: true }, // the account setting turns off
  { id: P(10), authorId: 'nc', announced: true, allowReposts: true }, // ...override on
  { id: P(11), authorId: 'au', associationId: A1, announced: true }, // entity, announced
  { id: P(12), authorId: 'au', associationId: A1, announced: false }, // entity, not announced
  { id: P(13), authorId: 'au', announced: false }, // personal, not announced
  { id: P(14), authorId: 'au', announced: true }, // the block severing
  { id: P(15), authorId: 'au', announced: true }, // per-post override, both ways
  { id: P(16), authorId: 'gy', announced: true }, // the author removes the reposter
  { id: P(17), authorId: 'gz', announced: true }, // the reposter unfollows the author
  { id: P(18), authorId: 'gx', associationId: A2, announced: true }, // the reposter leaves A2
  { id: P(19), authorId: 'au', announced: true }, // the reposter is muted
  { id: P(20), authorId: 'au', announced: true }, // told once, ever; the cache of its audience only
  { id: P(21), authorId: 'au', announced: true }, // told before migration 123 (the backfill)
  { id: P(22), authorId: 'gx', associationId: A3, announced: true }, // members-only association
  { id: P(23), authorId: 'gx', associationId: A4, announced: true }, // a list
  { id: P(24), authorId: 'au', associationId: A1, announced: false }, // reposted, then announced
];

function codeOf(err: unknown): string | undefined {
  if (!(err instanceof HttpException)) return undefined;
  const body = err.getResponse();
  return typeof body === 'object' && body !== null ? (body as { code?: string }).code : undefined;
}

async function refusedWith(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpException) return err;
    throw err;
  }
  throw new Error('expected a refusal');
}

maybe('member reposts against PostgreSQL (migrations 121, 123)', () => {
  const schema = `member_repost_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let reposts: MemberRepostsService;
  const told: { type: string; postId: string; actorId: string; recipientIds: string[] }[] = [];
  /** The feed cache: one page per reader below, rebuilt before each test. */
  const cache = new Set<string>();
  const CACHED_READERS = ['rp', 'fo', 'fp', 'fa', 'sb', 'sr', 'out', 'au'];
  const pageOf = (viewer: string) =>
    postListCacheKey({
      feed: 'followed',
      viewerUserId: viewer,
      promo: undefined,
      formation: undefined,
      limit: 20,
      offset: 0,
      kind: undefined,
      singleMedia: undefined,
    });
  const cachedReaders = () => CACHED_READERS.filter((u) => cache.has(pageOf(u)));
  const refillCache = () => {
    cache.clear();
    for (const u of CACHED_READERS) cache.add(pageOf(u));
  };

  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  async function sees(postId: string, userId: string, followers = true): Promise<boolean> {
    const rows: { visible: boolean }[] = await q(
      `SELECT ${postVisibleToViewerSql('posts', '$2', { followers })} AS visible FROM posts WHERE posts.id = $1`,
      [postId, userId]
    );
    return rows[0]?.visible === true;
  }

  async function repostRows(postId: string): Promise<string[]> {
    const rows: { reposterId: string }[] = await q(
      `SELECT "reposterId" FROM member_reposts WHERE "postId" = $1 ORDER BY "reposterId"`,
      [postId]
    );
    return rows.map((r) => r.reposterId);
  }

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [MemberRepost],
      synchronize: false,
      // The service's own session settings (`PG_SESSION_OPTIONS`), as `AppModule` opens its pool.
      extra: { options: `${PG_SESSION_OPTIONS} -c search_path=${schema},public` },
    });
    await ds.initialize();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', "displayName" varchar,
        "firstName" varchar, "lastName" varchar, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL, slug varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', archived boolean NOT NULL DEFAULT false,
        "logoUrl" varchar, "logoMediaId" varchar, "isBDE" boolean NOT NULL DEFAULT false,
        "createdBy" varchar(255));
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
        "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb, anonymous boolean NOT NULL DEFAULT false,
        "hiddenByModeration" boolean NOT NULL DEFAULT false, "scheduledAt" timestamptz,
        kind varchar NOT NULL DEFAULT 'post', "expiresAt" timestamptz, markdown text,
        "feedNotifiedAt" timestamptz, "createdAt" timestamptz NOT NULL DEFAULT now(),
        "publishedAt" timestamptz NOT NULL DEFAULT now());
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE user_blocks ("blockerId" varchar(255) NOT NULL, "blockedId" varchar(255) NOT NULL);
      CREATE TABLE user_follows ("followerUserId" varchar(255) NOT NULL,
        "followedUserId" varchar(255) NOT NULL, status varchar(16) NOT NULL);
      CREATE TABLE post_notifications (id serial PRIMARY KEY, "recipientId" varchar(255) NOT NULL,
        type varchar NOT NULL, "postId" varchar, "actorId" varchar(255));
      CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false);
    `);
    await q(`INSERT INTO associations (id, name, slug) VALUES ($1, 'A1', 'a1')`, [A1]);
    await q(migration('071_spaces.sql'));
    await q(migration('072_drop_is_bde.sql'));
    await q(migration('073_republications.sql'));
    await q(migration('078_read_grants.sql'));
    // The bell's comment-borne rows read the named reader's switch (owner, 2026-11-04).
    await q(migration('132_read_grant_readers.sql'));
    await q(migration('121_member_reposts.sql'));
    // The bell re-reads a birthday notice against its date (`birthdayRowShownSql`).
    await q(migration('148_profile_birthdays.sql'));
    // A replay is a no-op (the deploy ledger may run it twice).
    await q(migration('121_member_reposts.sql'));
    await q(migration('123_member_repost_notices.sql'));
    await q(migration('196_post_told.sql'));
    await q(`INSERT INTO associations (id, name, slug) VALUES ($1, 'A2', 'a2'), ($2, 'A3', 'a3')`, [
      A2,
      A3,
    ]);
    await q(`INSERT INTO associations (id, name, slug, type) VALUES ($1, 'A4', 'a4', 'list')`, [
      A4,
    ]);
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus)
         VALUES ($1, 'ISMIN', 'saint-etienne'), ($2, 'ICM', 'saint-etienne')`,
      [A2, A4]
    );
    for (const a of [A2, A3, A4]) {
      await q(
        `INSERT INTO association_members ("associationId", "userId") VALUES ($1, 'gx'), ($1, 'rp')`,
        [a]
      );
    }
    for (const [id, u] of Object.entries(USERS)) {
      await q(
        `INSERT INTO users (id, campus, cursus, "firstName", "lastName") VALUES ($1, $2, $3, $1, 'X')`,
        [id, u.campus, JSON.stringify(u.formation ? [{ formation: u.formation, promo: 2024 }] : [])]
      );
    }
    await q(
      `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES
         ('fo', 'rp', 'accepted'), ('fp', 'rp', 'pending'), ('fa', 'rp', 'accepted'),
         ('fa', 'au', 'accepted'), ('sb', 'rp', 'accepted'), ('sr', 'rp', 'accepted'),
         ('rp', 'gy', 'accepted'), ('rp', 'gz', 'accepted')`
    );
    await q(
      `INSERT INTO user_blocks ("blockerId", "blockedId") VALUES
         ('sb', 'au'), ('rp', 'sr'), ('rp', 'b1'), ('b2', 'rp')`
    );
    for (const p of POSTS) {
      await q(
        `INSERT INTO posts (id, "authorId", "associationId", anonymous, "hiddenByModeration", markdown,
                            "feedNotifiedAt", "allowReposts")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          p.id,
          p.authorId,
          p.associationId ?? null,
          p.anonymous ?? false,
          p.hidden ?? false,
          `post ${p.id.slice(-2)}`,
          p.announced ? new Date() : null,
          p.allowReposts ?? null,
        ]
      );
    }
    const notifications = {
      createNotifications: (data: (typeof told)[number]) => {
        const recipientIds = [...new Set(data.recipientIds)].filter((id) => id !== data.actorId);
        told.push({ ...data, recipientIds: recipientIds.sort() });
        return Promise.resolve(recipientIds.length);
      },
    } as unknown as PostNotificationsService;
    const redis = {
      // The readers' generations move first (`invalidatePostListCacheFor`); the pages are the assertion.
      incrEach: () => Promise.resolve(),
      deleteMatching: (_match: string, select: (key: string) => boolean) => {
        const doomed = [...cache].filter(select);
        for (const key of doomed) cache.delete(key);
        return Promise.resolve(doomed.length);
      },
    } as unknown as RedisService;
    reposts = new MemberRepostsService(ds.getRepository(MemberRepost), notifications, redis);
    // The bell's one statement reads what its target gates name (`bell-row-gates.ts`).
    await createBellTargetTables(q);
    // WP-E: the per-slice agenda tables, the seeding trigger and migration 260's backfill of what was seeded.
    await q(eventSliceSetupSql());
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds.destroy();
  });

  beforeEach(() => {
    told.length = 0;
    refillCache();
  });

  describe('the refusals, D38b re-run for a member reposter', () => {
    it('a hidden post is a 404', async () => {
      const err = await refusedWith(reposts.repost(P(3), 'rp'));
      expect(err.getStatus()).toBe(404);
    });

    it('a post the reposter cannot see is a 404, confirming nothing', async () => {
      const err = await refusedWith(reposts.repost(P(4), 'rp'));
      expect(err.getStatus()).toBe(404);
      expect(codeOf(err)).toBe('POST_NOT_FOUND');
    });

    it('an ANONYMOUS post is refused (400), and nothing is written', async () => {
      const err = await refusedWith(reposts.repost(P(2), 'rp'));
      expect(err.getStatus()).toBe(400);
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.anonymous);
      expect(await repostRows(P(2))).toEqual([]);
    });

    it("the reposter's own post is refused (400)", async () => {
      const err = await refusedWith(reposts.repost(P(5), 'rp'));
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.ownPost);
    });

    it('a block works BOTH WAYS, and its refusal is the 404 of a post not seen - it names no block', async () => {
      const unseen = await refusedWith(reposts.repost(P(4), 'rp'));
      for (const id of [P(6), P(7)]) {
        const err = await refusedWith(reposts.repost(id, 'rp'));
        expect(err.getStatus()).toBe(404);
        expect(err.getResponse()).toEqual(unseen.getResponse());
        expect(await repostRows(id)).toEqual([]);
      }
      expect(Object.values(MEMBER_REPOST_CODES)).not.toContain('MEMBER_REPOST_BLOCKED');
    });

    it("a post whose override says no is refused (403), and the author's other posts are not", async () => {
      const err = await refusedWith(reposts.repost(P(8), 'rp'));
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.notAllowed);
    });
  });

  describe('a repost of a personal post', () => {
    it('reaches the ACCEPTED followers of the reposter only, minus every block', async () => {
      for (const u of ['fo', 'fp', 'fa', 'sb', 'sr', 'out']) {
        expect(await sees(P(1), u)).toBe(u === 'fa'); // fa follows the author already
      }
      const result = await reposts.repost(P(1), 'rp');
      expect(await sees(P(1), 'fo')).toBe(true);
      expect(await sees(P(1), 'fp')).toBe(false); // a request is not a follow
      expect(await sees(P(1), 'sb')).toBe(false); // sb blocked the author
      expect(await sees(P(1), 'sr')).toBe(false); // the reposter blocked sr; the row was left
      expect(await sees(P(1), 'out')).toBe(false);
      // "Tout" stays a feed of spaces (decision 5): the repost does not open it there.
      expect(await sees(P(1), 'fo', false)).toBe(false);
      // The answer carries no count of who was reached.
      expect(result).toEqual({ postId: P(1) });
      // ONLY THE NEWLY REACHED ARE TOLD (D38): not fa, who already saw it as au's follower.
      expect(told).toEqual([
        expect.objectContaining({
          type: MEMBER_REPOST_NOTIFICATION,
          postId: P(1),
          actorId: 'rp',
          recipientIds: ['fo'],
        }),
      ]);
    });

    it('a second repost of the same post is a 409, telling nobody', async () => {
      const err = await refusedWith(reposts.repost(P(1), 'rp'));
      expect(err.getStatus()).toBe(409);
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.already);
      expect(told).toEqual([]);
    });

    it('the card offers what the write accepts, and names the reposter to a follower only', async () => {
      const ids = POSTS.map((p) => p.id);
      const forRp = await memberRepostContext(ds.manager, ids, 'rp');
      expect([...forRp.mine]).toEqual([P(1)]);
      expect([...forRp.repostable].sort()).toEqual([
        P(9),
        P(10),
        P(11),
        P(12),
        P(13),
        P(14),
        P(15),
        P(16),
        P(17),
        P(18),
        P(19),
        P(20),
        P(21),
        // The list's post (owner, 2026-11-02); never the members-only association's, P(22).
        P(23),
        P(24),
      ]);
      const forFo = await memberRepostContext(ds.manager, [P(1)], 'fo');
      expect(forFo.reposters.get(P(1))).toEqual([{ id: 'rp', name: 'rp X' }]);
      const forOut = await memberRepostContext(ds.manager, [P(1)], 'out');
      expect(forOut.reposters.get(P(1))).toBeUndefined();
      const forAu = await memberRepostContext(ds.manager, [P(1), P(8)], 'au');
      expect(forAu.consent.get(P(1))).toEqual({ override: null, effective: true });
      expect(forAu.consent.get(P(8))).toEqual({ override: false, effective: false });
    });

    it('NO CHAIN: a reader who sees it only through a repost may not repost it, and the card offers none', async () => {
      // fo sees P(1) only because rp, whom fo follows, reposted it.
      expect(await sees(P(1), 'fo')).toBe(true);
      const err = await refusedWith(reposts.repost(P(1), 'fo'));
      expect(err.getStatus()).toBe(404);
      expect(await repostRows(P(1))).toEqual(['rp']);
      const forFo = await memberRepostContext(ds.manager, [P(1)], 'fo');
      expect(forFo.repostable.has(P(1))).toBe(false);
      // fa sees it first-hand (fa follows its author): the repost stays open to fa.
      const forFa = await memberRepostContext(ds.manager, [P(1)], 'fa');
      expect(forFa.repostable.has(P(1))).toBe(true);
    });

    it('NO SECOND HOP: a reader who sees a personal post only through a carrier may not repost it (review of #2965)', async () => {
      // gx's P(4) reaches rp only because A1, whose audience rp is in, republished it (D38b).
      await q(
        `INSERT INTO post_republications ("postId", "associationId", "republishedBy") VALUES ($1, $2, 'gx')`,
        [P(4), A1]
      );
      try {
        expect(await sees(P(4), 'rp')).toBe(true);
        const err = await refusedWith(reposts.repost(P(4), 'rp'));
        expect(err.getStatus()).toBe(404);
        expect(codeOf(err)).toBe('POST_NOT_FOUND');
        expect(await repostRows(P(4))).toEqual([]);
        const forRp = await memberRepostContext(ds.manager, [P(4)], 'rp');
        expect(forRp.repostable.has(P(4))).toBe(false);
      } finally {
        await q(`DELETE FROM post_republications WHERE "postId" = $1`, [P(4)]);
      }
    });

    it('HIDING THE ORIGINAL REMOVES EVERY REPOST, and the followers lose it', async () => {
      await q(`INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, 'fa')`, [P(1)]);
      await q(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [P(1)]);
      const dropped = await dropRepublicationsOf(ds.manager, P(1));
      expect(dropped.memberReposts).toBe(2);
      expect(await repostRows(P(1))).toEqual([]);
      expect(await sees(P(1), 'fo')).toBe(false);
    });

    it('before its first announce, the newly reached are told at the repost (the sweep tells followers only)', async () => {
      await reposts.repost(P(13), 'rp');
      expect(told[0]?.recipientIds).toEqual(['fo']);
    });
  });

  describe("a repost of an ENTITY post (Q2): no consent, the reposter's accepted followers only", () => {
    it('announced: widens to the accepted followers, tells the newly reached', async () => {
      expect(await sees(P(11), 'fo')).toBe(false);
      await reposts.repost(P(11), 'rp');
      expect(await sees(P(11), 'fo')).toBe(true);
      expect(await sees(P(11), 'fp')).toBe(false);
      // An entity post's author is no block's subject: sb blocked au, the officer, and still sees it.
      expect(await sees(P(11), 'sb')).toBe(true);
      expect(told[0]?.recipientIds).toEqual(['fa', 'fo', 'sb']);
    });

    it('a cross-space reader reached ONLY through the repost finds it in Suivis, never in Associations (owner, 2026-11-02)', async () => {
      // The two feed arms as `listPosts` composes them: Associations admits what associations
      // publish or republish and asks the predicate WITHOUT member reposts; Suivis admits what a
      // followed person reposted and asks the whole predicate. fo (Gardanne) shares no space with
      // A1 and follows rp, who reposted P(11) in the test above.
      const inAssociations = async (reader: string): Promise<boolean> =>
        (
          await q(
            `SELECT 1 FROM posts WHERE posts.id = $1 AND ${inAssociationsFeedSql('$2')}
               AND ${postVisibleToViewerSql('posts', '$2', { memberReposts: false })}`,
            [P(11), reader]
          )
        ).length === 1;
      const inSuivis = async (reader: string): Promise<boolean> =>
        (
          await q(
            `SELECT 1 FROM posts ${followedRepostLateralSql('$1', '$2')}
              WHERE posts.id = $3 AND ${MEMBER_REPOSTED_BY_FOLLOWED_SQL}
                AND ${postVisibleToViewerSql('posts', '$2')}`,
            [['rp'], reader, P(11)]
          )
        ).length === 1;
      expect(await repostRows(P(11))).toContain('rp');
      expect(await inSuivis('fo')).toBe(true);
      expect(await inAssociations('fo')).toBe(false);
      // A reader of A1's own space still finds it in Associations: the arm lost the repost door only.
      expect(await inAssociations('rp')).toBe(true);
    });

    it('not yet announced: tells nobody now - the sweep will tell everyone who sees it', async () => {
      await reposts.repost(P(12), 'rp');
      expect(told).toEqual([]);
      expect(await sees(P(12), 'fo')).toBe(true);
    });

    it('its consent cannot be set: not the author is a 404, the author a 400', async () => {
      expect((await refusedWith(reposts.setPostConsent(P(11), 'rp', false))).getStatus()).toBe(404);
      const err = await refusedWith(reposts.setPostConsent(P(11), 'au', false));
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.notAuthor);
    });
  });

  describe('consent', () => {
    it('the account setting is ON with no row; OFF refuses, and removes what it no longer covers', async () => {
      expect(await reposts.accountConsent('nc')).toEqual({ allowReposts: true });
      await reposts.repost(P(9), 'rp');
      await reposts.repost(P(10), 'rp');
      const off = await reposts.setAccountConsent('nc', false);
      expect(off).toEqual({ allowReposts: false, removed: 1 });
      expect(await repostRows(P(9))).toEqual([]);
      expect(await repostRows(P(10))).toEqual(['rp']); // its override says yes
      expect(await sees(P(9), 'fo')).toBe(false);
      const err = await refusedWith(reposts.repost(P(9), 'rp'));
      expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.notAllowed);
      expect(await reposts.accountConsent('nc')).toEqual({ allowReposts: false });
    });

    it('the per-post override works both ways', async () => {
      // OFF on a post the account allows: refused, and its reposts go.
      await reposts.repost(P(15), 'rp');
      const off = await reposts.setPostConsent(P(15), 'au', false);
      expect(off).toEqual({ override: false, effective: false, removed: 1 });
      expect(codeOf(await refusedWith(reposts.repost(P(15), 'rp')))).toBe(
        MEMBER_REPOST_CODES.notAllowed
      );
      // ON on a post of an account that said no: accepted.
      await reposts.setPostConsent(P(15), 'au', null);
      expect(await reposts.repost(P(15), 'rp')).toEqual(expect.objectContaining({ postId: P(15) }));
      expect(await repostRows(P(10))).toEqual(['rp']); // nc's override ON, account OFF
      // Back to following the account setting, which is OFF for nc: the repost goes.
      const back = await reposts.setPostConsent(P(10), 'nc', null);
      expect(back).toEqual({ override: null, effective: false, removed: 1 });
    });

    it('only the author sets a post override (404 for anyone else)', async () => {
      expect((await refusedWith(reposts.setPostConsent(P(15), 'rp', true))).getStatus()).toBe(404);
    });
  });

  describe('NEVER THE POST OF A MEMBERS-ONLY ENTITY OR OF AN UNLISTED TYPE; A LIST IS LISTED (owner, 2026-11-02)', () => {
    /** Runs `body` with the list A4 renamed to a type nobody listed, then puts it back. */
    async function asUnlistedType(body: () => Promise<void>): Promise<void> {
      await q(`UPDATE associations SET type = 'club' WHERE id = $1`, [A4]);
      try {
        await body();
      } finally {
        await q(`UPDATE associations SET type = 'list' WHERE id = $1`, [A4]);
      }
    }

    it('the write refuses it with the 404 of a post not seen, and writes nothing', async () => {
      const unseen = await refusedWith(reposts.repost(P(4), 'rp'));
      const refusedLikeUnseen = async (id: string) => {
        // rp sees it first-hand, as a member: only the rule refuses it.
        expect(await sees(id, 'rp')).toBe(true);
        const err = await refusedWith(reposts.repost(id, 'rp'));
        expect(err.getStatus()).toBe(404);
        expect(err.getResponse()).toEqual(unseen.getResponse());
        expect(await repostRows(id)).toEqual([]);
      };
      await refusedLikeUnseen(P(22));
      await asUnlistedType(() => refusedLikeUnseen(P(23)));
      expect(told).toEqual([]);
    });

    it("a LIST's post is reposted like an association's, and reaches the reposter's followers", async () => {
      expect(await sees(P(23), 'fo')).toBe(false);
      await expect(reposts.repost(P(23), 'rp')).resolves.toEqual({ postId: P(23) });
      expect(await sees(P(23), 'fo')).toBe(true);
      // Announced already: rp's accepted followers who could not see it - never sr (rp blocked
      // them) nor fp (a pending request).
      expect(told).toEqual([
        expect.objectContaining({
          type: 'member_repost',
          postId: P(23),
          recipientIds: ['fa', 'fo', 'sb'],
        }),
      ]);
      await reposts.unrepost(P(23), 'rp');
      expect(await sees(P(23), 'fo')).toBe(false);
      expect(await repostRows(P(23))).toEqual([]);
    });

    it('the card offers a repost of a list post, never of a members-only or an unlisted one', async () => {
      const forRp = await memberRepostContext(ds.manager, [P(18), P(22), P(23)], 'rp');
      expect([...forRp.repostable].sort()).toEqual([P(18), P(23)].sort());
      await asUnlistedType(async () => {
        const unlisted = await memberRepostContext(ds.manager, [P(18), P(22), P(23)], 'rp');
        expect([...unlisted.repostable]).toEqual([P(18)]);
      });
    });

    it('a row of a post a repost may not carry carries nothing, names nobody, and is not deleted', async () => {
      await q(`INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, 'rp'), ($2, 'rp')`, [
        P(22),
        P(23),
      ]);
      const carriesNothing = async (id: string) => {
        expect(await sees(id, 'fo')).toBe(false);
        expect(
          (await memberRepostContext(ds.manager, [id], 'fo')).reposters.get(id)
        ).toBeUndefined();
        expect(await repostRows(id)).toEqual(['rp']);
      };
      await carriesNothing(P(22));
      await asUnlistedType(() => carriesNothing(P(23)));
      // Back on the list, the same row carries again: read from state, never stored.
      expect(await sees(P(23), 'fo')).toBe(true);
      // Read from state: the members-only association addresses a space, and the row carries again.
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ISMIN', 'saint-etienne')`,
        [A3]
      );
      expect(await sees(P(22), 'fo')).toBe(true);
      await q(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A3]);
      expect(await sees(P(22), 'fo')).toBe(false);
      await q(`DELETE FROM member_reposts WHERE "postId" = ANY($1::uuid[])`, [[P(22), P(23)]]);
    });

    it("the write's newly-reached set repeats the rule, so a rule removed after its check pushes nobody", async () => {
      const newly = async (postId: string): Promise<string[]> =>
        ((await q(NEWLY_REACHED_BY_MEMBER_REPOST_SQL, [postId, 'rp'])) as { id: string }[])
          .map((r) => r.id)
          .sort();
      // The members-only association, and the list renamed to an unlisted type: nobody, though
      // fo, fa and sb cannot see them. The list itself reaches them.
      expect(await newly(P(22))).toEqual([]);
      expect(await newly(P(23))).toEqual(['fa', 'fo', 'sb']);
      await asUnlistedType(async () => {
        expect(await newly(P(23))).toEqual([]);
      });
      // Read from state in the SAME statement as the "before": with a rule, A3's post reaches them.
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ISMIN', 'saint-etienne')`,
        [A3]
      );
      expect(await newly(P(22))).toEqual(['fa', 'fo', 'sb']);
      // The officer removes it - as if between the write's refusal check and this read.
      await q(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A3]);
      expect(await newly(P(22))).toEqual([]);
    });
  });

  describe("TOLD ONCE, EVER, AND ONLY THE AUDIENCE'S FEEDS DROPPED", () => {
    async function notices(postId: string): Promise<string[]> {
      const rows: { recipientId: string }[] = await q(
        `SELECT "recipientId" FROM member_repost_notices WHERE "postId" = $1 ORDER BY 1`,
        [postId]
      );
      return rows.map((r) => r.recipientId);
    }

    it('repost, take back, repost: the newly reached are told the first time only', async () => {
      await reposts.repost(P(20), 'rp');
      expect(told.map((t) => t.recipientIds)).toEqual([['fo']]);
      expect(await notices(P(20))).toEqual(['fo']);
      for (let i = 0; i < 3; i++) {
        await reposts.unrepost(P(20), 'rp');
        await reposts.repost(P(20), 'rp');
      }
      // fo is newly reached on every loop - the visibility came back - and told nothing again.
      expect(told).toHaveLength(1);
      expect(await notices(P(20))).toEqual(['fo']);
    });

    it("a repost drops the reposter's, their ACCEPTED followers' and the author's pages, and nobody else's", async () => {
      await reposts.unrepost(P(20), 'rp');
      // rp and fo, fa, sb, sr; and au, whose card counts the reposts (`repostCount`).
      expect(cachedReaders()).toEqual(['fp', 'out']);
      refillCache();
      await reposts.repost(P(20), 'rp');
      expect(cachedReaders()).toEqual(['fp', 'out']);
    });

    it("a repost of an ENTITY post leaves its officer's pages alone: that card counts nothing", async () => {
      await reposts.unrepost(P(11), 'rp').catch(() => undefined);
      refillCache();
      await reposts.repost(P(11), 'rp');
      expect(cachedReaders()).toEqual(['fp', 'out', 'au']);
      refillCache();
      await reposts.unrepost(P(11), 'rp');
      expect(cachedReaders()).toEqual(['fp', 'out', 'au']);
      await reposts.repost(P(11), 'rp');
    });

    it("a consent change drops the author's pages and the removed reposts' audiences only", async () => {
      await reposts.setPostConsent(P(20), 'au', false);
      // au (their consent on the card) and rp's audience, whose repost went.
      expect(cachedReaders()).toEqual(['fp', 'out']);
      refillCache();
      await reposts.setPostConsent(P(20), 'au', null);
      // Nothing removed: the author and their accepted followers (fa), whose offer reads the consent.
      expect(cachedReaders()).toEqual(['rp', 'fo', 'fp', 'sb', 'sr', 'out']);
    });

    it('a reader told before migration 123 is recorded by its backfill, and not told again', async () => {
      await q(
        `INSERT INTO post_notifications ("recipientId", type, "postId", "actorId") VALUES ('fo', $1, $2, 'rp')`,
        [MEMBER_REPOST_NOTIFICATION, P(21)]
      );
      await q(migration('123_member_repost_notices.sql'));
      // A replay writes nothing more.
      await q(migration('123_member_repost_notices.sql'));
      expect(await notices(P(21))).toEqual(['fo']);
      await reposts.repost(P(21), 'rp');
      expect(told).toEqual([]);
      expect(await sees(P(21), 'fo')).toBe(true);
    });

    it('an entity post reposted BEFORE its announcement: the sweep records whom the repost reached, and no later repost tells them again', async () => {
      await reposts.repost(P(24), 'rp');
      expect(told).toEqual([]); // not announced yet: the sweep will tell them
      // The sweep, as `PostAnnounceScheduler.stampAndReadRecipients` runs it: ONE statement.
      const audience: { id: string }[] = await q(ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL, [
        P(24),
      ]);
      const recipientIds = audience.map((r) => r.id);
      expect(recipientIds).toEqual(expect.arrayContaining(['fo', 'fa', 'sb', 'rp']));
      await q(`UPDATE posts SET "feedNotifiedAt" = now() WHERE id = $1`, [P(24)]);
      // Only the readers who see it through the repost alone; rp sees it first-hand.
      expect(await notices(P(24))).toEqual(['fa', 'fo', 'sb']);
      // A take-back makes them newly reached again; the ledger keeps them from a second notice.
      await reposts.unrepost(P(24), 'rp');
      await reposts.repost(P(24), 'rp');
      expect(told).toEqual([]);
      // A replay of the sweep's statement adds nothing.
      await q(ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL, [P(24)]);
      expect(await notices(P(24))).toEqual(['fa', 'fo', 'sb']);
    });

    it('the sweep records EXACTLY the readers it hands the bell through a repost: with the repost gone, neither', async () => {
      // The take-back the two-statement version could interleave: whatever the statement's snapshot
      // holds, the recipients and the ledger agree, because they are read from the same one.
      await q(`UPDATE posts SET "feedNotifiedAt" = NULL WHERE id = $1`, [P(24)]);
      await q(`DELETE FROM member_repost_notices WHERE "postId" = $1`, [P(24)]);
      await reposts.unrepost(P(24), 'rp');
      const without: { id: string }[] = await q(ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL, [
        P(24),
      ]);
      expect(without.map((r) => r.id)).not.toContain('fo');
      expect(await notices(P(24))).toEqual([]);
      await reposts.repost(P(24), 'rp');
      const withRepost: { id: string }[] = await q(
        ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL,
        [P(24)]
      );
      const reachedThroughRepost = withRepost
        .map((r) => r.id)
        .filter((id) => !without.some((w) => w.id === id))
        .sort();
      expect(reachedThroughRepost).toEqual(['fa', 'fo', 'sb']);
      expect(await notices(P(24))).toEqual(reachedThroughRepost);
      await q(`UPDATE posts SET "feedNotifiedAt" = now() WHERE id = $1`, [P(24)]);
    });

    it('Suivis admits and places a row at the latest followed repost that still carries it, in ONE lateral', async () => {
      const followed = async (reader: string): Promise<{ id: string; at: Date }[]> =>
        q(
          `SELECT posts.id, ${FOLLOWED_REPOST_AT} AS at FROM posts
             ${followedRepostLateralSql('$1', '$2')}
            WHERE ${MEMBER_REPOSTED_BY_FOLLOWED_SQL} AND posts.id = $3`,
          [['rp'], reader, P(21)]
        );
      const repostedAt: { repostedAt: Date }[] = await q(
        `SELECT "repostedAt" FROM member_reposts WHERE "postId" = $1 AND "reposterId" = 'rp'`,
        [P(21)]
      );
      expect(await followed('fo')).toEqual([{ id: P(21), at: repostedAt[0].repostedAt }]);
      // The reposter blocked sr: the repost carries nothing to sr, so it neither admits nor dates.
      expect(await followed('sr')).toEqual([]);
      // A muted reposter carries nothing.
      await q(`INSERT INTO user_moderation ("userId", "isMuted") VALUES ('rp', true)`);
      expect(await followed('fo')).toEqual([]);
      await q(`DELETE FROM user_moderation WHERE "userId" = 'rp'`);
    });
  });

  describe('the block and the erasure', () => {
    it('a block between reposter and author removes the reposts either made of the other', async () => {
      await reposts.repost(P(14), 'rp');
      expect(await severMemberRepostsBetween(ds.manager, 'au', 'rp')).toBeGreaterThanOrEqual(1);
      expect(await repostRows(P(14))).toEqual([]);
      // The entity post au wrote as A1 keeps rp's repost: blocking its officer tells nothing.
      expect(await repostRows(P(11))).toEqual(['rp']);
    });

    it('a block left behind by a failed severing opens nothing', async () => {
      await q(`INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, 'rp')`, [P(14)]);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('au', 'rp')`);
      expect(await sees(P(14), 'fo')).toBe(false);
      await q(`DELETE FROM user_blocks WHERE "blockerId" = 'au' AND "blockedId" = 'rp'`);
      await q(`DELETE FROM member_reposts WHERE "postId" = $1`, [P(14)]);
    });

    it("unrepost takes the caller's own repost back, and 404s on none", async () => {
      await reposts.repost(P(14), 'rp');
      expect(await reposts.unrepost(P(14), 'rp')).toEqual({ ok: true });
      expect((await refusedWith(reposts.unrepost(P(14), 'rp'))).getStatus()).toBe(404);
    });

    it('deleting the original removes every repost (the foreign key)', async () => {
      await reposts.repost(P(14), 'rp');
      await q(`DELETE FROM posts WHERE id = $1`, [P(14)]);
      expect(await repostRows(P(14))).toEqual([]);
    });
  });

  describe('A REPOST NEVER OUTLIVES WHAT ITS REPOSTER HOLDS (Opus review of #2859)', () => {
    /** Whether fo's bell shows its member-repost row about `postId` (`getNotifications`'s gate). */
    async function bellShows(postId: string): Promise<boolean> {
      const rows: unknown[] = await q(
        `SELECT 1 FROM post_notifications n
          WHERE n."recipientId" = 'fo' AND n."postId" = $1 AND ${bellRowShownSql('n')}`,
        [postId]
      );
      return rows.length > 0;
    }

    /** rp reposts `postId`; fo, who follows rp, is told and sees it, and the card names rp. */
    async function repostReachingFo(postId: string): Promise<void> {
      expect(await sees(postId, 'fo')).toBe(false);
      await reposts.repost(postId, 'rp');
      expect(told[0]?.recipientIds).toContain('fo');
      await q(
        `INSERT INTO post_notifications ("recipientId", type, "postId", "actorId") VALUES ('fo', $1, $2, 'rp')`,
        [MEMBER_REPOST_NOTIFICATION, postId]
      );
      expect(await sees(postId, 'fo')).toBe(true);
      expect(await bellShows(postId)).toBe(true);
      expect((await memberRepostContext(ds.manager, [postId], 'fo')).reposters.get(postId)).toEqual(
        [{ id: 'rp', name: 'rp X' }]
      );
    }

    /** The row is still there, and reaches nobody: no sight, no bell preview, no name on the card. */
    async function reachesNobody(postId: string): Promise<void> {
      expect(await repostRows(postId)).toEqual(['rp']);
      for (const u of ['fo', 'sb']) expect(await sees(postId, u)).toBe(false);
      expect(await bellShows(postId)).toBe(false);
      expect(
        (await memberRepostContext(ds.manager, [postId], 'fo')).reposters.get(postId)
      ).toBeUndefined();
    }

    it('the author removes the reposter from their followers: the repost reaches nobody', async () => {
      await repostReachingFo(P(16));
      await q(`DELETE FROM user_follows WHERE "followerUserId" = 'rp' AND "followedUserId" = 'gy'`);
      await reachesNobody(P(16));
      expect(await sees(P(16), 'fo')).toBe(false);
    });

    it('the reposter unfollows the author: the repost reaches nobody', async () => {
      await repostReachingFo(P(17));
      await q(`DELETE FROM user_follows WHERE "followerUserId" = 'rp' AND "followedUserId" = 'gz'`);
      await reachesNobody(P(17));
      expect(await sees(P(17), 'fo')).toBe(false);
    });

    it('the reposter leaves a members-only association: its post reposted reaches nobody', async () => {
      await repostReachingFo(P(18));
      await q(`DELETE FROM association_members WHERE "associationId" = $1 AND "userId" = 'rp'`, [
        A2,
      ]);
      await reachesNobody(P(18));
      expect(await sees(P(18), 'fo')).toBe(false);
    });

    it('a MUTED reposter carries nothing while restricted, and carries again once lifted', async () => {
      await repostReachingFo(P(19));
      await q(`INSERT INTO user_moderation ("userId", "isMuted") VALUES ('rp', true)`);
      await reachesNobody(P(19));
      await q(`DELETE FROM user_moderation WHERE "userId" = 'rp'`);
      expect(await sees(P(19), 'fo')).toBe(true);
    });

    it('the bell gate holds every POST-BOUND type to the same sight, and leaves the others alone (review of #2965)', async () => {
      await q(
        `INSERT INTO post_notifications ("recipientId", type, "postId", "actorId") VALUES
           ('fo', 'comment', $1, 'gy'), ('fo', 'follow_request', '', 'gy')`,
        [P(16)]
      );
      const shown = async (type: string): Promise<number> =>
        (
          (await q(
            `SELECT 1 FROM post_notifications n WHERE n."recipientId" = 'fo' AND n.type = $1
                AND ${bellRowShownSql('n')}`,
            [type]
          )) as unknown[]
        ).length;
      // fo no longer sees P(16): a comment about it is not served either.
      expect(await sees(P(16), 'fo')).toBe(false);
      expect(await shown('comment')).toBe(0);
      // A row bound to no post is not the gate's to judge.
      expect(await shown('follow_request')).toBe(1);
    });
  });
  describe('THE AUTHOR SEES WHO REPOSTED, AND REMOVES ONE REPOST (owner, 2026-11-02)', () => {
    const POST = P(25);
    /**
     * Reposters whose row stays and whom the author is never shown: a review-cohort account, a
     * block either way (b1 blocked au; au blocked nc), a muted account (b2), and one who lost
     * first-hand access (gy, who stopped following au).
     */
    const HIDDEN = [REVIEW_A, 'b1', 'nc', 'b2', 'gy'];
    const rowsWith = (...listed: string[]) => [...HIDDEN, ...listed].sort();

    async function noticeCount(): Promise<number> {
      const rows: { n: number }[] = await q(
        `SELECT count(*)::int AS n FROM member_repost_notices WHERE "postId" = $1`,
        [POST]
      );
      return rows[0]?.n ?? 0;
    }

    beforeAll(async () => {
      await q(
        `INSERT INTO posts (id, "authorId", markdown, "feedNotifiedAt") VALUES ($1, 'au', 'post 25', now())`,
        [POST]
      );
      // A store reviewer, on au's space but in a world of its own: its row is written by hand, the
      // write would refuse it.
      await q(
        `INSERT INTO users (id, campus, cursus, "firstName", "lastName")
           VALUES ($1, 'saint-etienne', '[{"formation":"ICM","promo":2024}]', 'R', 'X')`,
        [REVIEW_A]
      );
      // rp (shares au's space), then fa (au's accepted follower), then b1 (shares au's space).
      // gy sees it as au's accepted follower, until the follow goes below.
      await q(
        `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES ('gy', 'au', 'accepted')`
      );
      for (const reposter of ['rp', 'fa', 'b1', 'nc', 'b2', 'gy']) {
        await reposts.repost(POST, reposter);
      }
      await q(`INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, $2)`, [
        POST,
        REVIEW_A,
      ]);
      // Blocks between au and b1 (b1 -> au) and au and nc (au -> nc), the rows left behind (a
      // severing that did not run).
      await q(
        `INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('b1', 'au'), ('au', 'nc')`
      );
      // b2 is muted; gy no longer follows au, so no longer sees the post first-hand.
      await q(`INSERT INTO user_moderation ("userId", "isMuted") VALUES ('b2', true)`);
      await q(`DELETE FROM user_follows WHERE "followerUserId" = 'gy' AND "followedUserId" = 'au'`);
    });

    afterAll(async () => {
      await q(
        `DELETE FROM user_blocks WHERE ("blockerId", "blockedId") IN (('b1', 'au'), ('au', 'nc'))`
      );
      await q(`DELETE FROM user_moderation WHERE "userId" = 'b2'`);
    });

    it('lists the reposters newest first, minus a block either way, the muted, the stale and the review cohort', async () => {
      const list = await reposts.reposters(POST, 'au', 100, undefined);
      expect(list.map((e) => e.userId)).toEqual(['fa', 'rp']);
      // The rows the list leaves out are still there: the list reads, it does not clean.
      expect(await repostRows(POST)).toEqual(rowsWith('fa', 'rp'));
      // The card's count is the list's, on the author's card only.
      const forAu = await memberRepostContext(ds.manager, [POST, P(11)], 'au');
      expect(forAu.reposterCount.get(POST)).toBe(2);
      expect(forAu.reposterCount.has(P(11))).toBe(false); // an entity post au wrote
      const forRp = await memberRepostContext(ds.manager, [POST], 'rp');
      expect(forRp.reposterCount.has(POST)).toBe(false);
    });

    it('pages by cursor, every row once, and refuses a cursor it did not write', async () => {
      const first = await reposts.reposters(POST, 'au', 1, undefined);
      expect(first.map((e) => e.userId)).toEqual(['fa']);
      const second = await reposts.reposters(POST, 'au', 1, first[0].cursor);
      expect(second.map((e) => e.userId)).toEqual(['rp']);
      expect(await reposts.reposters(POST, 'au', 1, second[0].cursor)).toEqual([]);
      const err = await refusedWith(reposts.reposters(POST, 'au', 1, 'not-a-cursor'));
      expect(err.getStatus()).toBe(400);
    });

    it('is a 404 to anyone but the author of a personal, non-anonymous post', async () => {
      for (const [postId, actor] of [
        [POST, 'rp'], // a reposter
        [POST, 'fa'], // a follower of the author
        [P(11), 'au'], // the officer who wrote an entity post
        [P(2), 'au'], // an anonymous post
        [P(99), 'au'], // no such post
      ]) {
        const err = await refusedWith(reposts.reposters(postId, actor, 100, undefined));
        expect(err.getStatus()).toBe(404);
        expect(codeOf(err)).toBe('POST_NOT_FOUND'); // the 404 of a post not seen: the same answer as a post that is not there, it confirms nothing
        const del = await refusedWith(reposts.removeRepostAsAuthor(postId, actor, 'rp'));
        expect(del.getStatus()).toBe(404);
        expect(codeOf(del)).toBe('POST_NOT_FOUND');
      }
      expect(await repostRows(POST)).toEqual(rowsWith('fa', 'rp'));
    });

    it('removes ONE repost: the others and the reach they give stay, nobody is told', async () => {
      expect(await sees(POST, 'fo')).toBe(true); // through rp's repost
      const before = await noticeCount();
      expect(await reposts.removeRepostAsAuthor(POST, 'au', 'fa')).toEqual({ ok: true });
      expect(await repostRows(POST)).toEqual(rowsWith('rp'));
      expect(await sees(POST, 'fo')).toBe(true);
      expect((await reposts.reposters(POST, 'au', 100, undefined)).map((e) => e.userId)).toEqual([
        'rp',
      ]);
      // The removed reposter is not told; the ledger of who was told is left as it was.
      expect(told).toEqual([]);
      expect(await noticeCount()).toBe(before);
      // The author's and the removed reposter's pages, and their accepted followers' (fa, of au).
      expect(cachedReaders()).toEqual(['rp', 'fo', 'fp', 'sb', 'sr', 'out']);
      // A plain delete: fa may repost it again while the author consents.
      const forFa = await memberRepostContext(ds.manager, [POST], 'fa');
      expect(forFa.mine.has(POST)).toBe(false);
      expect(forFa.repostable.has(POST)).toBe(true);
    });

    it('a repost the list does not show cannot be removed: ONE typed 404, the row left', async () => {
      for (const reposter of ['fa', 'nobody', ...HIDDEN]) {
        const err = await refusedWith(reposts.removeRepostAsAuthor(POST, 'au', reposter));
        expect(err.getStatus()).toBe(404);
        expect(codeOf(err)).toBe(MEMBER_REPOST_CODES.notListed);
      }
      expect(await repostRows(POST)).toEqual(rowsWith('rp'));
    });

    it("removing the last listed repost takes the post out of that reposter's audience", async () => {
      await reposts.removeRepostAsAuthor(POST, 'au', 'rp');
      expect(await sees(POST, 'fo')).toBe(false);
      expect(await reposts.reposters(POST, 'au', 100, undefined)).toEqual([]);
      expect((await memberRepostContext(ds.manager, [POST], 'au')).reposterCount.get(POST)).toBe(0);
    });
  });
});
