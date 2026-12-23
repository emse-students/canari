/**
 * REPUBLICATION AND PROPOSALS (D38), against a REAL PostgreSQL - migrations 071 to 073 included.
 *
 * `reader-spaces.integration.spec.ts` proves who SEES a republished post; this file drives the two
 * services that write one - `RepublicationsService` (the pull and the `repost` kind) and the generic
 * `ProposalsService` - through a real TypeORM connection, so the transactions, the row lock, the
 * unique index and the conditional updates are PostgreSQL's and not a fake's. The association
 * rights come from the members table (a stand-in for `mayAct` reading the same bit), and the
 * notifications are recorded rather than sent.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- republications.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import type { AssociationsService } from '../associations/associations.service';
import type { RedisService } from '../common/redis/redis.service';
import { Proposal } from '../proposals/proposal.entity';
import { ProposalsService } from '../proposals/proposals.service';
import { PostRepublication } from './entities/post-republication.entity';
import type { PostNotificationsService } from './post-notifications.service';
import { RepublicationsService } from './republications.service';
import { dropRepublicationsOf, lockPostRow } from './republication-sql';
import {
  ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL,
  postVisibleToViewerSql,
} from '../spaces/reader-spaces';
import { CLAIM_POST_ANNOUNCEMENT_SQL } from './post-announce.scheduler';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const POST_AS = AssociationPermissionFlag.POST_AS_ASSO;

/** The cast. Readable ids: a failure names a person. */
const USERS: Record<string, { campus: string | null; formation: string | null }> = {
  // Publisher of A1 (ICM Saint-Etienne).
  aSe: { campus: 'saint-etienne', formation: 'ICM' },
  // Publisher of A2 (Gardanne), and a Gardanne student.
  bGa: { campus: 'gardanne', formation: 'ISMIN' },
  // A Gardanne reader, member of nothing.
  cGa: { campus: 'gardanne', formation: 'ISMIN' },
  // An ICM Saint-Etienne reader, member of nothing.
  dSe: { campus: 'saint-etienne', formation: 'ICM' },
  // An ICM Saint-Etienne student who may ALSO publish as A2.
  eSe: { campus: 'saint-etienne', formation: 'ICM' },
  // Publisher of the promo list L.
  lister: { campus: 'saint-etienne', formation: 'ICM' },
  // A NAMED READER (read grant on ICM Saint-Etienne) with no space, who may publish as A3 (WP7).
  gMember: { campus: null, formation: null },
  // An ICM Saint-Etienne student who may publish as A2 and is also a member of it.
  pSe: { campus: 'saint-etienne', formation: 'ICM' },
};

const A1 = '00000000-0000-4000-8000-00000000a001'; // (ICM, saint-etienne)
const A2 = '00000000-0000-4000-8000-00000000a002'; // (NULL, gardanne)
const L = '00000000-0000-4000-8000-00000000a00f'; // a promo list, (ICM, saint-etienne)
const A3 = '00000000-0000-4000-8000-00000000a003'; // no rule at all: reaches its members only

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POSTS: {
  id: string;
  authorId: string;
  associationId: string | null;
  announced: boolean;
  hidden?: boolean;
}[] = [
  { id: P(1), authorId: 'aSe', associationId: A1, announced: true },
  { id: P(2), authorId: 'aSe', associationId: null, announced: true },
  { id: P(3), authorId: 'aSe', associationId: A1, announced: false },
  { id: P(4), authorId: 'aSe', associationId: A1, announced: true, hidden: true },
  { id: P(5), authorId: 'aSe', associationId: A1, announced: true },
  { id: P(6), authorId: 'aSe', associationId: A1, announced: true },
  { id: P(7), authorId: 'aSe', associationId: A1, announced: true },
  { id: P(8), authorId: 'aSe', associationId: A1, announced: true },
  // WP-F6: an entity post a Gardanne officer sees ONLY through a member's repost.
  { id: P(9), authorId: 'aSe', associationId: A1, announced: true },
];

maybe('republication and proposals against PostgreSQL (migrations 071-073)', () => {
  const schema = `repost_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let republications: RepublicationsService;
  let proposals: ProposalsService;
  const told: {
    type: string;
    postId: string;
    recipientIds: string[];
    actorName?: string;
    associationId?: string;
  }[] = [];

  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** The bit `mayAct` reads, from the real members table - and nothing about BDEs or admins. */
  async function holds(userId: string, associationId: string, flag: number): Promise<boolean> {
    const rows: unknown[] = await q(
      `SELECT 1 FROM association_members WHERE "userId" = $1 AND "associationId" = $2 AND (permissions & $3) <> 0`,
      [userId, associationId, flag]
    );
    return rows.length > 0;
  }

  async function sees(postId: string, userId: string): Promise<boolean> {
    const rows: { visible: boolean }[] = await q(
      `SELECT ${postVisibleToViewerSql('posts', '$2')} AS visible FROM posts WHERE posts.id = $1`,
      [postId, userId]
    );
    return rows[0]?.visible === true;
  }

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Proposal, PostRepublication],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await q(`CREATE SCHEMA ${schema}`);
    await q(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL, slug varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', "logoUrl" varchar, "logoMediaId" varchar,
        "isBDE" boolean NOT NULL DEFAULT false, archived boolean NOT NULL DEFAULT false);
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
        "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb, anonymous boolean NOT NULL DEFAULT false,
        "hiddenByModeration" boolean NOT NULL DEFAULT false, "scheduledAt" timestamptz,
        kind varchar NOT NULL DEFAULT 'post', "expiresAt" timestamptz, markdown text,
        "feedNotifiedAt" timestamptz, "createdAt" timestamptz NOT NULL DEFAULT now(),
        "publishedAt" timestamptz NOT NULL DEFAULT now());
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE user_follows ("followerUserId" varchar(255), "followedUserId" varchar(255),
        status varchar(16) NOT NULL DEFAULT 'pending');
      CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255));
      CREATE TABLE post_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "recipientId" varchar(255) NOT NULL, type varchar NOT NULL, "postId" varchar NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now());
    `);
    await q(migration('123_member_repost_notices.sql'));
    await q(migration('196_post_told.sql'));
    await q(
      `INSERT INTO associations (id, name, slug, type) VALUES
         ($1, 'A1', 'a1', 'association'), ($2, 'A2', 'a2', 'association'), ($3, 'L', 'l', 'list')`,
      [A1, A2, L]
    );
    // As shipped: every association gets (ICM, saint-etienne); then the grid moves A2 to Gardanne.
    await q(migration('071_spaces.sql'));
    await q(migration('072_drop_is_bde.sql'));
    await q(migration('073_republications.sql'));
    await q(migration('078_read_grants.sql'));
    await q(migration('096_personal_republication_requests.sql'));
    await q(migration('121_member_reposts.sql'));
    // A member repost reaches nobody from a muted reposter (WP-F6): the predicate reads this table.
    await q(
      `CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false)`
    );
    await q(
      `INSERT INTO associations (id, name, slug, type) VALUES ($1, 'A3', 'a3', 'association')`,
      [A3]
    );
    await q(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A2]);
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, 'gardanne')`,
      [A2]
    );
    for (const [id, u] of Object.entries(USERS)) {
      await q(`INSERT INTO users (id, campus, cursus) VALUES ($1, $2, $3)`, [
        id,
        u.campus,
        JSON.stringify(u.formation ? [{ formation: u.formation, promo: 2024 }] : []),
      ]);
    }
    await q(
      `INSERT INTO association_members ("associationId", "userId", permissions) VALUES
         ($1, 'aSe', $4), ($2, 'bGa', $4), ($2, 'eSe', $4), ($3, 'lister', $4), ($2, 'pSe', $4)`,
      [A1, A2, L, POST_AS]
    );
    await q(
      `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'gMember', $2)`,
      [A3, POST_AS]
    );
    await q(
      `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ('gMember', 'saint-etienne', 'ICM', 'admin')`
    );
    for (const p of POSTS) {
      await q(
        `INSERT INTO posts (id, "authorId", "associationId", "hiddenByModeration", markdown, "feedNotifiedAt")
           VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          p.id,
          p.authorId,
          p.associationId,
          p.hidden ?? false,
          `post ${p.id.slice(-1)}`,
          p.announced ? new Date() : null,
        ]
      );
    }

    const associations = {
      mayAct: (userId: string, associationId: string, flag: number) =>
        holds(userId, associationId, flag),
      canPostAs: (userId: string, associationId: string) => holds(userId, associationId, POST_AS),
    } as unknown as AssociationsService;
    const notifications = {
      // The repost writes its bell rows AFTER its commit, then pushes the same readers.
      createNotificationRows: async (data: {
        type: string;
        postId: string;
        actorId: string;
        rows: { recipientId: string }[];
      }) => {
        const rows = data.rows.filter((r) => r.recipientId !== data.actorId);
        for (const r of rows) {
          await q(
            `INSERT INTO post_notifications ("recipientId", type, "postId") VALUES ($1, $2, $3)`,
            [r.recipientId, data.type, data.postId]
          );
        }
        return rows.length;
      },
      pushNotice: (data: {
        type: string;
        actorId: string;
        actorName?: string;
        associationId?: string;
        pushData?: Record<string, string>;
        recipientIds: string[];
      }) => {
        const recipientIds = [...new Set(data.recipientIds)].filter((id) => id !== data.actorId);
        told.push({
          ...data,
          postId: data.pushData?.postId ?? '',
          recipientIds: recipientIds.sort(),
        });
        return Promise.resolve(recipientIds.length);
      },
      // `createNotifications` drops the actor from its own recipients; the stand-in does the same.
      createNotifications: (data: {
        type: string;
        postId: string;
        actorId: string;
        actorName?: string;
        recipientIds: string[];
      }) => {
        const recipientIds = [...new Set(data.recipientIds)].filter((id) => id !== data.actorId);
        told.push({ ...data, recipientIds: recipientIds.sort() });
        return Promise.resolve(recipientIds.length);
      },
    } as unknown as PostNotificationsService;
    const redis = {
      incr: () => Promise.resolve(1),
      deleteByPattern: () => Promise.resolve(0),
    } as unknown as RedisService;
    proposals = new ProposalsService(ds.getRepository(Proposal), associations);
    republications = new RepublicationsService(
      ds.getRepository(PostRepublication),
      associations,
      notifications,
      redis,
      proposals
    );
    republications.onModuleInit();
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds.destroy();
  });

  beforeEach(() => {
    told.length = 0;
  });

  describe('the pull: an association republishes what its publisher sees', () => {
    /** Undoes a republication a test made, so the next one starts from the seeded rows. */
    const unrepublish = async (post: string, asso: string) => {
      await q(`DELETE FROM post_republications WHERE "postId" = $1 AND "associationId" = $2`, [
        post,
        asso,
      ]);
      await q(`DELETE FROM post_told WHERE "postId" = $1`, [post]);
    };

    it('republishes a post the actor holds only BY ITS LINK, given the right to publish (owner, 2026-12-23)', async () => {
      // bGa publishes for A2 but is in Gardanne; P1 reaches ICM Saint-Etienne only - and since the
      // link door (post-link-door.integration.spec.ts) the by-id write opens to any signed-in reader.
      expect(await sees(P(1), 'bGa')).toBe(false);
      try {
        await expect(republications.republish(P(1), A2, 'bGa', false)).resolves.toMatchObject({
          postId: P(1),
        });
      } finally {
        await unrepublish(P(1), A2);
      }
    });

    it('refuses the same post to an actor with no right to publish as the association (403, not a 404)', async () => {
      // The door opens the POST, never the association: the right to publish is its own check.
      await expect(republications.republish(P(1), A2, 'cGa', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it("a platform admin republishes as an ordinary reader: the by-id read is moderation's, so only the link door opens a post outside their audience (2026-11-14, 2026-12-23)", async () => {
      // bGa, made a platform admin: still in Gardanne, still outside P1's audience.
      await q(`UPDATE users SET admin = true WHERE id = 'bGa'`);
      try {
        await expect(republications.republish(P(1), A2, 'bGa', true)).resolves.toMatchObject({
          postId: P(1),
        });
      } finally {
        await unrepublish(P(1), A2);
        await q(`UPDATE users SET admin = false WHERE id = 'bGa'`);
      }
    });

    it('a nominative read grant reads the post, and the post by its link republishes into an association the reader publishes as (one rule, 2026-12-23)', async () => {
      // The grant opens A1's post to gMember for reading ...
      expect(await sees(P(1), 'gMember')).toBe(true);
      // ... and a non-grantee with no space still does not see it.
      expect(await sees(P(1), 'cGa')).toBe(false);
      // gMember may publish as A3: the post opens to every signed-in account by its link, so the
      // republication is theirs to make (owner, 2026-12-23: a link carries every right).
      await expect(republications.republish(P(1), A3, 'gMember', false)).resolves.toMatchObject({
        postId: P(1),
      });
      try {
        const rows: unknown[] = await q(
          `SELECT 1 FROM post_republications WHERE "postId" = $1 AND "associationId" = $2`,
          [P(1), A3]
        );
        expect(rows).toHaveLength(1);
      } finally {
        await unrepublish(P(1), A3);
      }
    });

    it('a member repost is a hop, not a limit: an officer reached through one republishes by the link, and is offered it (2026-12-23)', async () => {
      // dSe (ICM Saint-Etienne) reposted A1's post; bGa, an A2 publisher in Gardanne, follows dSe.
      await q(`INSERT INTO member_reposts ("postId", "reposterId") VALUES ($1, 'dSe')`, [P(9)]);
      await q(
        `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES ('bGa', 'dSe', 'accepted')`
      );
      try {
        expect(await sees(P(9), 'bGa')).toBe(true);
        await expect(republications.republish(P(9), A2, 'bGa', false)).resolves.toMatchObject({
          postId: P(9),
        });
        expect(
          await q(`SELECT 1 FROM post_republications WHERE "postId" = $1`, [P(9)])
        ).toHaveLength(1);
        await unrepublish(P(9), A2);
        // The offer (`PostsService.grantFreeVisibleIds`'s first-hand column) is the PRODUCTION
        // predicate, link door included: true for this reader. Without the door it stays false (the
        // native first-hand reading), which is why the door is what offers it.
        const offerOf = async (opts: object): Promise<boolean | undefined> =>
          (
            (await q(
              `SELECT ${postVisibleToViewerSql('posts', '$2', opts)} AS "firstHand" FROM posts WHERE posts.id = $1`,
              [P(9), 'bGa']
            )) as { firstHand: boolean }[]
          )[0]?.firstHand;
        expect(await offerOf({ readGrants: false, memberReposts: false, linkDoor: true })).toBe(
          true
        );
        expect(await offerOf({ readGrants: false, memberReposts: false })).toBe(false);
      } finally {
        await q(
          `DELETE FROM user_follows WHERE "followerUserId" = 'bGa' AND "followedUserId" = 'dSe'`
        );
        await q(`DELETE FROM member_reposts WHERE "postId" = $1`, [P(9)]);
      }
    });

    it('refuses a reader who may not publish as the association (403)', async () => {
      await expect(republications.republish(P(1), A2, 'dSe', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it('republishes at once, and tells ONLY those who see the post for the first time', async () => {
      expect(await sees(P(1), 'cGa')).toBe(false);
      const result = await republications.republish(P(1), A2, 'eSe', false);
      // Gardanne: bGa (a member of A2, who could not see A1's post) and cGa; and pSe, a member of A2
      // who already sees it and was never told (2026-12-03). Not the other ICM readers.
      expect(result.newlyReached).toBe(2);
      expect(told).toEqual([
        expect.objectContaining({
          type: 'association_repost',
          postId: P(1),
          actorName: 'A2',
          recipientIds: ['bGa', 'cGa'],
        }),
      ]);
      expect(await sees(P(1), 'cGa')).toBe(true);
      expect(await sees(P(1), 'dSe')).toBe(true);
    });

    it('is idempotent: the same pair a second time is a 409, and tells nobody', async () => {
      await expect(republications.republish(P(1), A2, 'eSe', false)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(told).toEqual([]);
    });

    it('never republishes a personal post (400), whoever asks', async () => {
      await expect(republications.republish(P(2), A2, 'eSe', false)).rejects.toBeInstanceOf(
        BadRequestException
      );
    });

    it('refuses a hidden post (404); a campaign list is a valid republisher since 2026-10-31', async () => {
      await expect(republications.republish(P(4), A2, 'eSe', false)).rejects.toBeInstanceOf(
        NotFoundException
      );
    });

    it('tells nobody for a post not announced yet: the sweeper will count its new readers', async () => {
      const result = await republications.republish(P(3), A2, 'eSe', false);
      expect(result.newlyReached).toBe(0);
      expect(told).toEqual([]);
      expect(await sees(P(3), 'cGa')).toBe(true);
    });

    describe('the audience of a repost (owner, 2026-12-03, amending D38)', () => {
      /** A fresh entity post, so no test leans on another's rows. `ledger` is what its announce told. */
      async function entityPost(opts: {
        author: string;
        association?: string;
        announced?: boolean;
        ledger?: string[];
        via?: 'announce' | 'backfill';
      }): Promise<string> {
        const rows: { id: string }[] = await q(
          `INSERT INTO posts (id, "authorId", "associationId", markdown, "feedNotifiedAt")
             VALUES (gen_random_uuid(), $1, $2, 'a post', $3) RETURNING id`,
          [opts.author, opts.association ?? A1, opts.announced === false ? null : new Date()]
        );
        for (const u of opts.ledger ?? []) {
          await q(`INSERT INTO post_told ("postId", "recipientId", via) VALUES ($1, $2, $3)`, [
            rows[0].id,
            u,
            opts.via ?? 'announce',
          ]);
        }
        return rows[0].id;
      }
      const toldTo = (last = told.length - 1) => told[last]?.recipientIds;
      const ledgerOf = async (postId: string) =>
        (
          (await q(`SELECT "recipientId" FROM post_told WHERE "postId" = $1 ORDER BY 1`, [
            postId,
          ])) as {
            recipientId: string;
          }[]
        ).map((r) => r.recipientId);
      const rowsOf = async (postId: string) =>
        (
          (await q(`SELECT "recipientId" FROM post_notifications WHERE "postId" = $1 ORDER BY 1`, [
            postId,
          ])) as { recipientId: string }[]
        ).map((r) => r.recipientId);

      it('tells a reader who could already see the post and was NEVER told, with the newly reached, and rings exactly the rows it wrote', async () => {
        // The announce told dSe, pSe and lister. eSe (a member of A2) sees the post too and was
        // not told; bGa and cGa are newly reached.
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        const result = await republications.republish(post, A2, 'pSe', false);
        expect(told).toEqual([
          expect.objectContaining({
            type: 'association_repost',
            associationId: A2,
            postId: post,
            recipientIds: ['bGa', 'cGa', 'eSe'],
          }),
        ]);
        expect(result.newlyReached).toBe(3);
        // THE PUSH ADDRESSES EXACTLY THE ROWS WRITTEN, and the ledger now holds them.
        expect(await rowsOf(post)).toEqual(toldTo());
        expect(await ledgerOf(post)).toEqual(['bGa', 'cGa', 'dSe', 'eSe', 'lister', 'pSe']);
      });

      it('a SECOND repost tells nobody the first told, nor the announce', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        await republications.republish(post, A2, 'pSe', false);
        told.length = 0;
        // L reaches ICM Saint-Etienne; every reader of it is in the ledger by now (eSe by the repost).
        await republications.republish(post, L, 'lister', false);
        expect(told).toEqual([]);
        expect(await rowsOf(post)).toEqual(['bGa', 'cGa', 'eSe']);
      });

      it('never tells a reader the announce already told', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['eSe'] });
        await republications.republish(post, A2, 'pSe', false);
        // A2's readers: bGa, cGa, eSe (in the ledger), pSe (the actor).
        expect(toldTo()).toEqual(['bGa', 'cGa']);
      });

      it('a bell row of another kind is no record: only the ledger decides', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe'] });
        await q(
          `INSERT INTO post_notifications ("recipientId", type, "postId") VALUES ('eSe', 'reaction', $1)`,
          [post]
        );
        await republications.republish(post, A2, 'pSe', false);
        expect(toldTo()).toEqual(['bGa', 'cGa', 'eSe']);
      });

      it('a reader a member repost already told is not told again', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe'] });
        await q(`INSERT INTO member_repost_notices ("postId", "recipientId") VALUES ($1, 'eSe')`, [
          post,
        ]);
        await republications.republish(post, A2, 'pSe', false);
        expect(toldTo()).toEqual(['bGa', 'cGa']);
      });

      it('never tells the post author, nor the member who reposts', async () => {
        const post = await entityPost({ author: 'bGa', ledger: ['dSe'] });
        await republications.republish(post, A2, 'pSe', false);
        // bGa wrote it (a reader of A2); pSe pressed the button.
        expect(toldTo()).toEqual(['cGa', 'eSe']);
      });

      it('consults no block, as the announcement does: an entity post speaks as its association', async () => {
        await q(
          `INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ('cGa', 'aSe'), ('eSe', 'pSe')`
        );
        try {
          const post = await entityPost({ author: 'aSe', ledger: ['dSe'] });
          await republications.republish(post, A2, 'pSe', false);
          expect(toldTo()).toEqual(['bGa', 'cGa', 'eSe']);
        } finally {
          await q(`DELETE FROM user_blocks`);
        }
      });

      it('a post announced before the ledger existed tells only the newly reached', async () => {
        // No `announce` row: its announcement may have told eSe by a bell row since forgotten.
        const post = await entityPost({ author: 'aSe', ledger: ['dSe'], via: 'backfill' });
        await republications.republish(post, A2, 'pSe', false);
        expect(toldTo()).toEqual(['bGa', 'cGa']);
        expect(await ledgerOf(post)).toEqual(['bGa', 'cGa', 'dSe']);
      });

      it('a post not announced yet tells nobody and records nobody: the sweep will', async () => {
        const post = await entityPost({ author: 'aSe', announced: false });
        await republications.republish(post, A2, 'pSe', false);
        expect(told).toEqual([]);
        expect(await ledgerOf(post)).toEqual([]);
      });

      it('THE ANNOUNCE WINDOW: a repost that lands while the sweep is between its stamp and its bell rows tells nobody the sweep tells', async () => {
        const post = await entityPost({ author: 'aSe', announced: false });
        const sweep = ds.createQueryRunner();
        await sweep.connect();
        await sweep.startTransaction();
        try {
          // The sweep's transaction, as `stampAndReadRecipients` runs it: the claim, then ONE
          // statement for the recipients and the ledger. Not committed yet.
          await sweep.query(CLAIM_POST_ANNOUNCEMENT_SQL, [post, new Date()]);
          const announced: { id: string }[] = await sweep.query(
            ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL,
            [post]
          );
          expect(announced.map((r) => r.id)).toContain('eSe');
          const repost = republications.republish(post, A2, 'pSe', false);
          // The repost reaches the post's row lock and waits there.
          // Bounded: a repost that never reaches the lock fails here, not at the jest timeout.
          const deadline = Date.now() + 5000;
          for (;;) {
            const waiting: unknown[] = await q(
              `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE%'`
            );
            if (waiting.length > 0) break;
            if (Date.now() > deadline) throw new Error('the repost never waited on the post lock');
            await new Promise((r) => setTimeout(r, 10));
          }
          await sweep.commitTransaction();
          await repost;
        } finally {
          await sweep.release();
        }
        // Read after the claim committed: announced, and eSe is in the ledger the sweep wrote.
        expect(toldTo()).toEqual(['bGa', 'cGa']);
        const marked: { v: string }[] = await q(
          `SELECT via AS v FROM post_told WHERE "postId" = $1 AND "recipientId" = 'eSe'`,
          [post]
        );
        expect(marked).toEqual([{ v: 'announce' }]);
      });

      /** Waits, bounded, until some statement of the pattern waits on a lock. */
      async function waitForLockWait(pattern: string): Promise<void> {
        const deadline = Date.now() + 5000;
        for (;;) {
          const waiting: unknown[] = await q(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`,
            [pattern]
          );
          if (waiting.length > 0) return;
          if (Date.now() > deadline) throw new Error(`nothing ever waited on ${pattern}`);
          await new Promise((r) => setTimeout(r, 10));
        }
      }

      it('A HIDE LANDING DURING THE AUDIENCE STATEMENT waits for the repost and then deletes its row', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        const repost = ds.createQueryRunner();
        const hide = ds.createQueryRunner();
        await repost.connect();
        await hide.connect();
        await repost.startTransaction();
        try {
          // The repost's transaction, up to and including its insert, not committed: it holds
          // FOR KEY SHARE on the post, as the audience statement does for its whole length.
          const row = await republications.loadPostRow(post, repost.manager);
          const applied = await republications.writeRepublication(
            repost.manager,
            row as NonNullable<typeof row>,
            A2,
            'pSe'
          );
          // The hide, as both hide writers run it: the post's lock, the flag, the drop.
          await hide.startTransaction();
          let hidden = false;
          const hiding = (async () => {
            await lockPostRow(hide.manager, post);
            await hide.query(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [post]);
            await dropRepublicationsOf(hide.manager, post);
            await hide.commitTransaction();
            hidden = true;
          })();
          await waitForLockWait('%FOR UPDATE%');
          expect(hidden).toBe(false);
          await repost.commitTransaction();
          await applied.after();
          await hiding;
        } finally {
          await repost.release();
          await hide.release();
        }
        const left: unknown[] = await q(`SELECT 1 FROM post_republications WHERE "postId" = $1`, [
          post,
        ]);
        expect(left).toEqual([]);
      });

      it('a post hidden before the lock is a 404, and nothing is recorded', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        await q(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [post]);
        const row = await republications.loadPostRow(post);
        await expect(
          ds.transaction((m) =>
            republications.writeRepublication(m, row as NonNullable<typeof row>, A2, 'pSe')
          )
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(await ledgerOf(post)).toEqual(['dSe', 'lister', 'pSe']);
        // And for a post not announced yet, which takes FOR UPDATE.
        const fresh = await entityPost({ author: 'aSe', announced: false });
        await q(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [fresh]);
        const freshRow = await republications.loadPostRow(fresh);
        await expect(
          ds.transaction((m) =>
            republications.writeRepublication(
              m,
              freshRow as NonNullable<typeof freshRow>,
              A2,
              'pSe'
            )
          )
        ).rejects.toBeInstanceOf(NotFoundException);
      });

      it('the repost holds KEY SHARE only: a comment (an UPDATE of the post row) is not blocked', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        const repost = ds.createQueryRunner();
        const comment = ds.createQueryRunner();
        await repost.connect();
        await comment.connect();
        await repost.startTransaction();
        try {
          const row = await republications.loadPostRow(post, repost.manager);
          await republications.writeRepublication(
            repost.manager,
            row as NonNullable<typeof row>,
            A2,
            'pSe'
          );
          await comment.startTransaction();
          // A wait would fail the statement after a second, not hang the suite.
          await comment.query(`SET LOCAL lock_timeout = '1s'`);
          await comment.query(`UPDATE posts SET markdown = 'edited' WHERE id = $1`, [post]);
          await comment.commitTransaction();
          const after: { markdown: string }[] = await q(
            `SELECT markdown FROM posts WHERE id = $1`,
            [post]
          );
          expect(after[0].markdown).toBe('edited');
        } finally {
          await repost.rollbackTransaction();
          await repost.release();
          await comment.release();
        }
      });

      it('two reposts in two transactions tell each reader once', async () => {
        const post = await entityPost({ author: 'aSe', ledger: ['dSe', 'pSe', 'lister'] });
        await Promise.all([
          republications.republish(post, A2, 'pSe', false),
          republications.republish(post, L, 'lister', false),
        ]);
        const everyone = told.flatMap((t) => t.recipientIds);
        expect(new Set(everyone).size).toBe(everyone.length);
        expect([...everyone].sort()).toEqual(['bGa', 'cGa', 'eSe']);
        expect(await rowsOf(post)).toEqual(['bGa', 'cGa', 'eSe']);
      });
    });

    it('lets the association withdraw its own republication, and nobody else', async () => {
      await expect(republications.unrepublish(P(3), A2, 'dSe', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      await republications.unrepublish(P(3), A2, 'bGa', false);
      expect(await sees(P(3), 'cGa')).toBe(false);
      await expect(republications.unrepublish(P(3), A2, 'bGa', false)).rejects.toBeInstanceOf(
        NotFoundException
      );
    });
  });

  describe('the push: a proposal the other association decides', () => {
    it('only the post publishers propose (403), never to its own association (400)', async () => {
      await expect(republications.propose(P(5), A2, 'dSe', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      await expect(republications.propose(P(5), A1, 'aSe', false)).rejects.toBeInstanceOf(
        BadRequestException
      );
      await expect(republications.propose(P(2), A2, 'aSe', false)).rejects.toBeInstanceOf(
        BadRequestException
      );
    });

    it('stores a pending proposal and tells the receiving association publishers', async () => {
      const proposal = await republications.propose(P(5), A2, 'aSe', false);
      expect(proposal).toMatchObject({ status: 'pending', fromAssociationId: A1 });
      expect(told).toEqual([
        // The RECEIVING association rides in `postId`: the acceptor opens its queue.
        expect.objectContaining({
          type: 'repost_proposed',
          postId: A2,
          actorName: 'A1',
          recipientIds: ['bGa', 'eSe', 'pSe'],
        }),
      ]);
      // Nothing is visible yet: a proposal is a question, not a republication.
      expect(await sees(P(5), 'cGa')).toBe(false);
    });

    it('refuses the same proposal twice (409)', async () => {
      await expect(republications.propose(P(5), A2, 'aSe', false)).rejects.toBeInstanceOf(
        ConflictException
      );
    });

    it('queues it for the receiver and the sender, and for nobody else', async () => {
      const forReceiver = await proposals.listPending(A2, 'bGa', false);
      expect(forReceiver.incoming.map((p) => p.subjectId)).toEqual([P(5)]);
      expect(forReceiver.incoming[0].subject).toMatchObject({ associationName: 'A1' });
      const forSender = await proposals.listPending(A1, 'aSe', false);
      expect(forSender.outgoing.map((p) => p.subjectId)).toEqual([P(5)]);
      await expect(proposals.listPending(A2, 'cGa', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it('is accepted by a receiver publisher only, and then reaches its audience once', async () => {
      const [pending] = (await proposals.listPending(A2, 'bGa', false)).incoming;
      await expect(proposals.accept(pending.id, 'cGa', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      // The SENDER cannot accept in the receiver's name either.
      await expect(proposals.accept(pending.id, 'aSe', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      const accepted = await proposals.accept(pending.id, 'bGa', false);
      expect(accepted).toMatchObject({ status: 'accepted', decidedBy: 'bGa' });
      expect(await sees(P(5), 'cGa')).toBe(true);
      // The acceptor is the actor; cGa is the one Gardanne reader left to tell.
      expect(told).toEqual([
        expect.objectContaining({
          type: 'association_repost',
          recipientIds: ['cGa'],
        }),
      ]);
      await expect(proposals.accept(pending.id, 'bGa', false)).rejects.toBeInstanceOf(
        ConflictException
      );
    });

    it('records a refusal, which stands: the same proposal cannot be made again', async () => {
      const proposal = await republications.propose(P(6), A2, 'aSe', false);
      const refused = await proposals.refuse(proposal.id, 'bGa', false);
      expect(refused).toMatchObject({ status: 'refused', decidedBy: 'bGa' });
      expect(await sees(P(6), 'cGa')).toBe(false);
      await expect(republications.propose(P(6), A2, 'aSe', false)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect((await proposals.listPending(A2, 'bGa', false)).incoming).toEqual([]);
    });

    it('is withdrawn by its sender only, which makes room for a new one', async () => {
      const proposal = await republications.propose(P(7), A2, 'aSe', false);
      await expect(proposals.withdraw(proposal.id, 'bGa', false)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(await proposals.withdraw(proposal.id, 'aSe', false)).toMatchObject({
        status: 'withdrawn',
      });
      const again = await republications.propose(P(7), A2, 'aSe', false);
      expect(again.status).toBe('pending');
      expect(again.id).not.toBe(proposal.id);
    });

    it('a pull by the receiver settles its pending proposal as accepted', async () => {
      const proposal = await republications.propose(P(8), A2, 'aSe', false);
      await republications.republish(P(8), A2, 'eSe', false);
      const rows: { status: string; decidedBy: string }[] = await q(
        `SELECT status, "decidedBy" FROM proposals WHERE id = $1`,
        [proposal.id]
      );
      expect(rows[0]).toEqual({ status: 'accepted', decidedBy: 'eSe' });
    });
  });

  describe('what hiding and deleting the original take with them', () => {
    it('hiding removes every republication and every pending proposal, and keeps decisions', async () => {
      // P7 has a pending proposal (withdrawn once, proposed again) and P5 an accepted one.
      const dropped = await dropRepublicationsOf(ds.manager, P(7));
      expect(dropped).toEqual({ republications: 0, proposals: 1, memberReposts: 0 });
      const p5 = await dropRepublicationsOf(ds.manager, P(5));
      expect(p5).toEqual({ republications: 1, proposals: 0, memberReposts: 0 });
      expect(await sees(P(5), 'cGa')).toBe(false);
      const kept: { n: number }[] = await q(
        `SELECT count(*)::int AS n FROM proposals WHERE "subjectId" = $1 AND status = 'accepted'`,
        [P(5)]
      );
      expect(kept[0].n).toBe(1);
    });

    it('deleting removes its republications (foreign key) and its proposals (trigger)', async () => {
      await q(`DELETE FROM posts WHERE id = $1`, [P(1)]);
      const left: { reps: number; props: number }[] = await q(
        `SELECT (SELECT count(*)::int FROM post_republications WHERE "postId" = $1) AS reps,
                (SELECT count(*)::int FROM proposals WHERE "subjectId" = $1) AS props`,
        [P(1)]
      );
      expect(left[0]).toEqual({ reps: 0, props: 0 });
      // P6's refused proposal goes with its post too: the subject is gone.
      await q(`DELETE FROM posts WHERE id = $1`, [P(6)]);
      const p6: { n: number }[] = await q(
        `SELECT count(*)::int AS n FROM proposals WHERE "subjectId" = $1`,
        [P(6)]
      );
      expect(p6[0].n).toBe(0);
    });
  });

  describe('a campaign list republishes and receives proposals (owner, 2026-10-31)', () => {
    it('lets a publisher of the list republish a post into it, and withdraw it', async () => {
      const result = await republications.republish(P(5), L, 'lister', false);
      expect(result).toBeDefined();
      await republications.unrepublish(P(5), L, 'lister', false);
    });

    it('lets an association propose a post to the list, and withdraw the proposal', async () => {
      const proposal = await republications.propose(P(5), L, 'aSe', false);
      expect(proposal).toMatchObject({ status: 'pending', fromAssociationId: A1 });
      const queue = await proposals.listPending(L, 'lister', false);
      expect(queue.incoming.map((p) => p.subjectId)).toContain(P(5));
      await proposals.withdraw(proposal.id, 'aSe', false);
    });
  });
});
