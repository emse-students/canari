/**
 * A POST OPENS BY ITS LINK (owner, 2026-12-23) - against a REAL PostgreSQL, migrations 071 to 078,
 * 114, 121 and 132 included. docs/wiki/decisions/2026-12-23/posts-open-by-link.md.
 *
 * The link door (`postLinkDoorSql`) is ORed over the audience predicate by the BY-ID callers alone
 * (`linkDoor: true`): the read of a post, a reaction, a comment, a vote, a republication, a report.
 * This file proves both halves on real rows:
 * - by id, a signed-in student outside the audience opens the post, reacts, comments and votes, a
 *   Gardanne association manager reaches a Saint-Etienne association post to republish it;
 * - everywhere the door is NOT asked (the audience predicate a feed, a search, a profile list and a
 *   fan-out read, a mention's recipients) the same reader still sees nothing.
 * and the terms the door keeps: "Entre etudiants" (staff stay out), a block, moderation's hide, a
 * live replay, an expired reel, a review account's side, a named reader's grant limits.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- post-link-door
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import type { EntityManager } from 'typeorm';
import { readPostOpenVerdict, type OpenablePost } from './post-openable';
import { PostNotificationsService } from './post-notifications.service';
import { postVisibleToViewerSql } from '../spaces/reader-spaces';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

const ICM_SE = [{ formation: 'ICM', promo: 2024 }];
const ISMIN_GA = [{ formation: 'ISMIN', promo: 2024 }];

/** The cast. Readable ids on purpose: a failure names a role, never a uuid. */
const USERS: Record<string, { campus: string; cursus: unknown[]; posts?: string[] }> = {
  author: { campus: 'saint-etienne', cursus: ICM_SE },
  member: { campus: 'saint-etienne', cursus: ICM_SE },
  // Gardanne, no space in common with the author, no follow: outside every post's audience.
  outsider: { campus: 'gardanne', cursus: ISMIN_GA },
  // Staff of Gardanne with no cursus: not a student.
  staffOutside: { campus: 'gardanne', cursus: [], posts: ['EMSE'] },
  // Gardanne, manager of the republishing association.
  miprodManager: { campus: 'gardanne', cursus: ISMIN_GA },
  blockedByAuthor: { campus: 'gardanne', cursus: ISMIN_GA },
  // A STUDENT holding a read grant on the Saint-Etienne ICM cell.
  grantee: { campus: 'gardanne', cursus: ISMIN_GA },
  // STAFF (no cursus) holding the same grant: the population grants exist for.
  staffGrantee: { campus: 'gardanne', cursus: [], posts: ['EMSE'] },
  // Reached through a member repost: follows `member`, who reposted the personal post.
  repostReached: { campus: 'gardanne', cursus: ISMIN_GA },
  // A moderator outside the audience (journaled when they read as one).
  modOutside: { campus: 'gardanne', cursus: ISMIN_GA },
  reviewer: { campus: 'saint-etienne', cursus: [] },
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P_PERSONAL = id(801);
const P_STUDENTS_ONLY = id(802);
const P_HIDDEN = id(803);
const P_SCHEDULED = id(804);
const P_REPLAY = id(805);
const P_REEL_DEAD = id(806);
const P_ASSO = id(807);
const P_ASSO_STUDENTS_ONLY = id(808);
const P_REVIEW = id(809);
const MITV = id(811);
const MIPROD = id(812);

maybe('a post opens by its link, and only by its link, against PostgreSQL', () => {
  const schema = `post_link_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  let manager: EntityManager;

  const row = async (postId: string): Promise<OpenablePost> =>
    (
      await client.query(
        `SELECT id, "authorId", "associationId", anonymous, "hiddenByModeration", "scheduledAt",
                kind, "expiresAt" FROM posts WHERE id = $1`,
        [postId]
      )
    ).rows[0];

  /** The gate's refusal for one reader, with or without the link door. */
  const gate = async (
    postId: string,
    viewerId: string,
    intent: 'READ_OR_REACT' | 'COMMENT' | 'VOTE',
    linkDoor: boolean
  ) =>
    (await readPostOpenVerdict(manager, await row(postId), { viewerId, linkDoor }, intent)).refusal;

  /** The audience predicate, as a list asks it (no door) or a by-id caller does. */
  const sees = async (
    postId: string,
    viewerId: string,
    opts: Parameters<typeof postVisibleToViewerSql>[2] = {}
  ): Promise<boolean> =>
    (
      await client.query(
        `SELECT ${postVisibleToViewerSql('posts', '$2', opts)} AS visible FROM posts WHERE posts.id = $1`,
        [postId, viewerId]
      )
    ).rows[0].visible === true;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, formation varchar,
        "displayName" varchar, "firstName" varchar, "lastName" varchar, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', "isBDE" boolean NOT NULL DEFAULT false,
        archived boolean NOT NULL DEFAULT false, "parentAssociationId" uuid,
        "logoUrl" varchar);
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
        "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb, anonymous boolean NOT NULL DEFAULT false,
        "hiddenByModeration" boolean NOT NULL DEFAULT false, "scheduledAt" timestamp,
        kind varchar NOT NULL DEFAULT 'post', "expiresAt" timestamp,
        mentions text NOT NULL DEFAULT '', comments jsonb NOT NULL DEFAULT '[]');
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE user_follows ("followerUserId" varchar(255), "followedUserId" varchar(255),
        "createdAt" timestamp NOT NULL DEFAULT now(), id uuid NOT NULL DEFAULT gen_random_uuid());
      CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255));
      CREATE TABLE post_notifications (id serial PRIMARY KEY);
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid,
        "createdBy" varchar(255) NOT NULL DEFAULT 'it', "createdAt" timestamptz NOT NULL DEFAULT now());
      CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id uuid NOT NULL, association_id uuid NOT NULL);
      CREATE TABLE live_removed_viewers ("liveId" uuid, "viewerId" varchar(255));
    `);
    for (const name of [
      '071_spaces.sql',
      '072_drop_is_bde.sql',
      '073_republications.sql',
      '074_coorganise.sql',
      '078_read_grants.sql',
      '114_user_follow_status.sql',
      '121_member_reposts.sql',
      '132_read_grant_readers.sql',
    ]) {
      await client.query(migration(name));
    }
    await createModerationJournal(client);
    await client.query(
      `CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false)`
    );
    for (const [userId, u] of Object.entries(USERS)) {
      await client.query(
        `INSERT INTO users (id, campus, cursus, posts) VALUES ($1, $2, $3, $4::text[])`,
        [userId, u.campus, JSON.stringify(u.cursus), u.posts ?? []]
      );
    }
    await client.query(
      `INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('author', 'blockedByAuthor')`
    );
    // MiTV: an association whose audience is the campus of Saint-Etienne only. MiProd: Gardanne's.
    await client.query(`INSERT INTO associations (id, name) VALUES ($1, 'mitv'), ($2, 'miprod')`, [
      MITV,
      MIPROD,
    ]);
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus)
         VALUES ($1, NULL, 'saint-etienne'), ($2, NULL, 'gardanne')`,
      [MITV, MIPROD]
    );
    await client.query(
      `INSERT INTO association_members ("associationId", "userId", permissions) VALUES
         ($1, 'author', $3), ($2, 'miprodManager', $3)`,
      [MITV, MIPROD, AssociationPermissionFlag.POST_AS_ASSO]
    );
    // A named reader: a grant on the Saint-Etienne ICM cell, "voit les commentaires" off.
    await client.query(
      `INSERT INTO read_grants (user_id, campus, formation, granted_by)
         VALUES ('grantee', 'saint-etienne', 'ICM', 'it'), ('staffGrantee', 'saint-etienne', 'ICM', 'it')`
    );
    await client.query(
      `INSERT INTO posts (id, "authorId", "associationId", "studentsOnly", "hiddenByModeration",
                          "scheduledAt", kind, "expiresAt")
         VALUES ($1, 'author', NULL, false, false, NULL, 'post', NULL),
                ($2, 'author', NULL, true, false, NULL, 'post', NULL),
                ($3, 'author', NULL, false, true, NULL, 'post', NULL),
                ($4, 'author', NULL, false, false, now() + interval '1 day', 'post', NULL),
                ($5, 'author', NULL, false, false, NULL, 'replay', now() + interval '1 day'),
                ($6, 'author', NULL, false, false, NULL, 'reel', now() - interval '1 day'),
                ($7, 'author', $10, false, false, NULL, 'post', NULL),
                ($8, 'author', $10, true, false, NULL, 'post', NULL),
                ($9, 'reviewer', NULL, false, false, NULL, 'post', NULL)`,
      [
        P_PERSONAL,
        P_STUDENTS_ONLY,
        P_HIDDEN,
        P_SCHEDULED,
        P_REPLAY,
        P_REEL_DEAD,
        P_ASSO,
        P_ASSO_STUDENTS_ONLY,
        P_REVIEW,
        MITV,
      ]
    );
    manager = {
      query: (sql: string, params?: unknown[]) =>
        client.query(sql, params as unknown[]).then((r) => r.rows),
    } as unknown as EntityManager;
  });

  afterAll(async () => {
    delete process.env.SERVICE_ACCOUNT_USER_ID;
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  describe('a signed-in student outside the audience, by id', () => {
    it.each(['READ_OR_REACT', 'COMMENT', 'VOTE'] as const)(
      'opens a personal post (intent %s) - and without the door is refused as before',
      async (intent) => {
        expect(await gate(P_PERSONAL, 'outsider', intent, false)).toBe('not-found');
        expect(await gate(P_PERSONAL, 'outsider', intent, true)).toBeNull();
      }
    );

    it('opens a MiTV post restricted to Saint-Etienne, and a MiProd manager may republish it (grant-free, first-hand terms)', async () => {
      expect(await gate(P_ASSO, 'miprodManager', 'READ_OR_REACT', false)).toBe('not-found');
      expect(await gate(P_ASSO, 'miprodManager', 'READ_OR_REACT', true)).toBeNull();
      const republish = { readGrants: false, memberReposts: false } as const;
      expect(await sees(P_ASSO, 'miprodManager', republish)).toBe(false);
      expect(await sees(P_ASSO, 'miprodManager', { ...republish, linkDoor: true })).toBe(true);
    });

    it('is never admitted to a LIST: the audience predicate without the door sees nothing', async () => {
      for (const post of [P_PERSONAL, P_ASSO]) {
        expect(await sees(post, 'outsider')).toBe(false);
        expect(await sees(post, 'outsider', { followers: false })).toBe(false);
        expect(await sees(post, 'outsider', { linkDoor: true })).toBe(true);
      }
    });

    it("is not reached by a mention's recipients: the fan-out never passes the door", async () => {
      const kept = await new PostNotificationsService(
        {} as never,
        { manager } as never,
        {} as never,
        {} as never
      ).mentionRecipientsOf(
        await row(P_PERSONAL),
        'author',
        ['outsider', 'member'],
        'READ_OR_REACT'
      );
      expect(kept).toEqual(['member']);
    });
  });

  describe('what the link keeps closed', () => {
    it('"Entre etudiants": any student of any campus opens it, staff never do', async () => {
      expect(await gate(P_STUDENTS_ONLY, 'outsider', 'READ_OR_REACT', true)).toBeNull();
      expect(await gate(P_STUDENTS_ONLY, 'staffOutside', 'READ_OR_REACT', true)).toBe('not-found');
      expect(await gate(P_ASSO_STUDENTS_ONLY, 'outsider', 'COMMENT', true)).toBeNull();
      expect(await gate(P_ASSO_STUDENTS_ONLY, 'staffOutside', 'COMMENT', true)).toBe('not-found');
      // A post that is not students-only opens to staff by link.
      expect(await gate(P_PERSONAL, 'staffOutside', 'READ_OR_REACT', true)).toBeNull();
    });

    it('a block, a moderation hide, a scheduled post, a live replay and a dead reel stay refused', async () => {
      expect(await gate(P_PERSONAL, 'blockedByAuthor', 'READ_OR_REACT', true)).toBe('not-found');
      // Moderation's hide: a reader IN the audience is told (403), a link-only reader gets the 404 of a
      // post that is not there, so a hide is never confirmed to an id's holder.
      expect(await gate(P_HIDDEN, 'member', 'READ_OR_REACT', true)).toBe('hidden');
      expect(await gate(P_HIDDEN, 'outsider', 'READ_OR_REACT', true)).toBe('not-found');
      expect(await gate(P_SCHEDULED, 'outsider', 'READ_OR_REACT', true)).toBe('not-found');
      expect(await gate(P_REPLAY, 'outsider', 'READ_OR_REACT', true)).toBe('not-found');
      expect(await gate(P_REEL_DEAD, 'outsider', 'READ_OR_REACT', true)).toBe('not-found');
    });

    it("a review account's side of the boundary: the door never crosses it", async () => {
      process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
      try {
        expect(await gate(P_REVIEW, 'outsider', 'READ_OR_REACT', true)).toBe('not-found');
        expect(await gate(P_PERSONAL, 'reviewer', 'READ_OR_REACT', true)).toBe('not-found');
      } finally {
        delete process.env.SERVICE_ACCOUNT_USER_ID;
      }
      // With no cohort configured the same reader opens it: the term is the boundary and nothing else.
      expect(await gate(P_REVIEW, 'outsider', 'READ_OR_REACT', true)).toBeNull();
    });
  });

  describe('ONE RULE FOR EVERYONE (owner, 2026-12-23): a student and a staff reader holding the link', () => {
    it('a STUDENT has everything - a student who also holds a read grant included', async () => {
      for (const who of ['outsider', 'grantee']) {
        for (const post of [P_PERSONAL, P_ASSO]) {
          for (const intent of ['READ_OR_REACT', 'COMMENT', 'VOTE'] as const) {
            expect(await gate(post, who, intent, true)).toBeNull();
          }
        }
      }
    });

    it('a STAFF reader has everything too - read, react, comment, vote - with a grant or without', async () => {
      for (const who of ['staffGrantee', 'staffOutside']) {
        for (const post of [P_PERSONAL, P_ASSO]) {
          for (const intent of ['READ_OR_REACT', 'COMMENT', 'VOTE'] as const) {
            expect({ who, post, intent, refusal: await gate(post, who, intent, true) }).toEqual({
              who,
              post,
              intent,
              refusal: null,
            });
          }
        }
      }
    });

    it('a grant reader comments with no door too: the retired switch withholds nothing', async () => {
      expect(await gate(P_ASSO, 'grantee', 'COMMENT', false)).toBeNull();
    });
  });

  describe('a member repost is a hop, not a limit', () => {
    it("a student reached through a follow's repost holds the first-hand rights a total outsider holds with the link", async () => {
      await client.query(
        `INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, 'member')`,
        [P_PERSONAL]
      );
      await client.query(
        `INSERT INTO user_follows ("followerUserId", "followedUserId", status, "acceptedAt") VALUES ('repostReached', 'member', 'accepted', now())`
      );
      const firstHand = { readGrants: false, memberReposts: false } as const;
      try {
        // They see it natively through the repost, and the first-hand test refuses them natively ...
        expect(await sees(P_PERSONAL, 'repostReached')).toBe(true);
        expect(await sees(P_PERSONAL, 'repostReached', firstHand)).toBe(false);
        // ... and the link restores exactly what an outsider with the link has.
        expect(await sees(P_PERSONAL, 'repostReached', { ...firstHand, linkDoor: true })).toBe(
          true
        );
        expect(await sees(P_PERSONAL, 'outsider', { ...firstHand, linkDoor: true })).toBe(true);
      } finally {
        await client.query(`DELETE FROM user_follows WHERE "followerUserId" = 'repostReached'`);
        await client.query(`DELETE FROM member_reposts WHERE "postId" = $1`, [P_PERSONAL]);
      }
    });
  });

  describe('a moderator outside the audience, read by id', () => {
    it('is journaled as a moderation read even though the link door would admit them', async () => {
      const verdict = await readPostOpenVerdict(
        manager,
        await row(P_PERSONAL),
        { viewerId: 'modOutside', allowHidden: true, linkDoor: true },
        'READ_OR_REACT'
      );
      expect(verdict.refusal).toBeNull();
      const journal = await client.query(
        `SELECT 1 FROM moderation_journal WHERE act = 'moderation_read' AND "actorId" = 'modOutside'`
      );
      expect(journal.rows).toHaveLength(1);
    });
  });
});
