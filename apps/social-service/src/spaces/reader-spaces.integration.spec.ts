/**
 * WHO SEES WHAT (WP6b), against a REAL PostgreSQL - migration 071 included.
 *
 * `reader-spaces.spec.ts` proves the pure functions and `posts.service.visibility.spec.ts` the
 * wiring; neither proves anything about the SQL. This file runs every fragment of
 * `reader-spaces.ts` against a cast of readers and posts and asserts exactly who sees what: the
 * feed gate, each post, the announce recipients, the agenda's association predicate - and that
 * `READER_SPACES_SQL` and the pure `readerSpaces` answer the same for every reader.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like `reel-retention.integration.spec.ts` and for its reason;
 * CI's `test-social-integration` sets it. Locally, against any throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- reader-spaces.integration
 *
 * Everything happens in a throwaway schema, dropped at the end. The tables other services own
 * (`users`, `associations`, `posts`, ...) are built with only the columns these fragments read.
 */
import { eventSliceSetupSql } from './event-slices.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import {
  IN_FEED_AUDIENCE_SQL,
  NEWLY_REACHED_BY_REPUBLICATION_SQL,
  READER_SPACES_SQL,
  announceRecipientsSql,
  associationRulesReachSpaceMatchingSql,
  associationVisibleToViewerSql,
  campusWideReaderCampus,
  holdsCoupleSql,
  eventReachesSpaceMatchingSql,
  eventVisibleToViewerSql,
  isCampusStaffSql,
  isStaffProfile,
  isStaffSql,
  postVisibleToUserSql,
  postVisibleToViewerSql,
  readerSpaces,
  type SpacePair,
} from './reader-spaces';
import { associationVisibleTo } from './viewer-visibility';
import { FollowRequestsService } from '../follows/follow-requests.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '..', 'migrations', '071_spaces.sql'), 'utf8');
const MIGRATION_072 = readFileSync(
  join(__dirname, '..', 'migrations', '072_drop_is_bde.sql'),
  'utf8'
);
// Republication (D38): `post_republications`, `proposals`, and `post_audiences` dropped.
const MIGRATION_073 = readFileSync(
  join(__dirname, '..', 'migrations', '073_republications.sql'),
  'utf8'
);
// Co-organisation (D39): the `coorganise` kind, the co-owner unique key and the event trigger.
const MIGRATION_074 = readFileSync(
  join(__dirname, '..', 'migrations', '074_coorganise.sql'),
  'utf8'
);
// Nominative read grants (WP7): the feed gate and the read predicates read `read_grants`.
const MIGRATION_078 = readFileSync(
  join(__dirname, '..', 'migrations', '078_read_grants.sql'),
  'utf8'
);
// Follow requests (WP-F1): `user_follows.status`, every row present when it runs recorded accepted.
const MIGRATION_114 = readFileSync(
  join(__dirname, '..', 'migrations', '114_user_follow_status.sql'),
  'utf8'
);

/** The cast. Ids are readable on purpose: a failure names a person, not a uuid. */
const USERS = {
  icmSe: { campus: 'saint-etienne', cursus: [{ formation: 'ICM', promo: 2023 }] },
  icmSe2: { campus: 'saint-etienne', cursus: [{ formation: 'ICM', promo: 2024 }] },
  isminGa: { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2023 }] },
  // A global admin with no space: browsing shows them only what they wrote.
  admin: { campus: null, cursus: [], admin: true },
  // An admin who is also an ICM student: sees what an ICM student sees, no more.
  adminIcm: { campus: 'saint-etienne', cursus: [{ formation: 'ICM', promo: 2022 }], admin: true },
  // Staff: a post at the School (EMSE), no cursus - so no space at all. Member of A1.
  staff: { campus: 'saint-etienne', cursus: [], posts: ['EMSE'] },
  // Campus but no cursus, and no membership: the one reader the gate refuses.
  outsider: { campus: 'saint-etienne', cursus: [] },
  // A profile not backfilled yet (WP3): what production users look like before the backfill.
  // Member of A3, which reaches nobody by rule - so a member and nothing else.
  notBackfilled: { campus: null, cursus: [] },
} as const;
type UserId = keyof typeof USERS;

const A1 = '00000000-0000-4000-8000-0000000000a1'; // (ICM, saint-etienne), member: staff
const A2 = '00000000-0000-4000-8000-0000000000a2'; // (NULL, gardanne): the whole campus
const A3 = '00000000-0000-4000-8000-0000000000a3'; // created after 071: no rule, member notBackfilled

/** Posts, with who must see each - the whole matrix of decision 3, and of republication (D38). */
const POSTS: {
  id: string;
  label: string;
  authorId: UserId;
  associationId: string | null;
  anonymous?: boolean;
  republishedBy?: string[];
  seenBy: UserId[];
}[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    label: 'an A1 post (its rules reach ICM x saint-etienne; staff is a member AND the author)',
    authorId: 'staff',
    associationId: A1,
    seenBy: ['icmSe', 'icmSe2', 'adminIcm', 'staff'],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    label:
      'an A2 post (the whole Gardanne campus), written by a platform admin who is not a member of A2',
    authorId: 'admin',
    associationId: A2,
    // The author's door of an entity's post is held only with a membership of it (2026-11-14): the admin
    // wrote it through the admin tier, is no member, and has no space - browsing shows them nothing.
    seenBy: ['isminGa'],
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    label: 'an A2 post republished by A1: Gardanne, plus everyone A1 reaches and its member staff',
    authorId: 'admin',
    associationId: A2,
    republishedBy: [A1],
    seenBy: ['isminGa', 'icmSe', 'icmSe2', 'adminIcm', 'staff'],
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    label: 'an A1 post republished by A3, which reaches nobody by rule: plus its member only (D21)',
    authorId: 'staff',
    associationId: A1,
    republishedBy: [A3],
    seenBy: ['icmSe', 'icmSe2', 'adminIcm', 'staff', 'notBackfilled'],
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    label:
      'a personal post (its author shares ICM x saint-etienne) - and its ACCEPTED followers anywhere (WP-F5)',
    authorId: 'icmSe',
    associationId: null,
    // isminGa (Gardanne) and outsider (no space) see it only as icmSe's accepted followers; the
    // matrix of that opening is `follower-visibility.integration.spec.ts`.
    seenBy: ['icmSe', 'icmSe2', 'adminIcm', 'isminGa', 'outsider'],
  },
  {
    id: '00000000-0000-4000-8000-000000000006',
    label: 'an anonymous personal post from Gardanne',
    authorId: 'isminGa',
    associationId: null,
    anonymous: true,
    seenBy: ['isminGa'],
  },
  {
    id: '00000000-0000-4000-8000-000000000007',
    label: 'a personal post by staff, who has no space (D31): only its author',
    authorId: 'staff',
    associationId: null,
    seenBy: ['staff'],
  },
];

const EVERYONE = Object.keys(USERS) as UserId[];

/** Agenda events (D39): an event reaches its organiser's audience plus each ACCEPTED co-organiser's. */
const EVENTS: {
  id: string;
  label: string;
  organiser: string;
  accepted?: string[];
  pending?: string[];
}[] = [
  { id: '00000000-0000-4000-8000-0000000000e1', label: 'E1', organiser: A1 },
  { id: '00000000-0000-4000-8000-0000000000e2', label: 'E2', organiser: A2 },
  // Co-organised by A3, accepted: A3's member (notBackfilled) sees it too.
  { id: '00000000-0000-4000-8000-0000000000e3', label: 'E3', organiser: A2, accepted: [A3] },
  // A1 is only ASKED: nothing of A1's audience sees it yet.
  { id: '00000000-0000-4000-8000-0000000000e4', label: 'E4', organiser: A2, pending: [A1] },
];

maybe('reader spaces against PostgreSQL (migration 071 included)', () => {
  const schema = `spaces_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;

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
        "createdAt" timestamp NOT NULL DEFAULT now(), id uuid NOT NULL DEFAULT gen_random_uuid());
      CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255));
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid,
        "createdBy" varchar(255) NOT NULL DEFAULT 'it', "createdAt" timestamptz NOT NULL DEFAULT now(),
        "reachPublic" varchar(16), "reachSpaces" jsonb);
      CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id uuid NOT NULL, association_id uuid NOT NULL);
    `);
    await client.query(`INSERT INTO associations (id, name) VALUES ($1, 'A1'), ($2, 'A2')`, [
      A1,
      A2,
    ]);
    // The migration as it ships: seeds the ten pairs and gives EVERY association (ICM, SE).
    await client.query(MIGRATION);
    // 071 reads `isBDE`, which 072 then drops: the shape production goes through (WP6c).
    await client.query(MIGRATION_072);
    await client.query(MIGRATION_073);
    await client.query(MIGRATION_074);
    await client.query(MIGRATION_078);
    // A3 is created after 071, so it has no rule: it reaches its members and nobody else.
    await client.query(`INSERT INTO associations (id, name) VALUES ($1, 'A3')`, [A3]);
    // Then the grid: A2 addresses the whole Gardanne campus instead.
    await client.query(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A2]);
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, 'gardanne')`,
      [A2]
    );
    for (const [id, u] of Object.entries(USERS)) {
      await client.query(
        `INSERT INTO users (id, admin, campus, cursus, posts) VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          'admin' in u ? u.admin : false,
          u.campus,
          JSON.stringify(u.cursus),
          'posts' in u ? u.posts : [],
        ]
      );
    }
    await client.query(
      `INSERT INTO association_members ("associationId", "userId") VALUES ($1, 'staff'), ($2, 'notBackfilled')`,
      [A1, A3]
    );
    await client.query(
      `INSERT INTO user_follows VALUES ('icmSe2', 'icmSe'), ('isminGa', 'icmSe'), ('outsider', 'icmSe')`
    );
    // 114 runs over the three follows above, which it records accepted (decision 3) - then adminIcm,
    // who sees icmSe's post, ASKS to follow icmSe and is not answered: the column's default is a
    // request, and a request is not a follow.
    await client.query(MIGRATION_114);
    await client.query(
      readFileSync(join(__dirname, '..', 'migrations', '121_member_reposts.sql'), 'utf8')
    );
    // A member repost reaches nobody from a muted reposter (WP-F6): the predicate reads this table.
    await client.query(
      `CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false)`
    );
    await client.query(`INSERT INTO user_follows VALUES ('adminIcm', 'icmSe')`);
    for (const p of POSTS) {
      await client.query(
        `INSERT INTO posts (id, "authorId", "associationId", anonymous) VALUES ($1, $2, $3, $4)`,
        [p.id, p.authorId, p.associationId, p.anonymous ?? false]
      );
      for (const by of p.republishedBy ?? []) {
        await client.query(
          `INSERT INTO post_republications ("postId", "associationId", "republishedBy") VALUES ($1, $2, 'it')`,
          [p.id, by]
        );
      }
    }
    for (const ev of EVENTS) {
      await client.query(
        `INSERT INTO association_calendar_events (id, "associationId") VALUES ($1, $2)`,
        [ev.id, ev.organiser]
      );
      for (const co of ev.accepted ?? []) {
        await client.query(
          `INSERT INTO association_calendar_event_co_owners (event_id, association_id) VALUES ($1, $2)`,
          [ev.id, co]
        );
      }
      // A PENDING co-organiser is a proposal and nothing else: no co-owner row.
      for (const co of ev.pending ?? []) {
        await client.query(
          `INSERT INTO proposals (kind, "subjectId", "fromAssociationId", "toAssociationId", "proposedBy")
             VALUES ('coorganise', $1, $2, $3, 'it')`,
          [ev.id, ev.organiser, co]
        );
      }
    }
    // WP-E: the per-slice agenda tables, the seeding trigger and migration 261's backfill of what was seeded.
    await client.query(eventSliceSetupSql());
    // These events carried no status (the predicates under test never read one): they are all decided now, by the
    // governors their ceiling reaches - the seeding trigger runs migration 261's backfill for each.
    await client.query(`UPDATE association_calendar_events SET status = 'validated'`);
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('READER_SPACES_SQL and readerSpaces agree for every reader', async () => {
    const all = (await client.query(`SELECT formation, campus FROM spaces`)).rows as SpacePair[];
    expect(all).toHaveLength(10);
    const key = (s: SpacePair) => `${s.formation}|${s.campus}`;
    for (const [id, u] of Object.entries(USERS)) {
      const sql = (await client.query(READER_SPACES_SQL, [id])).rows as SpacePair[];
      const pure = readerSpaces({ campus: u.campus, cursus: u.cursus }, all);
      expect({ id, spaces: sql.map(key).sort() }).toEqual({ id, spaces: pure.map(key).sort() });
    }
    // And the answer is what D16 says, not merely the same in both.
    const icm = (await client.query(READER_SPACES_SQL, ['icmSe'])).rows;
    expect(icm).toEqual([{ formation: 'ICM', campus: 'saint-etienne' }]);
  });

  it('a person holding two couples on two campuses reads both spaces, SQL and pure alike (D6 amended 2026-12-24)', async () => {
    const all = (await client.query(`SELECT formation, campus FROM spaces`)).rows as SpacePair[];
    const key = (s: SpacePair) => `${s.formation}|${s.campus}`;
    const cases: { id: string; campus: string; cursus: unknown; expected: string[] }[] = [
      {
        id: 'twoCampuses',
        campus: 'gardanne',
        cursus: [
          { formation: 'ISMIN', promo: 2024, campus: 'gardanne' },
          { formation: 'ICM', promo: 2026, campus: 'saint-etienne' },
        ],
        expected: ['ICM|saint-etienne', 'ISMIN|gardanne'],
      },
      {
        // A legacy entry with no campus key takes the account campus (the shim).
        id: 'legacyEntry',
        campus: 'gardanne',
        cursus: [{ formation: 'ISMIN', promo: 2024 }],
        expected: ['ISMIN|gardanne'],
      },
      {
        // An entry's own campus wins over the account campus.
        id: 'ownCampusWins',
        campus: 'gardanne',
        cursus: [{ formation: 'ICM', promo: 2026, campus: 'saint-etienne' }],
        expected: ['ICM|saint-etienne'],
      },
      {
        // campus: null holds nothing (only an ABSENT key is the legacy shape): SQL and pure agree.
        id: 'nullCampusEntry',
        campus: 'gardanne',
        cursus: [{ formation: 'ISMIN', promo: 2024, campus: null }],
        expected: [],
      },
    ];
    await client.query('BEGIN');
    try {
      for (const c of cases) {
        await client.query(
          `INSERT INTO users (id, admin, campus, cursus, posts) VALUES ($1, false, $2, $3, '{}')`,
          [c.id, c.campus, JSON.stringify(c.cursus)]
        );
        const sql = (await client.query(READER_SPACES_SQL, [c.id])).rows as SpacePair[];
        const pure = readerSpaces({ campus: c.campus, cursus: c.cursus }, all);
        expect(sql.map(key).sort()).toEqual(c.expected);
        expect(pure.map(key).sort()).toEqual(c.expected);
      }
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('isCampusStaffSql and campusWideReaderCampus agree for every reader (the staff-by-campus door)', async () => {
    for (const [id, u] of Object.entries(USERS)) {
      const { rows } = await client.query(
        `SELECT ${isCampusStaffSql('u')} AS staff FROM users u WHERE u.id = $1`,
        [id]
      );
      const posts = 'posts' in u ? u.posts : [];
      const pure =
        campusWideReaderCampus({ id, campus: u.campus, cursus: u.cursus, posts }) !== null;
      expect({ id, staff: rows[0].staff }).toEqual({ id, staff: pure });
    }
  });

  it('STAFF IS A POST EMSE OR ME (owner, 2026-11-24): isStaffSql, isCampusStaffSql and their pure twins agree', async () => {
    const reviewer = 'staff-twin-reviewer';
    const PROFILES: {
      id: string;
      campus: string | null;
      cursus: unknown[];
      posts: string[];
      staff: boolean;
      campusStaff: boolean;
    }[] = [
      {
        id: 'tw-emse',
        campus: 'saint-etienne',
        cursus: [],
        posts: ['EMSE'],
        staff: true,
        campusStaff: true,
      },
      {
        id: 'tw-me-student',
        campus: 'gardanne',
        cursus: [{ formation: 'ICM', promo: 2024 }],
        posts: ['ME'],
        staff: true,
        campusStaff: true,
      },
      {
        id: 'tw-emse-alumni-student',
        campus: 'saint-etienne',
        cursus: [{ formation: 'ICM', promo: 2020 }],
        posts: ['ALUMNI', 'EMSE'],
        staff: true,
        campusStaff: true,
      },
      {
        id: 'tw-alumni',
        campus: 'saint-etienne',
        cursus: [],
        posts: ['ALUMNI'],
        staff: false,
        campusStaff: false,
      },
      {
        id: 'tw-alumni-student',
        campus: 'saint-etienne',
        cursus: [{ formation: 'ICM', promo: 2020 }],
        posts: ['ALUMNI'],
        staff: false,
        campusStaff: false,
      },
      {
        id: 'tw-nothing',
        campus: 'saint-etienne',
        cursus: [],
        posts: [],
        staff: false,
        campusStaff: false,
      },
      {
        id: 'tw-no-campus',
        campus: null,
        cursus: [],
        posts: ['EMSE'],
        staff: true,
        campusStaff: false,
      },
      {
        id: reviewer,
        campus: 'saint-etienne',
        cursus: [],
        posts: ['EMSE'],
        staff: false,
        campusStaff: false,
      },
    ];
    const saved = process.env.SERVICE_ACCOUNT_USER_ID;
    process.env.SERVICE_ACCOUNT_USER_ID = reviewer;
    try {
      for (const p of PROFILES) {
        await client.query(
          `INSERT INTO users (id, campus, cursus, posts) VALUES ($1, $2, $3, $4)`,
          [p.id, p.campus, JSON.stringify(p.cursus), p.posts]
        );
        const { rows } = await client.query(
          `SELECT ${isStaffSql('u')} AS staff, ${isCampusStaffSql('u')} AS "campusStaff" FROM users u WHERE u.id = $1`,
          [p.id]
        );
        expect({ id: p.id, ...rows[0] }).toEqual({
          id: p.id,
          staff: p.staff,
          campusStaff: p.campusStaff,
        });
        expect({ id: p.id, staff: isStaffProfile(p) }).toEqual({ id: p.id, staff: p.staff });
        expect({ id: p.id, campusStaff: campusWideReaderCampus(p) !== null }).toEqual({
          id: p.id,
          campusStaff: p.campusStaff,
        });
      }
    } finally {
      if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
      else process.env.SERVICE_ACCOUNT_USER_ID = saved;
      await client.query(`DELETE FROM users WHERE id = ANY($1)`, [PROFILES.map((p) => p.id)]);
    }
  });

  it('the gate admits an admin, a reader with a space, a member and an accepted follower - and nobody else', async () => {
    const admitted: string[] = [];
    for (const id of [...EVERYONE, 'nobody-at-all']) {
      const { rows } = await client.query(IN_FEED_AUDIENCE_SQL, [id]);
      if (rows[0].inAudience === true) admitted.push(id);
    }
    expect(admitted.sort()).toEqual([
      'admin',
      'adminIcm',
      'icmSe',
      'icmSe2',
      'isminGa',
      'notBackfilled',
      // No space and no membership, but icmSe accepted them: the feed holds what they are told of
      // (WP-F5, F3 of its review).
      'outsider',
      'staff',
    ]);
  });

  it.each(POSTS.map((p) => [p.label, p] as const))('%s', async (_label, post) => {
    const seen: UserId[] = [];
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT ${postVisibleToViewerSql('posts', '$2')} AS visible FROM posts WHERE posts.id = $1`,
        [post.id, id]
      );
      if (rows[0].visible === true) seen.push(id);
    }
    expect(seen.sort()).toEqual([...post.seenBy].sort());
  });

  it('as a filter in a list, it returns each reader exactly their posts', async () => {
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT posts.id FROM posts WHERE true AND ${postVisibleToViewerSql('posts', '$1')} ORDER BY posts.id`,
        [id]
      );
      const expected = POSTS.filter((p) => p.seenBy.includes(id)).map((p) => p.id);
      expect({ id, posts: rows.map((r) => r.id as string) }).toEqual({ id, posts: expected });
    }
  });

  it('the predicate has no admin door: browsing shows a global admin only what is theirs', async () => {
    // The moderation read of one post is `mayModeratePost` handed to `readPostOpenVerdict`
    // (post-openable.integration.spec.ts), never a disjunct here (owner, 2026-11-15).
    const { rows } = await client.query(
      `SELECT posts.id FROM posts WHERE ${postVisibleToViewerSql('posts', '$1')} ORDER BY posts.id`,
      ['admin']
    );
    // Nothing: the two A2 rows they wrote are A2's, and they are not a member of A2 (the author's door
    // of an entity's post, 2026-11-14) - an admin's personal post would be theirs, as anyone's.
    expect(rows.map((r) => r.id as string)).toEqual([]);
  });

  it('an absent viewer (NULL) sees nothing at all', async () => {
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM posts WHERE ${postVisibleToViewerSql('posts', '$1')}`,
      [null]
    );
    expect(rows[0].n).toBe(0);
  });

  it('announces a post to everyone who can see it, minus its author', async () => {
    const { rows } = await client.query(announceRecipientsSql(false), [POSTS[0].id]);
    expect(rows.map((r) => r.id as string).sort()).toEqual(['adminIcm', 'icmSe', 'icmSe2']);
  });

  it('a republication newly reaches exactly who sees the post AFTER and not BEFORE (D38)', async () => {
    // POSTS[0] is A1's, seen by the ICM Saint-Etienne readers and staff. A2 reaching Gardanne would
    // add isminGa; nobody else gains it, and the author is never counted.
    const newly = await client.query(NEWLY_REACHED_BY_REPUBLICATION_SQL, [POSTS[0].id, A2]);
    expect(newly.rows.map((r) => r.id as string)).toEqual(['isminGa']);

    // Checked against the state itself: write the row, compare after with before, roll back.
    const visibleTo = async () =>
      (
        await client.query(
          `SELECT u.id FROM users u, posts WHERE posts.id = $1
             AND ${postVisibleToUserSql('posts', 'u')} ORDER BY u.id`,
          [POSTS[0].id]
        )
      ).rows.map((r) => r.id as string);
    const before = await visibleTo();
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO post_republications ("postId", "associationId", "republishedBy") VALUES ($1, $2, 'it')`,
        [POSTS[0].id, A2]
      );
      const after = await visibleTo();
      expect(after.filter((id) => !before.includes(id))).toEqual(['isminGa']);
      expect(before.every((id) => after.includes(id))).toBe(true);
    } finally {
      await client.query('ROLLBACK');
    }

    // Republished by its own audience's association again: nobody new.
    const none = await client.query(NEWLY_REACHED_BY_REPUBLICATION_SQL, [POSTS[3].id, A1]);
    expect(none.rows).toEqual([]);
  });

  it('a deleted post takes its republications and its repost proposals with it', async () => {
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO proposals (kind, "subjectId", "fromAssociationId", "toAssociationId", "proposedBy")
           VALUES ('repost', $1, $2, $3, 'staff')`,
        [POSTS[3].id, A1, A2]
      );
      await client.query(`DELETE FROM posts WHERE id = $1`, [POSTS[3].id]);
      const left = await client.query(
        `SELECT (SELECT count(*)::int FROM post_republications WHERE "postId" = $1) AS reps,
                (SELECT count(*)::int FROM proposals WHERE "subjectId" = $1) AS props`,
        [POSTS[3].id]
      );
      expect(left.rows[0]).toEqual({ reps: 0, props: 0 });
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it("announces a personal post to its author's followers who can see it, and no other", async () => {
    // Three follow icmSe, accepted: icmSe2 shares the space, isminGa (Gardanne) and outsider (no
    // space) see the post as followers since WP-F5 - all three are told. adminIcm, who sees it by
    // the space, only ASKED (pending): a request is never announced to.
    const { rows } = await client.query(announceRecipientsSql(true), [POSTS[4].id]);
    expect(rows.map((r) => r.id as string).sort()).toEqual(['icmSe2', 'isminGa', 'outsider']);
  });

  it('a REMOVED follower is announced to no more (WP-F3): the removal is the row every reader reads', async () => {
    await client.query('BEGIN');
    try {
      // The service's own statement, through this file's client: `[rows, rowCount]` as the driver.
      const viaClient = {
        query: async (sql: string, params: unknown[]) => {
          const r = await client.query(sql, params);
          return r.command === 'SELECT' ? r.rows : [r.rows, r.rowCount];
        },
      };
      const requests = new FollowRequestsService(
        {} as never,
        {} as never,
        viaClient as never,
        {
          incr: () => Promise.resolve(1),
          deleteByPattern: () => Promise.resolve(0),
        } as never
      );
      expect(await requests.removeFollower('icmSe', 'icmSe2')).toEqual({ ok: true });
      const { rows } = await client.query(announceRecipientsSql(true), [POSTS[4].id]);
      expect(rows.map((r) => r.id as string).sort()).toEqual(['isminGa', 'outsider']);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('filters the agenda by organiser OR accepted co-organiser: rules, membership, admin', async () => {
    const seen: Record<string, string[]> = {};
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT e.id FROM association_calendar_events e
          WHERE ${eventVisibleToViewerSql('e', '$1')} ORDER BY e.id`,
        [id]
      );
      seen[id] = rows.map((r) => EVENTS.find((ev) => ev.id === r.id)?.label ?? '?');
    }
    expect(seen).toEqual({
      icmSe: ['E1'],
      icmSe2: ['E1'],
      isminGa: ['E2', 'E3', 'E4'],
      admin: [],
      adminIcm: ['E1'],
      staff: ['E1'],
      outsider: [],
      // A member of A3 and nothing else: the event A3 co-organises, never the one A3 was not asked to.
      notBackfilled: ['E3'],
    });
  });

  it.each([
    [{ campus: 'gardanne', formation: null }, ['E2', 'E3', 'E4']],
    [{ campus: 'saint-etienne', formation: null }, ['E1']],
    [{ campus: null, formation: 'ICM' }, ['E1', 'E2', 'E3', 'E4']],
    [{ campus: null, formation: 'ISMIN' }, ['E2', 'E3', 'E4']],
    [{ campus: 'saint-etienne', formation: 'ISMIN' }, []],
  ] as const)('the anonymous agenda selection %j keeps %j (D40)', async (filter, expected) => {
    const params: string[] = [];
    const slot = (v: string | null) => (v === null ? null : `$${params.push(v)}`);
    const sql = eventReachesSpaceMatchingSql('e', {
      campus: slot(filter.campus),
      formation: slot(filter.formation),
    });
    const { rows } = await client.query(
      `SELECT e.id FROM association_calendar_events e WHERE ${sql} ORDER BY e.id`,
      params
    );
    expect(rows.map((r) => EVENTS.find((ev) => ev.id === r.id)?.label)).toEqual(expected);
  });

  // Nobody here holds a read grant; what a grant adds is read-grants.integration.spec.ts's subject.
  it('lists each reader their directory (D37): rules or membership, an admin as anyone', async () => {
    const seen: Record<string, string[]> = {};
    for (const id of EVERYONE) {
      const { rows } = await client.query(
        `SELECT a.name FROM associations a
          WHERE true AND ${associationVisibleToViewerSql('a.id', '$1')} ORDER BY a.name`,
        [id]
      );
      seen[id] = rows.map((r) => r.name as string);
    }
    expect(seen).toEqual({
      icmSe: ['A1'],
      icmSe2: ['A1'],
      isminGa: ['A2'],
      admin: [],
      adminIcm: ['A1'],
      staff: ['A1'],
      outsider: [],
      // A member of A3 sees it in the directory: D37 lists what one belongs to, rules or not.
      notBackfilled: ['A3'],
    });
  });

  it('an INSTITUTION opens to the staff of a campus its rules reach, and nobody else (owner, 2026-11-19)', async () => {
    const INST = '00000000-0000-4000-8000-0000000000f1';
    const ORDINARY = '00000000-0000-4000-8000-0000000000f2';
    await client.query(
      `INSERT INTO associations (id, name, type) VALUES ($1, 'Inst', 'institution'), ($2, 'Plain', 'association')`,
      [INST, ORDINARY]
    );
    await client.query(`DELETE FROM association_audiences WHERE "associationId" IN ($1, $2)`, [
      INST,
      ORDINARY,
    ]);
    // Both address the whole Saint-Etienne campus.
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, 'saint-etienne'), ($2, NULL, 'saint-etienne')`,
      [INST, ORDINARY]
    );
    await client.query(
      `INSERT INTO users (id, admin, campus, cursus, posts) VALUES
        ('staffGa', false, 'gardanne', '[]', '{EMSE}'),
        ('alumniSe', false, 'saint-etienne', '[]', '{ALUMNI}')`
    );
    const seen = async (user: string) =>
      (
        await client.query(
          `SELECT a.name FROM associations a
            WHERE a.id IN ($2, $3) AND ${associationVisibleToViewerSql('a.id', '$1')} ORDER BY a.name`,
          [user, INST, ORDINARY]
        )
      ).rows.map((r) => r.name as string);
    // Staff of the reached campus: the institution, never the ordinary association.
    expect(await seen('staff')).toEqual(['Inst']);
    // Staff of another campus, a no-staff account of the reached campus, a student: not by this door.
    expect(await seen('staffGa')).toEqual([]);
    expect(await seen('alumniSe')).toEqual([]);
    expect(await seen('icmSe')).toEqual(['Inst', 'Plain']);
    // The WRITE paths the door opens ask this same predicate for ONE row by its id:
    // PartnershipsService.claimCard and BookingsService's space gate (assertSpaceVisible) both call
    // associationVisibleTo, so staff of the reached campus may claim and book, other staff may not.
    const manager = {
      query: async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rows,
    };
    expect(await associationVisibleTo(manager, INST, 'staff')).toBe(true);
    expect(await associationVisibleTo(manager, INST, 'staffGa')).toBe(false);
    expect(await associationVisibleTo(manager, INST, 'alumniSe')).toBe(false);
    // The door never opens an ordinary association with the same rules to staff.
    expect(await associationVisibleTo(manager, ORDINARY, 'staff')).toBe(false);
    // The door shrinks with the rules: narrow the institution to Gardanne and the campus is gone.
    await client.query(
      `UPDATE association_audiences SET campus = 'gardanne' WHERE "associationId" = $1`,
      [INST]
    );
    expect(await seen('staff')).toEqual([]);
    expect(await seen('staffGa')).toEqual(['Inst']);
    await client.query(`DELETE FROM users WHERE id IN ('staffGa', 'alumniSe')`);
    await client.query(`DELETE FROM associations WHERE id IN ($1, $2)`, [INST, ORDINARY]);
  });

  it.each([
    [{ campus: 'gardanne', formation: null }, ['A2']],
    [{ campus: 'saint-etienne', formation: null }, ['A1']],
    [{ campus: null, formation: 'ICM' }, ['A1', 'A2']],
    [{ campus: null, formation: 'ISMIN' }, ['A2']],
    [{ campus: 'saint-etienne', formation: 'ISMIN' }, []],
    [{ campus: null, formation: null }, ['A1', 'A2']],
  ] as const)('the map filter %j keeps %j', async (filter, expected) => {
    const params: string[] = [];
    const slot = (v: string | null) => (v === null ? null : `$${params.push(v)}`);
    const sql = associationRulesReachSpaceMatchingSql('a.id', {
      campus: slot(filter.campus),
      formation: slot(filter.formation),
    });
    const { rows } = await client.query(
      `SELECT a.name FROM associations a WHERE ${sql} ORDER BY a.name`,
      params
    );
    expect(rows.map((r) => r.name as string)).toEqual(expected);
  });

  it('an association with no rule is on no campus of the map', async () => {
    const lone = '00000000-0000-4000-8000-0000000000a9';
    await client.query(`INSERT INTO associations (id, name) VALUES ($1, 'lone')`, [lone]);
    try {
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM associations a WHERE a.id = $1 AND ${associationRulesReachSpaceMatchingSql(
          'a.id',
          { campus: null, formation: null }
        )}`,
        [lone]
      );
      expect(rows[0].n).toBe(0);
    } finally {
      await client.query(`DELETE FROM associations WHERE id = $1`, [lone]);
    }
  });

  it('a change of audience applies to a POST ALREADY PUBLISHED: visibility follows the current rule (decision 4)', async () => {
    const post = '00000000-0000-4000-8000-0000000000b1';
    await client.query(
      `INSERT INTO posts (id, "authorId", "associationId") VALUES ($1, 'staff', $2)`,
      [post, A1]
    );
    const seenBy = async () => {
      const seen: string[] = [];
      for (const id of ['icmSe', 'isminGa']) {
        const { rows } = await client.query(
          `SELECT ${postVisibleToViewerSql('p', '$1')} AS v FROM posts p WHERE p.id = $2`,
          [id, post]
        );
        if (rows[0].v === true) seen.push(id);
      }
      return seen;
    };
    try {
      // A1 addresses ICM x saint-etienne: only the ICM student of Saint-Etienne reads it.
      expect(await seenBy()).toEqual(['icmSe']);
      // The audience moves to Gardanne: the SAME stored post now reaches the other reader instead.
      await client.query(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A1]);
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, 'gardanne')`,
        [A1]
      );
      expect(await seenBy()).toEqual(['isminGa']);
    } finally {
      await client.query(`DELETE FROM association_audiences WHERE "associationId" = $1`, [A1]);
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', 'saint-etienne')`,
        [A1]
      );
      await client.query(`DELETE FROM posts WHERE id = $1`, [post]);
    }
  });

  it('a cursus that is not an array matches nothing instead of failing every reader', async () => {
    await client.query(`UPDATE users SET cursus = '{"formation": "ICM"}' WHERE id = 'outsider'`);
    // Without outsider's follow of icmSe, which opens the gate by itself since WP-F5.
    await client.query('BEGIN');
    try {
      await client.query(`DELETE FROM user_follows WHERE "followerUserId" = 'outsider'`);
      const { rows } = await client.query(IN_FEED_AUDIENCE_SQL, ['outsider']);
      expect(rows[0].inAudience).toBe(false);
    } finally {
      await client.query('ROLLBACK');
    }
    // The SPACE rule alone: outsider's accepted follow of icmSe opens one post by itself (WP-F5),
    // which is not what a malformed cursus is about.
    const list = await client.query(
      `SELECT count(*)::int AS n FROM posts WHERE ${postVisibleToViewerSql('posts', '$1', { followers: false })}`,
      ['outsider']
    );
    expect(list.rows[0].n).toBe(0);
  });

  it('holdsCoupleSql (the cold-path twin) agrees with READER_SPACES_SQL on every cursus shape', async () => {
    const all = (await client.query(`SELECT formation, campus FROM spaces`)).rows as SpacePair[];
    const shapes: { id: string; campus: string | null; cursus: unknown }[] = [
      { id: 'sh1', campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2024 }] },
      {
        id: 'sh2',
        campus: 'gardanne',
        cursus: [{ formation: 'ICM', promo: 2026, campus: 'saint-etienne' }],
      },
      {
        id: 'sh3',
        campus: 'gardanne',
        cursus: [{ formation: 'ISMIN', promo: 2024, campus: null }],
      },
      { id: 'sh4', campus: null, cursus: [{ formation: 'ICM', promo: 2024 }] },
      { id: 'sh5', campus: 'saint-etienne', cursus: { formation: 'ICM' } },
      {
        id: 'sh6',
        campus: 'saint-etienne',
        cursus: [{ formation: 'ICM', promo: 2024 }, 'junk', 7, null],
      },
    ];
    await client.query('BEGIN');
    try {
      for (const sh of shapes) {
        await client.query(
          `INSERT INTO users (id, admin, campus, cursus, posts) VALUES ($1, false, $2, $3, '{}')`,
          [sh.id, sh.campus, JSON.stringify(sh.cursus)]
        );
        const hot = new Set(
          ((await client.query(READER_SPACES_SQL, [sh.id])).rows as SpacePair[]).map(
            (r) => `${r.formation}|${r.campus}`
          )
        );
        for (const sp of all) {
          const { rows } = await client.query(
            `SELECT ${holdsCoupleSql('u', '$2', '$3')} AS held FROM users u WHERE u.id = $1`,
            [sh.id, sp.formation, sp.campus]
          );
          expect([sh.id, `${sp.formation}|${sp.campus}`, rows[0].held]).toEqual([
            sh.id,
            `${sp.formation}|${sp.campus}`,
            hot.has(`${sp.formation}|${sp.campus}`),
          ]);
        }
      }
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
