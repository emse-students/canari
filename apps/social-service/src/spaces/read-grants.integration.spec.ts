/**
 * NOMINATIVE READ GRANTS (WP7) against a REAL PostgreSQL - migrations 071 to 074 and 078 included.
 *
 * What it proves, and nothing more than the user's decisions of 2026-10-07 say:
 *  - a named reader sees the posts of the associations, lists AND institutions whose audience
 *    reaches a space inside a ticked cell (the whole campus, or one formation), the events of those
 *    associations too;
 *  - NEVER a personal post, whoever wrote it and wherever;
 *  - a cell reaching no association shows nothing, and a reader with no grant sees exactly what
 *    they saw before;
 *  - a grant NEVER notifies: the announcement recipients and the republication's newly reached
 *    readers are computed without it;
 *  - the association directory, the shop, the partnerships and the association booking spaces
 *    follow the grant (owner, 2026-11-14: a grant opens everything of its cell); who is notified
 *    and the anonymous agenda selection are NOT widened;
 *  - a revocation takes effect on the next read.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like `reel-retention.integration.spec.ts` and for its reason;
 * CI's `test-social-integration` sets it. Locally, against any throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- read-grants.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { createBellTargetTables } from '../posts/post-notifications.it-schema';
import { join } from 'path';
import { Client } from 'pg';
import type { DataSource, EntityManager } from 'typeorm';
import type { RedisService } from '../common/redis/redis.service';
import { commentsWithheldPostIds, withholdCommentsAndPeople } from '../posts/comments-withheld';
import {
  bellRowActorAccountSql,
  bellRowShownSql,
  bellRowVisibleSql,
  PostNotificationsService,
} from '../posts/post-notifications.service';
import { sameSideOfReviewCohortSql } from './reader-spaces';
import { REVIEW_COHORT_ENV } from '../review-cohort';
import { readPostOpenVerdict, type OpenablePost } from '../posts/post-openable';
import { PostsService } from '../posts/posts.service';
import { ReadGrantsService } from '../read-grants/read-grants.service';
import {
  type PostAccessIntent,
  IN_FEED_AUDIENCE_SQL,
  NEWLY_REACHED_BY_REPUBLICATION_SQL,
  announceRecipientsSql,
  associationVisibleToUserSql,
  associationVisibleToViewerSql,
  eventReachesSpaceMatchingSql,
  eventVisibleToViewerSql,
  postVisibleToViewerSql,
} from './reader-spaces';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/**
 * The cast: students, a poster (author of every entity post) and four named readers. The poster
 * is a member of none of those entities, so the author's door of an entity's post does not open
 * to them (2026-11-14): they read none of those posts, as a former officer would not.
 */
const USERS = {
  icmSe: { campus: 'saint-etienne', cursus: [{ formation: 'ICM', promo: 2023 }] },
  isminGa: { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2023 }] },
  outsider: { campus: 'saint-etienne', cursus: [] },
  poster: { campus: null, cursus: [] },
  // Named readers: no campus, no cursus - so no space, only a grant.
  grantGa: { campus: null, cursus: [] },
  grantIcmSe: { campus: null, cursus: [] },
  grantNone: { campus: null, cursus: [] },
  grantBoth: { campus: null, cursus: [] },
} as const;
type UserId = keyof typeof USERS;
const EVERYONE = Object.keys(USERS) as UserId[];

/** (campus, formation) cells; a null formation is the whole campus. */
const GRANTS: Record<string, [string, string | null][]> = {
  grantGa: [['gardanne', null]],
  grantIcmSe: [['saint-etienne', 'ICM']],
  // ISMIN x Saint-Etienne is a real space, but no association below addresses it.
  grantNone: [['saint-etienne', 'ISMIN']],
  grantBoth: [
    ['saint-etienne', 'ICM'],
    ['gardanne', null],
  ],
};

const A1 = '00000000-0000-4000-8000-0000000000a1'; // association (ICM, saint-etienne)
const A2 = '00000000-0000-4000-8000-0000000000a2'; // association (NULL, gardanne)
const I_ALL = '00000000-0000-4000-8000-0000000000c1'; // institution addressing everyone (the School)
const I_GA = '00000000-0000-4000-8000-0000000000c2'; // institution of the Gardanne campus

const RULES: [string, string | null, string | null][] = [
  [A1, 'ICM', 'saint-etienne'],
  [A2, null, 'gardanne'],
  [I_ALL, null, null],
  [I_GA, null, 'gardanne'],
];

const GRANTEES: UserId[] = ['grantGa', 'grantIcmSe', 'grantNone', 'grantBoth'];

const POSTS: {
  id: string;
  label: string;
  authorId: UserId;
  associationId: string | null;
  republishedBy?: string[];
  seenBy: UserId[];
}[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    label: 'an ICM x Saint-Etienne association post: its ticked cells and nobody else',
    authorId: 'poster',
    associationId: A1,
    seenBy: ['icmSe', 'grantIcmSe', 'grantBoth'],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    label: 'a whole-Gardanne association post',
    authorId: 'poster',
    associationId: A2,
    seenBy: ['isminGa', 'grantGa', 'grantBoth'],
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    label: 'an institution addressing everyone: every named reader whose cell holds a space',
    authorId: 'poster',
    associationId: I_ALL,
    seenBy: ['icmSe', 'isminGa', ...GRANTEES],
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    label: 'a PERSONAL post of a Saint-Etienne student: never a named reader',
    authorId: 'icmSe',
    associationId: null,
    seenBy: ['icmSe'],
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    label: 'a PERSONAL post of a Gardanne student: never a named reader, even of Gardanne',
    authorId: 'isminGa',
    associationId: null,
    seenBy: ['isminGa'],
  },
  {
    id: '00000000-0000-4000-8000-000000000006',
    label: 'a Gardanne post republished by A1: its own cell and the republisher cell',
    authorId: 'poster',
    associationId: A2,
    republishedBy: [A1],
    seenBy: ['isminGa', 'icmSe', 'grantGa', 'grantIcmSe', 'grantBoth'],
  },
  {
    id: '00000000-0000-4000-8000-000000000007',
    label: 'an institution of the Gardanne campus: seen by a grantee ticking Gardanne',
    authorId: 'poster',
    associationId: I_GA,
    seenBy: ['isminGa', 'grantGa', 'grantBoth'],
  },
];

maybe('nominative read grants against PostgreSQL (migration 078 included)', () => {
  const schema = `grants_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;

  const seenBy = async (postId: string): Promise<UserId[]> => {
    const seen: UserId[] = [];
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT ${postVisibleToViewerSql('posts', '$2')} AS visible FROM posts WHERE posts.id = $1`,
        [postId, id]
      );
      if (rows[0].visible === true) seen.push(id);
    }
    return seen.sort();
  };

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, formation varchar, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', "isBDE" boolean NOT NULL DEFAULT false,
        archived boolean NOT NULL DEFAULT false);
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
        "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb, anonymous boolean NOT NULL DEFAULT false);
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL);
      CREATE TABLE user_follows ("followerUserId" varchar(255), "followedUserId" varchar(255),
        status varchar(16) NOT NULL DEFAULT 'pending');
      CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255));
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid,
        "createdBy" varchar(255) NOT NULL DEFAULT 'it', "createdAt" timestamptz NOT NULL DEFAULT now(),
        "reachPublic" varchar(16), "reachSpaces" jsonb);
      CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id uuid NOT NULL, association_id uuid NOT NULL);
    `);
    for (const name of [
      '071_spaces.sql',
      '072_drop_is_bde.sql',
      '073_republications.sql',
      '074_coorganise.sql',
      '078_read_grants.sql',
      '121_member_reposts.sql',
      // The bell re-reads a birthday notice against its date (`birthdayRowShownSql`).
      '148_profile_birthdays.sql',
    ]) {
      await client.query(migration(name));
    }
    // A member repost reaches nobody from a muted reposter (WP-F6): the predicate reads this table.
    await client.query(
      `CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false)`
    );
    for (const [id, name] of [
      [A1, 'A1'],
      [A2, 'A2'],
      [I_ALL, 'School'],
      [I_GA, 'ME Gardanne'],
    ]) {
      await client.query(`INSERT INTO associations (id, name) VALUES ($1, $2)`, [id, name]);
    }
    for (const [association, formation, campus] of RULES) {
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
        [association, formation, campus]
      );
    }
    for (const [id, u] of Object.entries(USERS)) {
      await client.query(`INSERT INTO users (id, campus, cursus) VALUES ($1, $2, $3)`, [
        id,
        u.campus,
        JSON.stringify(u.cursus),
      ]);
    }
    for (const [userId, cells] of Object.entries(GRANTS)) {
      for (const [campus, formation] of cells) {
        await client.query(
          `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ($1, $2, $3, 'admin')`,
          [userId, campus, formation]
        );
      }
    }
    for (const p of POSTS) {
      await client.query(
        `INSERT INTO posts (id, "authorId", "associationId") VALUES ($1, $2, $3)`,
        [p.id, p.authorId, p.associationId]
      );
      for (const by of p.republishedBy ?? []) {
        await client.query(
          `INSERT INTO post_republications ("postId", "associationId", "republishedBy") VALUES ($1, $2, 'it')`,
          [p.id, by]
        );
      }
    }
    await client.query(
      `INSERT INTO association_calendar_events (id, "associationId") VALUES
         ('00000000-0000-4000-8000-0000000000e1', $1), ('00000000-0000-4000-8000-0000000000e2', $2)`,
      [A1, A2]
    );
    // The bell's one statement reads what its target gates name (`bell-row-gates.ts`).
    await createBellTargetTables((sql) => client.query(sql));
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it.each(POSTS.map((p) => [p.label, p] as const))('%s', async (_label, post) => {
    expect(await seenBy(post.id)).toEqual([...post.seenBy].sort());
  });

  it('NO personal post is ever visible to a named reader, whoever wrote it', async () => {
    const personal = POSTS.filter((p) => p.associationId === null);
    expect(personal.length).toBeGreaterThan(0);
    for (const post of personal) {
      for (const id of GRANTEES) {
        const { rows } = await client.query(
          `SELECT ${postVisibleToViewerSql('posts', '$2')} AS visible
             FROM posts WHERE posts.id = $1`,
          [post.id, id]
        );
        expect({ reader: id, post: post.label, visible: rows[0].visible }).toEqual({
          reader: id,
          post: post.label,
          visible: false,
        });
      }
    }
  });

  it('READ, REACT and COMMENT open on an in-scope post; a VOTE and a REPUBLICATION never do', async () => {
    // `assertVisible('READ_OR_REACT')` is the default predicate, `assertVisible('VOTE')` and the
    // republication gate pass `readGrants: false`.
    const open = async (postId: string, id: UserId, readGrants?: boolean) => {
      const { rows } = await client.query(
        `SELECT ${postVisibleToViewerSql('posts', '$2', { readGrants })} AS visible
           FROM posts WHERE posts.id = $1`,
        [postId, id]
      );
      return rows[0].visible === true;
    };
    for (const post of POSTS) {
      for (const id of EVERYONE) {
        const reads = post.seenBy.includes(id);
        expect({ post: post.label, id, readOrReact: await open(post.id, id) }).toEqual({
          post: post.label,
          id,
          readOrReact: reads,
        });
        // Without the grant: only what the reader's own spaces, membership or authorship give.
        const own = await open(post.id, id, false);
        const grantOnly = reads && GRANTEES.includes(id) && post.associationId !== null;
        const expectedOwn = grantOnly ? false : reads;
        expect({ post: post.label, id, vote: own }).toEqual({
          post: post.label,
          id,
          vote: expectedOwn,
        });
      }
    }
    // Spelled out for the case that matters: a grantee reads and reacts to A2's post, cannot vote.
    expect(await open(POSTS[1].id, 'grantGa')).toBe(true);
    expect(await open(POSTS[1].id, 'grantGa', false)).toBe(false);
    // A non-grantee is unchanged either way.
    expect(await open(POSTS[1].id, 'isminGa')).toBe(true);
    expect(await open(POSTS[1].id, 'isminGa', false)).toBe(true);
  });

  it('a reader with no grant sees exactly what they saw before', async () => {
    // The same matrix computed with the grants table emptied for the duration.
    await client.query('BEGIN');
    try {
      await client.query(`DELETE FROM read_grants`);
      const without: Record<string, string[]> = {};
      for (const id of EVERYONE) {
        const { rows } = await client.query(
          `SELECT posts.id FROM posts WHERE ${postVisibleToViewerSql('posts', '$1')} ORDER BY posts.id`,
          [id]
        );
        without[id] = rows.map((r) => r.id as string);
      }
      for (const id of ['icmSe', 'isminGa', 'outsider', 'poster'] as const) {
        const expected = POSTS.filter((p) => p.seenBy.includes(id)).map((p) => p.id);
        expect({ id, posts: without[id] }).toEqual({ id, posts: expected });
      }
      // And the four named readers see nothing at all once the grants are gone.
      for (const id of GRANTEES) expect({ id, posts: without[id] }).toEqual({ id, posts: [] });
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('the feed gate admits a named reader who has no space and no membership', async () => {
    const admitted: string[] = [];
    for (const id of EVERYONE) {
      const { rows } = await client.query(IN_FEED_AUDIENCE_SQL, [id]);
      if (rows[0].inAudience === true) admitted.push(id);
    }
    expect(admitted.sort()).toEqual([
      'grantBoth',
      'grantGa',
      'grantIcmSe',
      'grantNone',
      'icmSe',
      'isminGa',
    ]);
  });

  it('the signed-in agenda carries the events of the ticked associations only', async () => {
    const seen: Record<string, string[]> = {};
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT e.id FROM association_calendar_events e WHERE ${eventVisibleToViewerSql('e', '$1')} ORDER BY e.id`,
        [id]
      );
      seen[id] = rows.map((r) => ((r.id as string).endsWith('e1') ? 'E1' : 'E2'));
    }
    expect(seen).toEqual({
      icmSe: ['E1'],
      isminGa: ['E2'],
      outsider: [],
      poster: [],
      grantGa: ['E2'],
      grantIcmSe: ['E1'],
      grantNone: [],
      grantBoth: ['E1', 'E2'],
    });
  });

  it('a grant NEVER notifies: announcements and republications are computed without it', async () => {
    const gardanne = await client.query(announceRecipientsSql(false), [POSTS[1].id]);
    expect(gardanne.rows.map((r) => r.id as string)).toEqual(['isminGa']);
    const everyone = await client.query(announceRecipientsSql(false), [POSTS[2].id]);
    expect(everyone.rows.map((r) => r.id as string).sort()).toEqual(['icmSe', 'isminGa']);
    // A1's post republished by A2 would newly reach Gardanne readers - isminGa, not grantGa/grantBoth.
    const newly = await client.query(NEWLY_REACHED_BY_REPUBLICATION_SQL, [POSTS[0].id, A2]);
    expect(newly.rows.map((r) => r.id as string)).toEqual(['isminGa']);
  });

  it('the directory, the shop, the partnerships and the booking spaces follow the ticked cells (owner, 2026-11-14)', async () => {
    const directory: Record<string, string[]> = {
      grantGa: ['A2', 'ME Gardanne', 'School'],
      grantIcmSe: ['A1', 'School'],
      // The cell holds a real space no association addresses: the institution for everyone only.
      grantNone: ['School'],
      grantBoth: ['A1', 'A2', 'ME Gardanne', 'School'],
      // A reader with no grant gains nothing: staff with a campus and no cursus have no space.
      outsider: [],
    };
    for (const [id, expected] of Object.entries(directory)) {
      const { rows } = await client.query(
        `SELECT a.name FROM associations a
          WHERE ${associationVisibleToViewerSql('a.id', '$1')} ORDER BY a.name`,
        [id]
      );
      expect({ id, directory: rows.map((r) => r.name as string) }).toEqual({
        id,
        directory: expected,
      });
    }
  });

  it('who is notified or suggested an association, and the anonymous selection, are not widened by a grant', async () => {
    // The plain predicate (opening reminders, follow suggestions) counts no grant.
    for (const id of GRANTEES) {
      const { rows } = await client.query(
        `SELECT a.name FROM associations a JOIN users plain_user ON plain_user.id = $1
          WHERE ${associationVisibleToUserSql('a.id', 'plain_user')}`,
        [id]
      );
      expect({ id, notified: rows }).toEqual({ id, notified: [] });
    }
    // The anonymous agenda per selection has no reader at all, so no grant can enter it.
    expect(eventReachesSpaceMatchingSql('e', { campus: '$1', formation: null })).not.toContain(
      'read_grants'
    );
  });

  it('a revocation takes effect on the next read, and a grant on the next as well', async () => {
    await client.query('BEGIN');
    try {
      expect(await seenBy(POSTS[1].id)).toContain('grantGa');
      await client.query(`DELETE FROM read_grants WHERE user_id = 'grantGa'`);
      expect(await seenBy(POSTS[1].id)).not.toContain('grantGa');
      await client.query(
        `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ('grantGa', 'gardanne', 'ISMIN', 'admin')`
      );
      // One formation of the campus is enough for a rule addressing the whole campus.
      expect(await seenBy(POSTS[1].id)).toContain('grantGa');
      // ... but a formation no rule of A1 reaches shows nothing of A1.
      expect(await seenBy(POSTS[0].id)).not.toContain('grantGa');
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('a cell is granted once: the unique key treats a NULL formation as a value', async () => {
    await expect(
      client.query(
        `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ('grantGa', 'gardanne', NULL, 'admin')`
      )
    ).rejects.toThrow(/uq_read_grants_cell/);
  });

  it('the migration is idempotent', async () => {
    await client.query(migration('078_read_grants.sql'));
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM read_grants`);
    expect(rows[0].n).toBe(5);
  });

  /**
   * THE 2026-11-04 AMENDMENT (owner): a named reader whose ONLY door to a post is the grant, with
   * "voit les commentaires" OFF, reads and reacts but sees no comment, writes none, likes none, and
   * sees reactions and votes as totals - never who. ON restores today's behaviour; a reader who ALSO
   * reaches the post natively keeps everything. One post (A2's whole-Gardanne post), three readers,
   * every consumer of `commentsWithheldFromViewerSql` asked through its own shipped code.
   */
  describe('comments of a grant-only post (owner, 2026-11-04)', () => {
    const POST = POSTS[1].id;
    // grantGa: grant-only, switch never set (OFF). grantOn: grant-only, switch ON. grantNative:
    // granted Gardanne AND an ISMIN student of Gardanne - the post reaches them through their space.
    const READERS = ['grantGa', 'grantOn', 'grantNative'] as const;
    let manager: EntityManager;
    let readGrants: ReadGrantsService;

    const row = async (): Promise<OpenablePost> =>
      (
        await client.query(
          `SELECT id, "authorId", "associationId", anonymous, "hiddenByModeration", "scheduledAt",
                  kind, "expiresAt" FROM posts WHERE id = $1`,
          [POST]
        )
      ).rows[0];
    const gate = async (viewerId: string, intent: PostAccessIntent) =>
      (await readPostOpenVerdict(manager, await row(), { viewerId }, intent)).refusal;
    /** The post as the feed hands it to `viewerId`: the shipped shaping on the stored row. */
    const served = async (viewerId: string) => {
      const stored = (
        await client.query(
          `SELECT id, comments, jsonb_array_length(comments) AS "commentCount", reactions, polls
             FROM posts WHERE id = $1`,
          [POST]
        )
      ).rows[0] as Record<string, any>;
      const withheld = await commentsWithheldPostIds(manager, [POST], viewerId);
      if (withheld.has(POST)) withholdCommentsAndPeople(stored, viewerId);
      return stored;
    };

    beforeAll(async () => {
      // The bell's table first: migration 132 adds its `commentId`.
      await client.query(`
        ALTER TABLE posts ADD COLUMN "hiddenByModeration" boolean NOT NULL DEFAULT false,
          ADD COLUMN "scheduledAt" timestamptz, ADD COLUMN kind varchar NOT NULL DEFAULT 'post',
          ADD COLUMN "expiresAt" timestamptz, ADD COLUMN comments jsonb NOT NULL DEFAULT '[]',
          ADD COLUMN reactions jsonb NOT NULL DEFAULT '{}', ADD COLUMN polls jsonb NOT NULL DEFAULT '[]';
        CREATE TABLE post_notifications (type varchar, "postId" varchar, "recipientId" varchar,
          "actorId" varchar);
      `);
      await client.query(migration('132_read_grant_readers.sql'));
      await client.query(
        `INSERT INTO users (id, campus, cursus) VALUES ('grantOn', NULL, '[]'),
           ('grantNative', 'gardanne', '[{"formation": "ISMIN", "promo": 2023}]')`
      );
      await client.query(
        `INSERT INTO read_grants (user_id, campus, formation, granted_by)
           VALUES ('grantOn', 'gardanne', NULL, 'admin'), ('grantNative', 'gardanne', NULL, 'admin')`
      );
      await client.query(
        `UPDATE posts SET
           comments = '[{"id": "c1", "userId": "isminGa", "text": "a student speaks", "likes": ["isminGa"]}]',
           reactions = '{"isminGa": "like", "poster": "love"}',
           polls = '[{"id": "poll", "options": [{"id": "o1", "votes": ["isminGa"]}, {"id": "o2", "votes": []}],
                      "votesByUser": {"isminGa": ["o1"]}}]'
         WHERE id = $1`,
        [POST]
      );
      manager = {
        query: (sql: string, params?: unknown[]) =>
          client.query(sql, params as unknown[]).then((r) => r.rows),
      } as unknown as EntityManager;
      readGrants = new ReadGrantsService(
        {
          transaction: (fn: (m: EntityManager) => Promise<unknown>) => fn(manager),
          query: (sql: string, params?: unknown[]) => manager.query(sql, params),
        } as unknown as DataSource,
        {
          incr: () => Promise.resolve(1),
          deleteByPattern: () => Promise.resolve(0),
        } as unknown as RedisService
      );
    });

    it('the switch is set through the shipped write, and a repeat changes nothing', async () => {
      expect(await readGrants.setSeesComments('admin', 'grantOn', true)).toEqual({ changed: true });
      expect(await readGrants.setSeesComments('admin', 'grantOn', true)).toEqual({
        changed: false,
      });
      // OFF on a reader who never had a row is no change either: OFF is the default.
      expect(await readGrants.setSeesComments('admin', 'grantGa', false)).toEqual({
        changed: false,
      });
    });

    it('the three readers read the post and react to it', async () => {
      for (const id of READERS) {
        expect({ id, react: await gate(id, 'READ_OR_REACT') }).toEqual({ id, react: null });
      }
    });

    it('list, write and like a comment: refused (404) to the OFF reader only', async () => {
      // One gate for the three routes: `GET /comments` (`listComments`), `POST /comments` and
      // `POST /comments/:id/like` all ask `assertVisible(.., 'COMMENT')`.
      expect(await gate('grantGa', 'COMMENT')).toBe('not-found');
      expect(await gate('grantOn', 'COMMENT')).toBeNull();
      expect(await gate('grantNative', 'COMMENT')).toBeNull();
      expect(await gate('isminGa', 'COMMENT')).toBeNull();
    });

    it('the comments and their count: absent for the OFF reader, whole for the others', async () => {
      const off = await served('grantGa');
      expect(off).not.toHaveProperty('comments');
      expect(off).not.toHaveProperty('commentCount');
      expect(off.canSeeComments).toBe(false);
      for (const id of ['grantOn', 'grantNative'] as const) {
        const post = await served(id);
        expect({ id, count: post.commentCount, first: post.comments[0].text }).toEqual({
          id,
          count: 1,
          first: 'a student speaks',
        });
      }
    });

    it('who reacted and who voted: totals only for the OFF reader', async () => {
      const off = await served('grantGa');
      expect(off.reactions).toEqual({});
      expect(off.otherReactionCounts).toEqual({ like: 1, love: 1 });
      expect(off.polls[0].options.map((o: { votes: unknown }) => o.votes)).toEqual([1, 0]);
      expect(off.polls[0].votesByUser).toEqual({});
      expect(JSON.stringify(off)).not.toMatch(/isminGa|poster/);
      for (const id of ['grantOn', 'grantNative'] as const) {
        const post = await served(id);
        expect({ id, reactions: post.reactions, voters: post.polls[0].options[0].votes }).toEqual({
          id,
          reactions: { isminGa: 'like', poster: 'love' },
          voters: ['isminGa'],
        });
      }
    });

    it("a reaction's answer lists the reactors to the others only (`serveReactionsTo`)", async () => {
      const posts = new PostsService(
        { manager } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      const stored = { ok: true, reactions: { isminGa: 'like', grantGa: 'love', grantOn: 'love' } };
      expect(await posts.serveReactionsTo(POST, 'grantGa', stored)).toEqual({
        ok: true,
        reactions: { grantGa: 'love' },
        otherReactionCounts: { like: 1, love: 1 },
      });
      expect(await posts.serveReactionsTo(POST, 'grantOn', stored)).toBe(stored);
      expect(await posts.serveReactionsTo(POST, 'grantNative', stored)).toBe(stored);
      // A reader who cannot open the post at all (the removal is not gated): their own entry only.
      expect(await posts.serveReactionsTo(POST, 'outsider', stored)).toEqual({
        ok: true,
        reactions: {},
      });
      // The ADD route passed the gate (`opened`): by its link the post opens to this reader too.
      expect(await posts.serveReactionsTo(POST, 'outsider', stored, true)).toBe(stored);
      // A grant-only reader keeps the withheld answer whatever the door: their door is the grant.
      expect(await posts.serveReactionsTo(POST, 'grantGa', stored, true)).toEqual({
        ok: true,
        reactions: { grantGa: 'love' },
        otherReactionCounts: { like: 1, love: 1 },
      });
    });

    it('a poll vote stays closed to a grant: the OFF and ON readers alike, never the native one', async () => {
      expect(await gate('grantGa', 'VOTE')).toBe('not-found');
      expect(await gate('grantOn', 'VOTE')).toBe('not-found');
      expect(await gate('grantNative', 'VOTE')).toBeNull();
    });

    it('a comment mention or a reply reaches the OFF reader never, the others as before', async () => {
      const notifications = new PostNotificationsService(
        {} as never,
        { manager } as never,
        {} as never,
        {} as never
      );
      expect(
        await notifications.mentionRecipientsOf(await row(), 'isminGa', [...READERS], 'COMMENT')
      ).toEqual(['grantOn', 'grantNative']);
      // The post's own text keeps the post's rule.
      expect(
        await notifications.mentionRecipientsOf(
          await row(),
          'poster',
          [...READERS],
          'READ_OR_REACT'
        )
      ).toEqual([...READERS]);
    });

    /** Whether the bell shows a row of `type` to `recipientId`, written by `actorId` (and a comment). */
    const shown = async (
      type: string,
      recipientId: string,
      actorId = 'isminGa',
      commentId: string | null = null,
      meta: Record<string, unknown> | null = null
    ) =>
      (
        await client.query(
          `SELECT ${bellRowShownSql('n')} AS shown FROM (VALUES ($1::varchar, $2::varchar,
             $3::varchar, $4::varchar, $5::varchar, $6::jsonb))
             AS n(type, "postId", "recipientId", "actorId", "commentId", meta)`,
          [type, POST, recipientId, actorId, commentId, meta === null ? null : JSON.stringify(meta)]
        )
      ).rows[0].shown;

    it('the bell hides a comment-borne row from the OFF reader, and nothing else', async () => {
      expect(await shown('reply', 'grantGa')).toBe(false);
      expect(await shown('comment', 'grantGa')).toBe(false);
      expect(await shown('reaction', 'grantGa')).toBe(true);
      expect(await shown('reply', 'grantOn')).toBe(true);
      expect(await shown('reply', 'grantNative')).toBe(true);
    });

    it("the bell tells a comment's mention from the post's: by `commentId`, else by its actor", async () => {
      // Written since migration 132: the row names its comment, whoever wrote it.
      expect(await shown('mention', 'grantGa', 'poster', 'c1')).toBe(false);
      expect(await shown('mention', 'grantGa', '', 'c1')).toBe(false);
      // Written before: a mention by anybody but the post's author came from a comment...
      expect(await shown('mention', 'grantGa', 'isminGa')).toBe(false);
      // ...one by its author (`notifyPostMentions`) is the post's own, and keeps the post's rule.
      expect(await shown('mention', 'grantGa', 'poster')).toBe(true);
      // The anonymous actor on a post that is not anonymous is an anonymous or association comment.
      expect(await shown('mention', 'grantGa', '')).toBe(false);
      for (const id of ['grantOn', 'grantNative'] as const) {
        expect({ id, shown: await shown('mention', id, 'isminGa', 'c1') }).toEqual({
          id,
          shown: true,
        });
      }
    });

    it("a row marked as the post's own mention keeps the post's rule, whatever its actor (an association's post names nobody)", async () => {
      expect(await shown('mention', 'grantGa', '', null, { mentionIn: 'post' })).toBe(true);
      expect(await shown('mention', 'grantGa', '', 'c1', { mentionIn: 'post' })).toBe(false);
    });

    it('a row naming nobody stands on the side of the person who acted: the bell shows what the push sent (review cohort)', async () => {
      // The push of a post's mention, and of a comment's, is gated on the REAL writer's side
      // (`mentionRecipientsOf` at the post's write, `sameSideOfReviewCohort` at the comment's).
      const sameSide = async (actorId: string, recipientId: string, commentId: string | null) =>
        (
          await client.query(
            `SELECT ${sameSideOfReviewCohortSql(bellRowActorAccountSql('n'), 'n."recipientId"')} AS same
               FROM (VALUES ('mention'::varchar, $1::varchar, $2::varchar, $3::varchar, $4::varchar))
               AS n(type, "postId", "recipientId", "actorId", "commentId")`,
            [POST, recipientId, actorId, commentId]
          )
        ).rows[0].same;
      const before = process.env[REVIEW_COHORT_ENV];
      await client.query('BEGIN');
      try {
        // The post's author is a review account here, with `reviewer`; it writes comment `c9`.
        process.env[REVIEW_COHORT_ENV] = 'poster,reviewer';
        await client.query(
          `UPDATE posts SET comments = comments || '[{"id": "c9", "userId": "poster", "text": "x"}]'
            WHERE id = $1`,
          [POST]
        );
        // A post's mention in an association's or an anonymous post: no actor, the post's author.
        expect(await sameSide('', 'reviewer', null)).toBe(true);
        expect(await sameSide('', 'grantGa', null)).toBe(false);
        // An anonymous or association comment's mention: no actor, the comment's writer.
        expect(await sameSide('', 'reviewer', 'c9')).toBe(true);
        expect(await sameSide('', 'grantGa', 'c9')).toBe(false);
        // A comment gone from the post leaves nobody to stand for: the empty actor, as before.
        expect(await sameSide('', 'grantGa', 'gone')).toBe(true);
        // A named actor is read as it is.
        expect(await sameSide('poster', 'reviewer', null)).toBe(true);
        expect(await sameSide('poster', 'grantGa', null)).toBe(false);
        // And it is THE term the bell (and the per-post unread question) applies.
        expect(bellRowVisibleSql('n')).toContain(
          sameSideOfReviewCohortSql(bellRowActorAccountSql('n'), 'n."recipientId"')
        );
      } finally {
        await client.query('ROLLBACK');
        if (before === undefined) delete process.env[REVIEW_COHORT_ENV];
        else process.env[REVIEW_COHORT_ENV] = before;
      }
    });

    it("the anonymous actor on an ANONYMOUS post is the post's own mention", async () => {
      await client.query('BEGIN');
      try {
        await client.query(`UPDATE posts SET anonymous = true WHERE id = $1`, [POST]);
        expect(await shown('mention', 'grantGa', '')).toBe(true);
        expect(await shown('mention', 'grantGa', '', 'c1')).toBe(false);
      } finally {
        await client.query('ROLLBACK');
      }
    });

    it("a reader's LAST revoked cell turns their switch back OFF, journalled", async () => {
      await client.query('BEGIN');
      try {
        expect(await readGrants.setCell('admin', 'grantOn', 'gardanne', null, false)).toEqual({
          changed: true,
        });
        const { rows } = await client.query(
          `SELECT r.sees_comments, (SELECT array_agg(action ORDER BY at, action) FROM read_grant_journal
             WHERE user_id = 'grantOn') AS actions FROM read_grant_readers r WHERE r.user_id = 'grantOn'`
        );
        expect(rows).toEqual([
          { sees_comments: false, actions: ['cmt_show', 'cmt_hide', 'revoke'] },
        ]);
      } finally {
        await client.query('ROLLBACK');
      }
    });

    it('switching OFF again withholds again, and the journal holds the changes only', async () => {
      await client.query('BEGIN');
      try {
        expect(await readGrants.setSeesComments('admin', 'grantOn', false)).toEqual({
          changed: true,
        });
        expect(await gate('grantOn', 'COMMENT')).toBe('not-found');
        const { rows } = await client.query(
          `SELECT action, campus FROM read_grant_journal WHERE user_id = 'grantOn' ORDER BY at, action`
        );
        expect(rows).toEqual([
          { action: 'cmt_show', campus: null },
          { action: 'cmt_hide', campus: null },
        ]);
      } finally {
        await client.query('ROLLBACK');
      }
    });

    it('migration 132 is idempotent, and its journal check refuses a cell line with no campus', async () => {
      await client.query(migration('132_read_grant_readers.sql'));
      await expect(
        client.query(
          `INSERT INTO read_grant_journal (user_id, campus, action, actor) VALUES ('x', NULL, 'grant', 'a')`
        )
      ).rejects.toThrow(/read_grant_journal_campus_check/);
      await expect(
        client.query(
          `INSERT INTO read_grant_journal (user_id, campus, action, actor) VALUES ('x', 'gardanne', 'cmt_show', 'a')`
        )
      ).rejects.toThrow(/read_grant_journal_campus_check/);
    });
  });
});
