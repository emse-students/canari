/**
 * THE SCOPE OF A BDE MODERATOR (owner, 2026-11-02), against a REAL PostgreSQL - migrations 071 and
 * 072 for the spaces, hand-made minimal tables for the rest.
 *
 * `bde-moderation.ts` decides what a BDE `MODERATE` holder may act on: an association's post or live
 * when the BDE is the association's PARENT (WP-R4 on WP-D2), a person's when that person belongs to one
 * of its spaces, a report by what it is about. The unit specs give these answers as fixtures; this
 * file proves the SQL itself.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL` like `bde.integration.spec.ts`; everything happens in a throwaway
 * schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ForbiddenException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { eventSliceSetupSql } from './event-slices.it-fixture';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { ModerationController } from '../moderation/moderation.controller';
import { ModerationService } from '../moderation/moderation.service';
import { actingPlaceOfPersonAct, noticeBioErased } from '../moderation/moderation-notice';
import {
  journalModerationAct,
  readJournal,
  type JournalEntry,
} from '../moderation/moderation-journal';
import { ERASURE_STATEMENTS, erasureParams } from '../internal/account-erasure';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { applyReportCarryMigration } from '../common/testing/report-carry.it-fixture';
import { createNotificationPreferenceTable } from '../posts/post-notifications.it-schema';
import { AdminQueueSignal } from '../admin-queues/admin-queue-signal.service';
import { AdminQueuesService } from '../admin-queues/admin-queues.service';
import { PG_SESSION_OPTIONS } from '../common/pg-session-options';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';
import { BELL_ROW_GATE, type BellRowRefs } from '../posts/bell-row-gates';
import { memberCanModerateSql } from '../channels/moderation-grant';
import { LEGACY_PERMISSION_MAPPING, roleGrantsModeration } from '../channels/permissions';
import { commentRights, type CommentViewer, type StoredComment } from '../posts/comment-identity';
import {
  BDE_MODERATED_POST_IDS_SQL,
  BDE_MODERATED_USER_IDS_SQL,
  BDE_MODERATES_COMMENT_SQL,
  BDE_MODERATES_LIVE_SQL,
  BDE_MODERATES_REPORT_SQL,
  BDE_MODERATION_READ_OPENS_POST_SQL,
  MODERATION_OUT_OF_SCOPE,
  MODERATION_OUTSIDE_OWN_INSTITUTION,
  MODERATION_RESERVED_SQL,
  MODERATION_RESERVED_TO_PLATFORM_ADMIN,
  MODERATOR_REQUIRED,
  reportInBdeScopeSql,
} from './bde-moderation';

const URL = process.env.SOCIAL_IT_DATABASE_URL;

/**
 * THE SESSION SETTINGS OF EVERY `DataSource` OF THIS SPEC. `jit=off` is the service's own (`AppModule`): on
 * the statements of the admin queues JIT costs seconds a call and, on a loaded machine, tens of them -
 * the report-queue test crossed jest's 60 s with every session of it JIT-compiling (measured
 * 2026-12-06). `lock_timeout` turns a lock nobody releases into a named failure after 20 s instead of
 * a bare "Exceeded timeout"; the only wait this spec stages on purpose lasts a few round trips.
 */
const SPEC_SESSION = `${PG_SESSION_OPTIONS} -c lock_timeout=20000`;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

const { MODERATE, VALIDATE_EVENTS } = AssociationPermissionFlag;

const A = {
  bdeSe: '00000000-0000-4000-8000-0000000000b1', // BDE of ICM x saint-etienne (071)
  bdeGa: '00000000-0000-4000-8000-0000000000b2', // BDE of ICM and ISMIN x gardanne
  clubSe: '00000000-0000-4000-8000-0000000000c1', // rule (ICM, saint-etienne)
  clubGa: '00000000-0000-4000-8000-0000000000c2', // rule (NULL, gardanne)
  clubNone: '00000000-0000-4000-8000-0000000000c4', // no rule: governed by nobody
  // An INSTITUTION whose rule reaches bdeSe's space: no BDE governs an institution (owner,
  // 2026-11-02/03), so no BDE moderates its content - the platform admin's alone.
  instSe: '00000000-0000-4000-8000-0000000000d1', // institution, rule (NULL, saint-etienne)
  listSe: '00000000-0000-4000-8000-0000000000e1', // a campaign LIST, rule (ICM, saint-etienne)
  // bdeSe's CHILD whose audience reaches only gardanne (bdeGa's spaces): moderated by its parent,
  // never by the BDE of the spaces it reaches (WP-R4).
  clubAway: '00000000-0000-4000-8000-0000000000e2', // rule (ICM, gardanne), parent bdeSe
  // An INSTITUTION that GOVERNS a space with no BDE (PDIS x saint-etienne, WP-D1): it answers for
  // that space's agenda, never for its students (owner, 2026-11-15, decision 3).
  instGov: '00000000-0000-4000-8000-0000000000d2',
} as const;

/** The institutions of the fixture; every other entity is an association, but the list. */
const INSTITUTIONS: ReadonlySet<string> = new Set([A.instSe, A.instGov]);

/** The governing parents (WP-D2); clubNone, the BDEs and the institution depend on nobody. */
const PARENT: [string, string][] = [
  [A.clubSe, A.bdeSe],
  [A.clubGa, A.bdeGa],
  [A.listSe, A.bdeSe],
  [A.clubAway, A.bdeSe],
];

const P = {
  clubSePost: '10000000-0000-4000-8000-000000000001',
  clubGaPost: '10000000-0000-4000-8000-000000000002',
  clubNonePost: '10000000-0000-4000-8000-000000000003',
  seStudentPost: '10000000-0000-4000-8000-0000000000a4', // hex letters: its uppercase differs
  gaStudentPost: '10000000-0000-4000-8000-000000000005',
  staffPost: '10000000-0000-4000-8000-000000000006',
  instSePost: '10000000-0000-4000-8000-000000000007',
  // In a BDE's own name. bdeGa's rules also reach bdeSe's space (below), so bdeGaPost is VISIBLE
  // there - and still bdeSe's moderators' to leave alone (owner, 2026-11-03).
  bdeSePost: '10000000-0000-4000-8000-000000000008',
  bdeGaPost: '10000000-0000-4000-8000-000000000009',
  listSePost: '10000000-0000-4000-8000-00000000000b',
  clubAwayPost: '10000000-0000-4000-8000-00000000000d',
  // A student of the space the institution governs, with no BDE.
  pdisStudentPost: '10000000-0000-4000-8000-00000000000e',
} as const;

const L = {
  seLive: '20000000-0000-4000-8000-000000000001', // personal, by seStudent
  gaAssoLive: '20000000-0000-4000-8000-000000000002', // clubGa's
  cutSeLive: '20000000-0000-4000-8000-000000000003', // purged, only its cut is left
  pdisLive: '20000000-0000-4000-8000-000000000004', // personal, by pdisStudent
} as const;

/** Under the institution's own post: a student's comment, and one in a club's name. */
const INST_THREAD = { student: 'cm-inst-st', club: 'cm-inst-club' } as const;

/**
 * THE MATRIX OF THE OWNER'S RULE OF 2026-11-03: BDE A is bdeSe (seMod), BDE B is bdeGa (gaMod). Each
 * publisher below has a live, and a comment under a post of EACH BDE's scope (seStudent's, A's;
 * gaStudent's, B's), so a comment proves the publisher rule where the place alone would have said yes.
 * `forA` / `forB` are what each BDE's moderator may do to that publisher's content in its own scope.
 */
interface MatrixRow {
  who: string;
  post: string;
  asso: string | null;
  author: string;
  /** The comment of this row is posted anonymously (its account hidden from readers). */
  anonymous?: boolean;
  forA: boolean;
  forB: boolean;
}

const MATRIX: readonly MatrixRow[] = [
  {
    who: "BDE B's name",
    post: P.bdeGaPost,
    asso: A.bdeGa,
    author: 'gaMod',
    forA: false,
    forB: true,
  },
  {
    who: "an institution's name",
    post: P.instSePost,
    asso: A.instSe,
    author: 'seStudent',
    forA: false,
    forB: false,
  },
  {
    who: 'an association A governs',
    post: P.clubSePost,
    asso: A.clubSe,
    author: 'seStudent',
    forA: true,
    forB: false,
  },
  {
    who: 'an association B governs',
    post: P.clubGaPost,
    asso: A.clubGa,
    author: 'gaStudent',
    forA: false,
    forB: true,
  },
  {
    who: 'a list A governs',
    post: P.listSePost,
    asso: A.listSe,
    author: 'seStudent',
    forA: true,
    forB: false,
  },
  {
    who: "a student of A's space",
    post: P.seStudentPost,
    asso: null,
    author: 'seStudent',
    forA: true,
    forB: false,
  },
  {
    // Anonymity hides the account from readers, never from the rule: still a person's comment.
    who: "a student of A's space, anonymously",
    post: P.seStudentPost,
    asso: null,
    author: 'seStudent',
    anonymous: true,
    forA: true,
    forB: false,
  },
];

/** The live of matrix row `i`. */
const matrixLive = (i: number) => `21000000-0000-4000-8000-00000000000${i}`;
/** The comment of matrix row `i` under the post of BDE `bde`'s scope. */
const matrixComment = (bde: 'se' | 'ga', i: number) => `mx-${bde}-${i}`;

/**
 * Under seStudent's post: a student's comment with an INSTITUTION's reply, and one with a club's. The
 * reply never shields what it answers (lead, 2026-11-04): each comment is judged on itself.
 */
const THREAD = {
  instReplied: 'th-inst',
  instReply: 'th-inst-r',
  clubReplied: 'th-club',
  clubReply: 'th-club-r',
} as const;

const matrixComments = (bde: 'se' | 'ga') =>
  MATRIX.map((row, i) => ({
    id: matrixComment(bde, i),
    userId: row.author,
    ...(row.asso ? { associationId: row.asso } : {}),
    ...(row.anonymous ? { anonymous: true } : {}),
  }));

maybe('BDE moderation scope against PostgreSQL', () => {
  const schema = `bdemod_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  const posts = async (moderator: string) =>
    (await client.query(BDE_MODERATED_POST_IDS_SQL, [moderator, Object.values(P)])).rows
      .map((r) => r.id as string)
      .sort();

  beforeAll(async () => {
    client = new Client({ connectionString: URL, options: PG_SESSION_OPTIONS });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
        "isBDE" boolean NOT NULL DEFAULT false, type varchar NOT NULL DEFAULT 'association',
        "parentAssociationId" uuid);
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions integer NOT NULL DEFAULT 0);
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "associationId" uuid NOT NULL);
      CREATE TABLE users (id varchar(255) PRIMARY KEY, campus varchar, cursus jsonb, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE posts (id uuid PRIMARY KEY, kind varchar(16), "authorId" varchar(255), "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb,
        comments jsonb, "scheduledAt" timestamptz);
      CREATE TABLE lives (id uuid PRIMARY KEY, "broadcasterId" varchar(255) NOT NULL,
        "associationId" uuid);
      CREATE TABLE live_cuts ("liveId" uuid PRIMARY KEY, "broadcasterId" varchar(255) NOT NULL,
        "associationId" uuid);
      CREATE TABLE content_reports (id uuid PRIMARY KEY, "contentType" varchar(30) NOT NULL,
        "contentId" varchar NOT NULL, "reporterId" varchar NOT NULL DEFAULT 'r',
        reason varchar(50) NOT NULL DEFAULT 'spam', details text, status varchar(20) NOT NULL
        DEFAULT 'pending', "reviewedBy" varchar, "reviewedAt" timestamptz, "reportedUserId" varchar,
        "createdAt" timestamp NOT NULL DEFAULT now());
      CREATE TABLE live_chat_reported_lines ("reportId" uuid PRIMARY KEY, "liveId" uuid NOT NULL,
        "liveAssociationId" uuid, "liveBroadcasterId" varchar(255));
      CREATE TABLE post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
        "recipientId" varchar, type varchar NOT NULL DEFAULT '', "actorId" varchar,
        "actorName" varchar, meta jsonb,
        "commentId" varchar(255), text varchar NOT NULL);
      -- A community's members and roles, as production stores them: two simple-array columns of
      -- comma-separated text. The report regulators read them for a reported nickname (2026-12-01).
      CREATE TABLE channel_roles (id uuid PRIMARY KEY, "workspaceId" uuid NOT NULL,
        permissions text NOT NULL DEFAULT '');
      CREATE TABLE channel_members (id uuid PRIMARY KEY, "workspaceId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, "roleIds" text NOT NULL DEFAULT '',
        nickname varchar(100), "nicknameSetBy" varchar(255), "nicknameSetAt" timestamptz);
    `);
    // The moderation journal (migration 195), and the bio erasures it adopts (core-service 035):
    // every act below journals itself, and the journal's scope is proven on this very fixture.
    await createModerationJournal(client);
    // One bell notice per erased bio, from the schema (migration 200).
    await client.query(migration('200_post_notifications_erasure_unique.sql'));
    // The notice of a moderation act is written only while the person's category is on.
    await createNotificationPreferenceTable((sql) => client.query(sql));
    await client.query(
      readFileSync(
        join(
          __dirname,
          '..',
          '..',
          '..',
          'core-service',
          'src',
          'migrations',
          '035_bio_erasures.sql'
        ),
        'utf8'
      )
    );
    await client.query(`ALTER TABLE users ADD COLUMN "displayName" varchar`);
    for (const [key, id] of Object.entries(A)) {
      const type = INSTITUTIONS.has(id) ? 'institution' : key === 'listSe' ? 'list' : 'association';
      await client.query(
        `INSERT INTO associations (id, name, "isBDE", type) VALUES ($1, $2, $3, $4)`,
        [id, key, key === 'bdeSe', type]
      );
    }
    for (const [child, parent] of PARENT) {
      await client.query(`UPDATE associations SET "parentAssociationId" = $2 WHERE id = $1`, [
        child,
        parent,
      ]);
    }
    await client.query(migration('071_spaces.sql'));
    await client.query(migration('072_drop_is_bde.sql'));
    // The report entity names carriedText (migration 259) in every SELECT it builds.
    await applyReportCarryMigration(client);
    await client.query(`DELETE FROM association_audiences`);
    const rules: [string, string | null, string][] = [
      [A.bdeSe, 'ICM', 'saint-etienne'],
      [A.bdeGa, 'ICM', 'gardanne'],
      [A.bdeGa, 'ICM', 'saint-etienne'], // bdeGa's posts are seen in bdeSe's space too
      [A.clubSe, 'ICM', 'saint-etienne'],
      [A.clubGa, null, 'gardanne'],
      [A.instSe, null, 'saint-etienne'],
      [A.listSe, 'ICM', 'saint-etienne'],
      [A.clubAway, 'ICM', 'gardanne'],
    ];
    for (const [asso, formation, campus] of rules) {
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
        [asso, formation, campus]
      );
    }
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'gardanne' AND formation IN ('ISMIN', 'ICM')`,
      [A.bdeGa]
    );
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'saint-etienne' AND formation = 'PDIS'`,
      [A.instGov]
    );
    const members: [string, string, number][] = [
      ['seMod', A.bdeSe, MODERATE],
      ['gaMod', A.bdeGa, MODERATE],
      ['seVal', A.bdeSe, VALIDATE_EVENTS], // another BDE flag: moderates nothing
      ['clubMod', A.clubSe, MODERATE], // MODERATE in a mere club: inert
      ['instMod', A.instSe, MODERATE], // the institution's own moderator (decision 4)
      ['govMod', A.instGov, MODERATE], // MODERATE in an institution governing a space (decision 3)
    ];
    for (const [userId, asso, permissions] of members) {
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
        [asso, userId, permissions]
      );
    }
    const users: [string, string | null, unknown][] = [
      ['seStudent', 'saint-etienne', [{ formation: 'ICM', promo: 2027 }]],
      ['gaStudent', 'gardanne', [{ formation: 'ISMIN', promo: 2027 }]],
      ['staff', 'saint-etienne', []], // a campus and no cursus: no space
      ['seVal', 'saint-etienne', []], // an event validator: its account exists, so it IS a manager
      ['seMod', 'saint-etienne', [{ formation: 'ICM', promo: 2026 }]],
      ['gaMod', 'gardanne', [{ formation: 'ICM', promo: 2026 }]],
      ['pdisStudent', 'saint-etienne', [{ formation: 'PDIS', promo: 2027 }]],
    ];
    for (const [id, campus, cursus] of users) {
      await client.query(`INSERT INTO users (id, campus, cursus) VALUES ($1, $2, $3)`, [
        id,
        campus,
        JSON.stringify(cursus),
      ]);
    }
    const postRows: [string, string, string | null, unknown[]][] = [
      [P.clubSePost, 'seStudent', A.clubSe, [{ id: 'cm-se', userId: 'gaStudent' }]],
      [P.clubGaPost, 'gaStudent', A.clubGa, []],
      [P.clubNonePost, 'seStudent', A.clubNone, []],
      [
        P.seStudentPost,
        'seStudent',
        null,
        [
          ...matrixComments('se'),
          { id: THREAD.instReplied, userId: 'gaStudent' },
          {
            id: THREAD.instReply,
            userId: 'seStudent',
            associationId: A.instSe,
            parentId: THREAD.instReplied,
          },
          { id: THREAD.clubReplied, userId: 'gaStudent' },
          {
            id: THREAD.clubReply,
            userId: 'seStudent',
            associationId: A.clubSe,
            parentId: THREAD.clubReplied,
          },
        ],
      ],
      [
        P.gaStudentPost,
        'gaStudent',
        null,
        [{ id: 'cm-ga', userId: 'seStudent' }, ...matrixComments('ga')],
      ],
      [P.staffPost, 'staff', null, []],
      [
        P.instSePost,
        'seStudent',
        A.instSe,
        [
          { id: INST_THREAD.student, userId: 'gaStudent' },
          { id: INST_THREAD.club, userId: 'seStudent', associationId: A.clubSe },
        ],
      ],
      [P.bdeSePost, 'seMod', A.bdeSe, []],
      [P.bdeGaPost, 'gaMod', A.bdeGa, []],
      [P.listSePost, 'seStudent', A.listSe, []],
      [P.clubAwayPost, 'gaStudent', A.clubAway, []],
      [P.pdisStudentPost, 'pdisStudent', null, []],
    ];
    for (const [id, author, asso, comments] of postRows) {
      await client.query(
        `INSERT INTO posts (id, "authorId", "associationId", comments) VALUES ($1, $2, $3, $4)`,
        [id, author, asso, JSON.stringify(comments)]
      );
    }
    await client.query(`INSERT INTO lives VALUES ($1, 'seStudent', NULL), ($2, 'gaStudent', $3)`, [
      L.seLive,
      L.gaAssoLive,
      A.clubGa,
    ]);
    await client.query(`INSERT INTO lives VALUES ($1, 'pdisStudent', NULL)`, [L.pdisLive]);
    await client.query(`INSERT INTO live_cuts VALUES ($1, 'seStudent', NULL)`, [L.cutSeLive]);
    for (const [i, row] of MATRIX.entries()) {
      await client.query(`INSERT INTO lives VALUES ($1, $2, $3)`, [
        matrixLive(i),
        row.author,
        row.asso,
      ]);
    }
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('a BDE moderates the posts of its governed spaces, association and personal alike', async () => {
    expect(await posts('seMod')).toEqual(
      [P.clubSePost, P.seStudentPost, P.bdeSePost, P.listSePost, P.clubAwayPost].sort()
    );
    expect(await posts('gaMod')).toEqual([P.clubGaPost, P.gaStudentPost, P.bdeGaPost].sort());
  });

  it("moderates a CHILD's posts wherever its audience reaches, and not the BDE of those spaces (WP-R4)", async () => {
    // clubAway depends on bdeSe and addresses only gardanne, which bdeGa governs.
    expect(await posts('seMod')).toContain(P.clubAwayPost);
    expect(await posts('gaMod')).not.toContain(P.clubAwayPost);
    // A refusal is classified by who CAN act: gaMod's refusal on clubAway is out of scope (its
    // parent moderates it), one on a parentless club is the platform admin's (B2).
    const reserved = async (post: string) =>
      (await client.query(MODERATION_RESERVED_SQL, ['post', post, null])).rows[0]
        .reserved as boolean;
    expect(await reserved(P.clubAwayPost)).toBe(false);
    expect(await reserved(P.clubNonePost)).toBe(true);
    // A hand-written parent on the INSTITUTION (migration 131 refuses one) moderates nothing (G9).
    await client.query('BEGIN');
    try {
      await client.query(`UPDATE associations SET "parentAssociationId" = $2 WHERE id = $1`, [
        A.instSe,
        A.bdeSe,
      ]);
      expect(await posts('seMod')).not.toContain(P.instSePost);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('answers the same for a post id spelled in uppercase (`mayModeratePost`)', async () => {
    // The service on the real query: Postgres answers lowercase ids, so the asked id is lowercased
    // before its `.has()` - otherwise an uppercase id is refused for a post its BDE moderates.
    const service = Object.assign(Object.create(AssociationsService.prototype), {
      memberRepo: {
        query: async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows,
      },
      logger: new Logger('bde-moderation.it'),
    }) as AssociationsService;
    const upper = P.seStudentPost.toUpperCase();
    // Not vacuous: the fixture carries hex letters, so the uppercase spelling is another string.
    expect(upper).not.toBe(P.seStudentPost);
    expect(await service.mayModeratePost('seMod', upper)).toBe(true);
    expect(await service.mayModeratePost('seMod', P.seStudentPost)).toBe(true);
    expect(await service.mayModeratePost('gaMod', upper)).toBe(false);
    // `moderatedPostIds` answers in the lowercase the rows carry, the admin's whole set included -
    // so a page's `.has(row.id)` finds a post asked for in uppercase.
    expect((await service.moderatedPostIds('seMod', [upper])).has(P.seStudentPost)).toBe(true);
    expect(
      (await service.moderatedPostIds(undefined, [upper], { isGlobalAdmin: true })).has(
        P.seStudentPost
      )
    ).toBe(true);
  });

  it('leaves an association with no rule and a person with no space to the platform admin', async () => {
    for (const who of ['seMod', 'gaMod']) {
      const mine = await posts(who);
      expect(mine).not.toContain(P.clubNonePost);
      expect(mine).not.toContain(P.staffPost);
    }
  });

  it("never lets a BDE moderate an institution's post, though its rule reaches the BDE's space", async () => {
    // The institution's rule reaches bdeSe's space (ICM x saint-etienne), as clubSe's does - and
    // clubSe's post IS seMod's. The institution's is nobody's but the platform admin's.
    expect(await posts('seMod')).toContain(P.clubSePost);
    expect(await posts('seMod')).not.toContain(P.instSePost);
    expect(await posts('gaMod')).not.toContain(P.instSePost);
  });

  it("never lets a BDE moderate a post in ANOTHER BDE's name, though it is seen in its spaces (owner, 2026-11-03)", async () => {
    // bdeGa's rules reach bdeSe's space, as clubSe's do; clubSe's post is seMod's, bdeGa's is not.
    expect(await posts('seMod')).toContain(P.clubSePost);
    expect(await posts('seMod')).not.toContain(P.bdeGaPost);
    expect(await posts('gaMod')).not.toContain(P.bdeSePost);
    // Each BDE's own post stays its own moderators'.
    expect(await posts('seMod')).toContain(P.bdeSePost);
    expect(await posts('gaMod')).toContain(P.bdeGaPost);
  });

  it('grants nothing to another BDE flag, nor to MODERATE held in a mere club', async () => {
    expect(await posts('seVal')).toEqual([]);
    expect(await posts('clubMod')).toEqual([]);
  });

  it('scopes people: a BDE moderates the members of its spaces only', async () => {
    const users = async (moderator: string) =>
      (
        await client.query(BDE_MODERATED_USER_IDS_SQL, [
          moderator,
          ['seStudent', 'gaStudent', 'staff'],
        ])
      ).rows
        .map((r) => r.id as string)
        .sort();
    expect(await users('seMod')).toEqual(['seStudent']);
    expect(await users('gaMod')).toEqual(['gaStudent']);
  });

  it('scopes lives, reading the cut once the live row is gone', async () => {
    const live = async (moderator: string, id: string) =>
      (await client.query(BDE_MODERATES_LIVE_SQL, [moderator, id])).rows[0].moderates as boolean;
    expect(await live('seMod', L.seLive)).toBe(true);
    expect(await live('seMod', L.gaAssoLive)).toBe(false);
    expect(await live('gaMod', L.gaAssoLive)).toBe(true);
    expect(await live('seMod', L.cutSeLive)).toBe(true);
    expect(await live('gaMod', L.cutSeLive)).toBe(false);
    // The id is cast on the parameter side: either case matches, and a non-uuid matches nothing
    // instead of raising.
    expect(await live('seMod', L.seLive.toUpperCase())).toBe(true);
    expect(await live('seMod', 'not-a-uuid')).toBe(false);
  });

  it('narrows the report queue by what each report is about', async () => {
    const reports: [string, string, string][] = [
      ['30000000-0000-4000-8000-000000000001', 'post', P.seStudentPost],
      ['30000000-0000-4000-8000-000000000002', 'post', P.gaStudentPost],
      // A comment is judged by its post: cm-ga, written by seStudent, sits under gaStudent's post.
      ['30000000-0000-4000-8000-000000000003', 'comment', 'cm-ga'],
      ['30000000-0000-4000-8000-000000000004', 'comment', 'cm-se'],
      ['30000000-0000-4000-8000-000000000005', 'user', 'seStudent'],
      ['30000000-0000-4000-8000-000000000006', 'live', L.gaAssoLive],
      ['30000000-0000-4000-8000-000000000007', 'live_chat', 'msg-1'],
      ['30000000-0000-4000-8000-000000000008', 'post', '10000000-0000-4000-8000-0000000000ff'],
      // A free-text contentId that is no uuid: matches nothing, raises nothing.
      ['30000000-0000-4000-8000-000000000009', 'post', 'not-a-uuid'],
    ];
    for (const [id, type, contentId] of reports) {
      await client.query(
        `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, $2, $3)`,
        [id, type, contentId]
      );
    }
    await client.query(`INSERT INTO live_chat_reported_lines VALUES ($1, $2)`, [
      reports[6][0],
      L.seLive,
    ]);
    const queue = async (moderator: string) =>
      (
        await client.query(
          `SELECT r.id FROM content_reports r WHERE ${reportInBdeScopeSql('r', '$1')} ORDER BY r.id`,
          [moderator]
        )
      ).rows.map((r) => (r.id as string).slice(-1));
    // A report whose post is gone (8) is the platform admin's.
    expect(await queue('seMod')).toEqual(['1', '4', '5', '7']);
    expect(await queue('gaMod')).toEqual(['2', '3', '6']);
    const one = async (moderator: string, id: string) =>
      (await client.query(BDE_MODERATES_REPORT_SQL, [moderator, id])).rows[0].moderates as boolean;
    expect(await one('seMod', reports[0][0])).toBe(true);
    expect(await one('seMod', reports[1][0])).toBe(false);
    expect(await one('seMod', 'not-a-uuid')).toBe(false);
  });

  it('narrows the queue the same through TypeORM, as `ModerationService.listAllReports` builds it', async () => {
    // The service's own query builder, on the real tables: its `:scopeModerator` placeholder and the
    // fragment's `::casts` and regex go through TypeORM's parameter rewriting, which the raw `pg`
    // queries above do not exercise.
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [ContentReport],
      synchronize: false,
      extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
    });
    await ds.initialize();
    try {
      const queue = async (moderator: string) =>
        (
          await ds
            .getRepository(ContentReport)
            .createQueryBuilder('r')
            .where(reportInBdeScopeSql('r', ':scopeModerator'), { scopeModerator: moderator })
            .orderBy('r.id', 'ASC')
            .getMany()
        ).map((r) => r.id.slice(-1));
      expect(await queue('seMod')).toEqual(['1', '4', '5', '7']);
      expect(await queue('gaMod')).toEqual(['2', '3', '6']);
      expect(await queue('seVal')).toEqual([]);
    } finally {
      await ds.destroy();
    }
  });

  it("counts each caller's pending reports and events within the reach its queue applies (`AdminQueuesService`)", async () => {
    // The queue's reports (above) stay; one of seMod's is dismissed, so it no longer waits.
    await client.query(`UPDATE content_reports SET status = 'dismissed' WHERE id = $1`, [
      '30000000-0000-4000-8000-000000000004',
    ]);
    await client.query(
      `ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'pending'`
    );
    // The series the queue also counts (moved sessions waiting): migration 249, whose table takes its
    // uuid default from `uuid-ossp`, as production's `synchronize` prerequisites install it.
    await client.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await client.query(migration('249_calendar_event_recurrence.sql'));
    await client.query(
      `INSERT INTO association_calendar_events ("associationId", status) VALUES
         ($1, 'pending'), ($1, 'validated'), ($2, 'pending'), ($3, 'pending')`,
      [A.clubSe, A.clubGa, A.clubNone]
    );
    // The queue's agenda count reads the event's own slices (WP-E): the tables, and the validated
    // event's decisions as migration 260 would have written them.
    await client.query(eventSliceSetupSql());
    await client.query(
      `CREATE TABLE IF NOT EXISTS profile_correction_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "userId" varchar NOT NULL, status varchar(16) NOT NULL DEFAULT 'pending')`
    );
    await client.query(
      `INSERT INTO profile_correction_requests ("userId", status) VALUES ('a', 'pending'), ('b', 'refused')`
    );
    // The creation requests (migration 246), reduced to the columns the queue's count reads (`status`,
    // `bdeId`): one PENDING request addressed to clubNone, which has no MANAGE_ASSO holder, so only the
    // platform admin may decide it; a refused one that must not count.
    await client.query(
      `CREATE TABLE IF NOT EXISTS association_creation_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "bdeId" uuid NOT NULL, status varchar(16) NOT NULL DEFAULT 'pending')`
    );
    await client.query(
      `INSERT INTO association_creation_requests ("bdeId", status) VALUES ($1, 'pending'), ($1, 'refused')`,
      [A.clubNone]
    );
    // core-service's Alumni duplicates (migrations 028, 029, 031): one waiting, one marked for a
    // merge, one whose mark was cancelled (waits again), one resolved; then an open merge of an
    // account never flagged (a manual one), a flag whose merge is only REQUESTED, and a COMPLETED
    // merge. EVERY open merge counts, marked or not, with no clock (owner, 2026-12-09).
    await client.query(
      `CREATE TABLE IF NOT EXISTS alumni_merges ("duplicateUuid" varchar(36) NOT NULL,
         "markedAt" timestamptz, "completedAt" timestamptz, "cancelledAt" timestamptz);
       CREATE TABLE IF NOT EXISTS alumni_duplicate_flags ("duplicateUuid" uuid PRIMARY KEY,
         "resolvedAt" timestamptz)`
    );
    await client.query(
      `INSERT INTO alumni_duplicate_flags ("duplicateUuid", "resolvedAt") VALUES
         ('00000000-0000-4000-8000-000000000a01', NULL), ('00000000-0000-4000-8000-000000000a02', NULL),
         ('00000000-0000-4000-8000-000000000a03', NULL), ('00000000-0000-4000-8000-000000000a04', now()),
         ('00000000-0000-4000-8000-000000000a06', NULL)`
    );
    await client.query(
      `INSERT INTO alumni_merges ("duplicateUuid", "markedAt", "completedAt", "cancelledAt") VALUES
         ('00000000-0000-4000-8000-000000000a02', now() - interval '20 days', NULL, NULL),
         ('00000000-0000-4000-8000-000000000a03', now(), now(), now()),
         ('00000000-0000-4000-8000-000000000a05', now(), NULL, NULL),
         ('00000000-0000-4000-8000-000000000a06', NULL, NULL, NULL),
         ('00000000-0000-4000-8000-000000000a07', now(), now(), NULL)`
    );
    // Migration 192: which items each staff member has already seen (the navigation bar's dot).
    await client.query(migration('192_admin_queue_seen.sql'));
    await client.query(migration('193_admin_queue_seen_triggers.sql'));
    // Named, so the wait below is about THIS pool's sessions and no other suite's.
    const markingApp = `bdemod_${schema}`.slice(0, 60);
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [ContentReport],
      synchronize: false,
      extra: {
        options: `${SPEC_SESSION} -c search_path=${schema},public -c application_name=${markingApp}`,
      },
    });
    await ds.initialize();
    try {
      // The doors are the service's (asserted elsewhere); the counts' REACH is the SQL's, proved here.
      const tiers: Record<string, { moderates: boolean; validates: boolean }> = {
        seMod: { moderates: true, validates: false },
        gaMod: { moderates: true, validates: false },
        seVal: { moderates: false, validates: true },
        seStudent: { moderates: false, validates: false },
      };
      const queues = new AdminQueuesService(
        ds.getRepository(ContentReport),
        {
          isContentModerator: async (u: string) => tiers[u]?.moderates ?? false,
          isUserBdeAdmin: async (u: string) => tiers[u]?.validates ?? false,
          // The requests door (MANAGE_ASSO in some BDE) is not a tier of this scenario: nobody decides
          // association requests here, so no caller gets that queue and the counts below stay exact.
          isAssociationSuperAdmin: async () => false,
        } as never,
        {} as never,
        { changedFor: async () => undefined } as never
      );
      // seMod's reach is 1, 4, 5, 7 (above); 4 was dismissed. No agenda, no corrections: not its queues.
      expect(await queues.pendingCounts('seMod', false)).toEqual({ moderation: 3 });
      expect(await queues.pendingCounts('gaMod', false)).toEqual({ moderation: 3 });
      // seVal validates bdeSe's spaces: clubSe's pending event, not clubGa's nor the ungoverned one.
      expect(await queues.pendingCounts('seVal', false)).toEqual({ agenda: 1 });
      // A member with no tier is told nothing - not even that a queue is empty.
      expect(await queues.pendingCounts('seStudent', false)).toEqual({});
      // The platform admin: every pending item of all four (the duplicates: the waiting flag, the
      // one whose mark was cancelled, and EVERY open merge - the old marked one, the manual one with
      // no flag, the requested one; the resolved flag and the completed merge are not pending).
      expect(await queues.pendingCounts('anyone', true)).toEqual({
        'profile-corrections': 1,
        moderation: 8,
        // clubSe's event has a manager (seVal): not the admin's work (owner, 2026-12-16).
        agenda: 2,
        'alumni-duplicates': 5,
        // The one pending request of a BDE nobody manages; the refused one is history.
        'association-requests': 1,
      });

      // WHAT THE NAVIGATION BAR'S DOT COUNTS (owner, 2026-12-01, migration 192): the pending items the
      // caller never had listed. Nothing is seen at first, so the dot counts the whole queue.
      expect((await queues.queueStatus('seMod', false)).unseen).toEqual({ moderation: 3 });
      expect((await queues.queueStatus('seVal', false)).unseen).toEqual({ agenda: 1 });
      const mine = (
        await client.query(
          `SELECT r.id FROM content_reports r WHERE r.status = 'pending' AND ${reportInBdeScopeSql('r', '$1')} ORDER BY r.id`,
          ['seMod']
        )
      ).rows.map((r: { id: string }) => r.id);
      expect(mine).toHaveLength(3);
      // A page that drew two of the three: those two stop counting, the third stays news. A REAL
      // pending report outside seMod's reach (gaStudent's post, 0002: the scope half of the INSERT)
      // and an id that is no report records nothing.
      const outOfScope = '30000000-0000-4000-8000-000000000002';
      expect(mine).not.toContain(outOfScope);
      const first = await queues.markSeen('seMod', false, 'moderation', [
        mine[0],
        mine[1],
        outOfScope,
        '30000000-0000-4000-8000-000000000099',
      ]);
      expect(first.marked).toBe(2);
      // The answer carries the status AFTER the write: the asking session needs no second request.
      expect(first.unseen).toEqual({ moderation: 1 });
      expect(first.counts).toEqual({ moderation: 3 });
      // Marking what is already marked writes and tells nothing.
      expect((await queues.markSeen('seMod', false, 'moderation', [mine[0]])).marked).toBe(0);
      const seenRows = async (user: string, queue: string) =>
        (
          await client.query(
            `SELECT "itemId" FROM admin_queue_seen WHERE "userId" = $1 AND queue = $2 ORDER BY "itemId"`,
            [user, queue]
          )
        ).rows.map((r: { itemId: string }) => r.itemId);
      expect(await seenRows('seMod', 'moderation')).toEqual(
        [mine[0], mine[1]].sort((a, b) => (a < b ? -1 : 1))
      );
      // Another account's markers are its own: gaMod has seen nothing.
      expect((await queues.queueStatus('gaMod', false)).unseen).toEqual({ moderation: 3 });
      // A NEW report after the last viewing lights the dot again.
      await client.query(
        `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, 'post', $2)`,
        ['30000000-0000-4000-8000-0000000000aa', P.clubSePost]
      );
      expect((await queues.queueStatus('seMod', false)).unseen).toEqual({ moderation: 2 });
      // A marker NEVER OUTLIVES ITS ITEM'S WAIT, whichever code path moved the item: the trigger
      // deletes it in the statement that handles the report, with no marking in between.
      await client.query(`UPDATE content_reports SET status = 'dismissed' WHERE id = $1`, [
        mine[0],
      ]);
      expect(await seenRows('seMod', 'moderation')).toEqual([mine[1]]);
      await client.query(`DELETE FROM content_reports WHERE id = $1`, [mine[1]]);
      expect(await seenRows('seMod', 'moderation')).toEqual([]);
      await client.query(`DELETE FROM content_reports WHERE id = $1`, [
        '30000000-0000-4000-8000-0000000000aa',
      ]);

      // The agenda: the same marker, per event; a validator never sees a queue it cannot act on.
      const ev = (
        await client.query(
          `SELECT e.id FROM association_calendar_events e WHERE e.status = 'pending' AND e."associationId" = $1`,
          [A.clubSe]
        )
      ).rows[0].id as string;
      expect((await queues.markSeen('seVal', false, 'agenda', [ev])).marked).toBe(1);
      expect((await queues.queueStatus('seVal', false)).unseen).toEqual({ agenda: 0 });
      expect((await queues.queueStatus('seVal', false)).counts).toEqual({ agenda: 1 });
      await expect(queues.markSeen('seVal', false, 'moderation', [ev])).rejects.toBeInstanceOf(
        ForbiddenException
      );
      // A validator is not a moderator: the agenda marker of an event outside its reach records nothing.
      const clubGaEvent = (
        await client.query(
          `SELECT e.id FROM association_calendar_events e WHERE e.status = 'pending' AND e."associationId" = $1`,
          [A.clubGa]
        )
      ).rows[0].id as string;
      expect((await queues.markSeen('seVal', false, 'agenda', [clubGaEvent])).marked).toBe(0);
      // A VALIDATED event that is reopened is news again. The marker leaves with the validation (the
      // trigger, same transaction), and the reopening is the statement co-organiser acceptance runs
      // (`CoorganisationService`), so the account sees it as new without any code of ours in between.
      await client.query(
        `UPDATE association_calendar_events SET status = 'validated' WHERE id = $1`,
        [ev]
      );
      expect(await seenRows('seVal', 'agenda')).toEqual([]);
      // A reopening deletes the slices' decisions with it (`clearDecisions`).
      await client.query(`DELETE FROM association_calendar_event_decisions WHERE event_id = $1`, [
        ev,
      ]);
      await client.query(
        `UPDATE association_calendar_events SET status = 'pending' WHERE id = $1 AND status = 'validated'`,
        [ev]
      );
      expect((await queues.queueStatus('seVal', false)).unseen).toEqual({ agenda: 1 });
      // A seen event that is DELETED while pending leaves no marker behind.
      await queues.markSeen('seVal', false, 'agenda', [ev]);
      expect(await seenRows('seVal', 'agenda')).toEqual([ev]);
      await client.query(`DELETE FROM association_calendar_events WHERE id = $1`, [ev]);
      expect(await seenRows('seVal', 'agenda')).toEqual([]);

      // A HANDLING RUNNING AT THE SAME TIME as a marking: the marking waits for the row, re-checks
      // `pending` on the committed version and records nothing, so no marker outlives the wait (the
      // trigger had already run when the marking would have written). A second connection holds the
      // handling open.
      const racing = '30000000-0000-4000-8000-0000000000bb';
      await client.query(
        `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, 'post', $2)`,
        [racing, P.clubSePost]
      );
      await client.query('BEGIN');
      let marking: Promise<{ marked: number }> | undefined;
      try {
        await client.query(`UPDATE content_reports SET status = 'dismissed' WHERE id = $1`, [
          racing,
        ]);
        marking = queues.markSeen('seMod', false, 'moderation', [racing]);
        // Wait until the marking is blocked on the row, read from the server for THIS pool's sessions
        // only, ending in a named failure (never a clock, never the whole database). The probe runs on
        // the POOL, outside `client`'s transaction: inside one, pg_stat_activity is a snapshot frozen at
        // its first read, so the wait could never be seen.
        const waited = await untilWaiting({
          what: 'the marking of a report being handled',
          waiting: async () =>
            (
              (await ds.query(
                `SELECT count(*)::int AS n FROM pg_stat_activity
                  WHERE application_name = $1 AND wait_event_type = 'Lock'`,
                [markingApp]
              )) as { n: number }[]
            )[0].n,
          settled: settledFlag(marking),
          dump: async () => await ds.query(ACTIVITY_DUMP_SQL),
        });
        expect(waited.outcome).toBe('waiting');
      } finally {
        await client.query('COMMIT');
      }
      expect((await marking!).marked).toBe(0);
      expect(await seenRows('seMod', 'moderation')).toEqual([]);
      await client.query(`DELETE FROM content_reports WHERE id = $1`, [racing]);
    } finally {
      await ds.destroy();
      await client.query(`UPDATE content_reports SET status = 'pending'`);
    }
  });

  it('pings only the accounts that may act on a change, with nothing in the frame (`AdminQueueSignal`)', async () => {
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false`
    );
    await client.query(
      `INSERT INTO users (id, admin) VALUES ('platform', true) ON CONFLICT (id) DO UPDATE SET admin = true`
    );
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [ContentReport],
      synchronize: false,
      // The service's own session settings, as `AppModule` opens its pool: with JIT on, this
      // one statement compiles for ~2 s whatever it reads (measured 2026-11-18).
      extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
    });
    await ds.initialize();
    const sent: { type: string; data: unknown; userIds: string[] }[] = [];
    const signal = new AdminQueueSignal(ds, {
      publishChannelEvent: async (type: string, data: unknown, userIds: string[]) => {
        sent.push({ type, data, userIds: [...userIds].sort() });
      },
    } as never);
    const told = async (change: Parameters<AdminQueueSignal['changed']>[0]) => {
      sent.length = 0;
      await signal.changed(change);
      expect(sent).toHaveLength(1);
      expect(sent[0].type).toBe('admin.queues.changed');
      expect(sent[0].data).toEqual({});
      return sent[0].userIds;
    };
    try {
      // EXACTLY the accounts the queue's own scope admits, report by report - every content type,
      // the comments (3, 4) included, whose branch the signal tests over posts it resolved first
      // rather than the queue's per-moderator set: the two forms must name the same people.
      const staff = (
        await client.query(
          `SELECT DISTINCT "userId" AS uid FROM association_members WHERE permissions <> 0`
        )
      ).rows.map((r) => r.uid as string);
      for (let n = 1; n <= 9; n++) {
        const reportId = `30000000-0000-4000-8000-00000000000${n}`;
        const admitted: string[] = [];
        for (const uid of staff) {
          // Through `ds` (JIT off, as the service runs): the raw client would compile each one.
          const r: { moderates: boolean }[] = await ds.query(BDE_MODERATES_REPORT_SQL, [
            uid,
            reportId,
          ]);
          if (r[0].moderates) admitted.push(uid);
        }
        expect({ n, told: await told({ queue: 'moderation', reportIds: [reportId] }) }).toEqual({
          n,
          told: ['platform', ...admitted].sort(),
        });
      }
      // The two named in the queue above, so the loop is not vacuous.
      expect(
        await told({ queue: 'moderation', reportIds: [`30000000-0000-4000-8000-000000000001`] })
      ).toEqual(expect.arrayContaining(['platform', 'seMod']));
      expect(
        await told({ queue: 'moderation', reportIds: ['30000000-0000-4000-8000-000000000003'] })
      ).toEqual(expect.arrayContaining(['gaMod']));
      // clubSe's agenda: its BDE's validator, never a moderator of the other BDE or a student.
      const agenda = await told({ queue: 'agenda', associationId: A.clubSe });
      expect(agenda).toContain('seVal');
      // ...and not the platform admin, since that event has a manager (owner, 2026-12-16).
      expect(agenda).not.toContain('platform');
      // clubGa and clubNone have none (bdeGa holds no VALIDATE_EVENTS): the admin is told.
      expect(await told({ queue: 'agenda', associationId: A.clubGa })).toEqual(['platform']);
      expect(await told({ queue: 'agenda', associationId: A.clubNone })).toEqual(['platform']);
      for (const other of ['gaMod', 'seMod', 'seStudent']) expect(agenda).not.toContain(other);
      // The corrections are the platform admins' alone.
      expect(await told({ queue: 'profile-corrections' })).toEqual(['platform']);
    } finally {
      await ds.destroy();
      await client.query(`UPDATE users SET admin = false WHERE id = 'platform'`);
    }
  });

  it('tells a report to its handlers, the moderators of its scope included, and clears it from every bell once handled (owner, 2026-12-01)', async () => {
    // "Oui, ceux du perimetre": the notice reaches whoever the badge's frame reaches
    // (`REPORT_REGULATORS_SQL`, proved report by report above), never the reporter, and the bell gate
    // serves it to a BDE moderator while the queue's scope still admits them and the report waits.
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
       ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS type varchar NOT NULL DEFAULT '';
       ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS "recipientId" varchar`
    );
    await client.query(
      `INSERT INTO users (id, admin) VALUES ('platform', true) ON CONFLICT (id) DO UPDATE SET admin = true`
    );
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [ContentReport],
      synchronize: false,
      extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
    });
    await ds.initialize();
    const toldTo: Record<string, string[]> = {};
    const queues = new AdminQueuesService(
      ds.getRepository(ContentReport),
      {} as never,
      {
        // The real writer's rows, as `createNotifications` stores them: one per recipient.
        createNotifications: async (d: {
          recipientIds: string[];
          type: string;
          postId: string;
        }) => {
          toldTo[d.postId] = [...d.recipientIds].sort();
          for (const r of d.recipientIds) {
            await ds.query(
              `INSERT INTO post_notifications ("postId", type, "recipientId", text) VALUES ($1, $2, $3, '')`,
              [d.postId, d.type, r]
            );
          }
          return d.recipientIds.length;
        },
      } as never,
      { changed: async () => undefined } as never
    );
    const gate = BELL_ROW_GATE.admin_report as (refs: BellRowRefs) => string;
    const shown = async (reader: string, reportId: string): Promise<boolean> =>
      (
        (await ds.query(
          `SELECT ${gate({ reader: '$1::varchar', target: '$2::uuid', meta: 'NULL::jsonb' })} AS shown`,
          [reader, reportId]
        )) as { shown: boolean }[]
      )[0].shown;
    const seStudentPostReport = '30000000-0000-4000-8000-000000000001';
    const gaCommentReport = '30000000-0000-4000-8000-000000000003';
    const seUserReport = '30000000-0000-4000-8000-000000000005';
    try {
      await queues.announceReport({ id: seStudentPostReport, reporterId: 'r' });
      expect(toldTo[seStudentPostReport]).toEqual(expect.arrayContaining(['platform', 'seMod']));
      expect(toldTo[seStudentPostReport]).not.toContain('gaMod');
      expect(toldTo[seStudentPostReport]).not.toContain('seStudent');
      // A comment is judged by its post: gaStudent's post, so the other BDE's moderator.
      await queues.announceReport({ id: gaCommentReport, reporterId: 'r' });
      expect(toldTo[gaCommentReport]).toEqual(expect.arrayContaining(['platform', 'gaMod']));
      expect(toldTo[gaCommentReport]).not.toContain('seMod');
      // The reporter is never told of their own report, a moderator of its scope included.
      await queues.announceReport({ id: seUserReport, reporterId: 'seMod' });
      expect(toldTo[seUserReport]).toContain('platform');
      expect(toldTo[seUserReport]).not.toContain('seMod');

      // The bell: the rows ARE the scope - written for whoever the announce chose, and the gate does
      // not re-ask it (review of #4347): it keeps a row while its reader is an admin or moderates
      // somewhere, and the report waits. Who moderates nowhere is served nothing.
      const rowsOf = async (reportId: string): Promise<string[]> =>
        (
          (await ds.query(
            `SELECT "recipientId" AS r FROM post_notifications WHERE type = 'admin_report' AND "postId" = $1 ORDER BY 1`,
            [reportId]
          )) as { r: string }[]
        ).map((x) => x.r);
      expect(await rowsOf(seStudentPostReport)).toEqual(toldTo[seStudentPostReport]);
      expect(await rowsOf(gaCommentReport)).toEqual(toldTo[gaCommentReport]);
      expect(await shown('seMod', seStudentPostReport)).toBe(true);
      expect(await shown('platform', seStudentPostReport)).toBe(true);
      expect(await shown('gaMod', gaCommentReport)).toBe(true);
      expect(await shown('seStudent', seStudentPostReport)).toBe(false);

      // Handled by ANYONE: gone from every bell at once, the BDE moderator's included.
      await client.query(`UPDATE content_reports SET status = 'reviewed' WHERE id = $1`, [
        seStudentPostReport,
      ]);
      expect(await shown('seMod', seStudentPostReport)).toBe(false);
      expect(await shown('platform', seStudentPostReport)).toBe(false);

      // A moderator who loses MODERATE loses the notice; the platform admin keeps it.
      await client.query(`UPDATE content_reports SET status = 'pending' WHERE id = $1`, [
        seStudentPostReport,
      ]);
      const before = await client.query(
        `SELECT id, permissions FROM association_members WHERE "userId" = 'seMod'`
      );
      await client.query(
        `UPDATE association_members SET permissions = permissions & ~$1::int WHERE "userId" = 'seMod'`,
        [AssociationPermissionFlag.MODERATE]
      );
      expect(await shown('seMod', seStudentPostReport)).toBe(false);
      expect(await shown('platform', seStudentPostReport)).toBe(true);
      for (const row of before.rows) {
        await client.query(`UPDATE association_members SET permissions = $2 WHERE id = $1`, [
          row.id,
          row.permissions,
        ]);
      }
    } finally {
      await ds.destroy();
      await client.query(`DELETE FROM post_notifications WHERE type = 'admin_report'`);
      await client.query(`UPDATE content_reports SET status = 'pending'`);
      await client.query(`UPDATE users SET admin = false WHERE id = 'platform'`);
    }
  });

  it("tells a reported community NICKNAME to that community's moderators, the admins only as recourse, and clears it for them (owner, 2026-12-01)", async () => {
    // "Moderateurs, admins en recours".
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
       ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS type varchar NOT NULL DEFAULT '';
       ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS "recipientId" varchar`
    );
    await client.query(
      `INSERT INTO users (id, admin) VALUES ('platform', true) ON CONFLICT (id) DO UPDATE SET admin = true`
    );
    const W1 = '50000000-0000-4000-8000-000000000001';
    const W2 = '50000000-0000-4000-8000-000000000002';
    const role = (n: number) => `51000000-0000-4000-8000-00000000000${n}`;
    const row = (n: number) => `52000000-0000-4000-8000-00000000000${n}`;
    // The grant as roles carry it: the current key, a subsuming one, a LEGACY spelling the entity
    // normalizes on load, and roles that grant nothing to moderate.
    const roles: [string, string, string][] = [
      [role(1), W1, 'channel.moderate,member.invite'],
      [role(2), W1, 'workspace.manage'],
      [role(3), W1, 'MODERATE_MESSAGES'],
      [role(4), W1, 'member.invite,member.kick'],
      [role(5), W2, ''],
    ];
    for (const r of roles) await client.query(`INSERT INTO channel_roles VALUES ($1, $2, $3)`, r);
    // W1: cmod (channel.moderate), cadmin (workspace.manage), clegacy (the legacy key), named (holds
    // the nickname cmod SET), plain (no grant). W2: its one member is the reported person.
    const members: [string, string, string, string, string | null, string | null][] = [
      [row(1), W1, 'cmod', role(1), null, null],
      [row(2), W1, 'cadmin', role(2), null, null],
      [row(3), W1, 'clegacy', role(3), null, null],
      [row(4), W1, 'named', '', 'insult', 'cmod'],
      [row(5), W1, 'plain', role(4), null, null],
      [row(6), W2, 'alone', role(5), 'insult', 'alone'],
    ];
    for (const m of members) {
      await client.query(
        `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds", nickname, "nicknameSetBy", "nicknameSetAt")
         VALUES ($1, $2, $3, $4, $5::varchar, $6, CASE WHEN $5::varchar IS NULL THEN NULL ELSE now() END)`,
        m
      );
    }
    // The SQL twin answers as `roleGrantsModeration` on the LOADED (normalized) role, legacy included.
    for (const [id, , stored] of roles) {
      const loaded = stored
        .split(',')
        .filter(Boolean)
        .map((p) => LEGACY_PERMISSION_MAPPING[p] ?? p);
      const sql = (
        await client.query(
          `SELECT ${memberCanModerateSql('x')} AS ok FROM (SELECT $1::text AS "roleIds") x`,
          [id]
        )
      ).rows[0].ok as boolean;
      expect({ id, sql }).toEqual({ id, sql: roleGrantsModeration(loaded) });
    }

    const W1_REPORT = '53000000-0000-4000-8000-000000000001';
    const W2_REPORT = '53000000-0000-4000-8000-000000000002';
    await client.query(
      `INSERT INTO content_reports (id, "contentType", "contentId", "reporterId") VALUES
         ($1, 'nickname', $2, 'plain'), ($3, 'nickname', $4, 'someone')`,
      [W1_REPORT, `${row(4)}@1`, W2_REPORT, `${row(6)}@1`]
    );
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [ContentReport],
      synchronize: false,
      extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
    });
    await ds.initialize();
    const toldTo: Record<
      string,
      { type: string; ids: string[]; meta: unknown; pushData: unknown }
    > = {};
    const queues = new AdminQueuesService(
      ds.getRepository(ContentReport),
      {} as never,
      {
        createNotifications: async (d: {
          recipientIds: string[];
          type: string;
          postId: string;
          meta?: unknown;
          pushData?: unknown;
        }) => {
          toldTo[d.postId] = {
            type: d.type,
            ids: [...d.recipientIds].sort(),
            meta: d.meta,
            pushData: d.pushData,
          };
          for (const r of d.recipientIds) {
            await ds.query(
              `INSERT INTO post_notifications ("postId", type, "recipientId", text) VALUES ($1, $2, $3, '')`,
              [d.postId, d.type, r]
            );
          }
          return d.recipientIds.length;
        },
      } as never,
      { changed: async () => undefined } as never
    );
    const gateOf = (type: 'admin_report' | 'community_nickname_report') =>
      BELL_ROW_GATE[type] as (refs: BellRowRefs) => string;
    // Served: the reader holds a row of that type about the report AND its gate admits them.
    const shown = async (
      reader: string,
      reportId: string,
      type: 'admin_report' | 'community_nickname_report' = 'community_nickname_report'
    ): Promise<boolean> =>
      (
        (await ds.query(
          `SELECT EXISTS (SELECT 1 FROM post_notifications n WHERE n.type = $3 AND n."postId" = $2::text
             AND n."recipientId" = $1)
             AND ${gateOf(type)({ reader: '$1::varchar', target: '$2::uuid', meta: 'NULL::jsonb' })} AS shown`,
          [reader, reportId, type]
        )) as { shown: boolean }[]
      )[0].shown;
    const gateAlone = async (reader: string, reportId: string): Promise<boolean> =>
      (
        (await ds.query(
          `SELECT ${gateOf('community_nickname_report')({ reader: '$1::varchar', target: '$2::uuid', meta: 'NULL::jsonb' })} AS shown`,
          [reader, reportId]
        )) as { shown: boolean }[]
      )[0].shown;
    try {
      // W1: its moderators who may judge it - never cmod, who SET the reported nickname - and no admin.
      await queues.announceReport({ id: W1_REPORT, reporterId: 'plain' });
      expect(toldTo[W1_REPORT]).toEqual({
        type: 'community_nickname_report',
        ids: ['cadmin', 'clegacy'],
        meta: undefined,
        pushData: { target: 'notifications' },
      });
      // W2 has nobody to judge it: the admins' recourse, by their own notice, through their queue.
      await queues.announceReport({ id: W2_REPORT, reporterId: 'someone' });
      expect(toldTo[W2_REPORT]).toEqual({
        type: 'admin_report',
        ids: ['platform'],
        meta: undefined,
        pushData: { target: 'admin-moderation' },
      });

      // The bell: the community's moderators who may judge it, nobody else - the gate itself
      // refuses the setter, the reported person, a member without the grant and an outsider.
      expect(await shown('cadmin', W1_REPORT)).toBe(true);
      expect(await shown('clegacy', W1_REPORT)).toBe(true);
      for (const outsider of ['cmod', 'plain', 'named', 'seMod', 'platform']) {
        expect([outsider, await gateAlone(outsider, W1_REPORT)]).toEqual([outsider, false]);
      }
      expect(await shown('platform', W2_REPORT, 'admin_report')).toBe(true);
      // A moderator who loses the grant loses the notice.
      await client.query(`UPDATE channel_members SET "roleIds" = '' WHERE "userId" = 'clegacy'`);
      expect(await shown('clegacy', W1_REPORT)).toBe(false);
      // Dismissed by one of them: gone from every bell.
      await client.query(`UPDATE content_reports SET status = 'dismissed' WHERE id = $1`, [
        W1_REPORT,
      ]);
      expect(await shown('cadmin', W1_REPORT)).toBe(false);

      // The badge's frame stays the queue's: a community moderator is never pinged to recount a
      // queue they have no count in; the platform admin is.
      await client.query(`UPDATE content_reports SET status = 'pending' WHERE id = $1`, [
        W1_REPORT,
      ]);
      const frames: string[][] = [];
      const signal = new AdminQueueSignal(ds, {
        publishChannelEvent: async (_type: string, _data: unknown, userIds: string[]) => {
          frames.push([...userIds].sort());
        },
      } as never);
      await signal.changed({ queue: 'moderation', reportIds: [W1_REPORT] });
      expect(frames).toEqual([['platform']]);

      // A NOTICE STANDS ONLY FOR THE READERS WHOSE BELLS HOLD IT (review of #4347). W3's one
      // moderator `solo` is told of a first report, then loses the grant: the next report on the same
      // nickname is not absorbed by `solo`'s notice - the admins, now the recourse, are told by theirs.
      // A moderator named afterwards is told by the community notice, and `solo` is not told again.
      const W3 = '50000000-0000-4000-8000-000000000003';
      const soloRole = '51000000-0000-4000-8000-000000000009';
      await client.query(`INSERT INTO channel_roles VALUES ($1, $2, 'channel.moderate')`, [
        soloRole,
        W3,
      ]);
      await client.query(
        `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds", nickname, "nicknameSetBy", "nicknameSetAt")
         VALUES ($1, $3, 'solo', $4, NULL, NULL, NULL), ($2, $3, 'victim', '', 'insult', 'setter', now())`,
        [row(7), row(8), W3, soloRole]
      );
      const [R1, R2, R3] = [1, 2, 3].map((n) => `53000000-0000-4000-8000-00000000001${n}`);
      const file = (id: string, reporter: string, minutesAgo: number) =>
        client.query(
          `INSERT INTO content_reports (id, "contentType", "contentId", "reporterId", "createdAt")
           VALUES ($1, 'nickname', $2, $3, now() - make_interval(mins => $4))`,
          [id, `${row(8)}@1`, reporter, minutesAgo]
        );
      await file(R1, 'rep1', 30);
      await queues.announceReport({ id: R1, reporterId: 'rep1' });
      expect([toldTo[R1].type, toldTo[R1].ids]).toEqual(['community_nickname_report', ['solo']]);
      expect(await shown('solo', R1)).toBe(true);
      await client.query(`UPDATE channel_members SET "roleIds" = '' WHERE "userId" = 'solo'`);
      expect(await shown('solo', R1)).toBe(false);
      await file(R2, 'rep2', 20);
      await queues.announceReport({ id: R2, reporterId: 'rep2' });
      expect([toldTo[R2].type, toldTo[R2].ids]).toEqual(['admin_report', ['platform']]);
      expect(await shown('platform', R2, 'admin_report')).toBe(true);
      // A new moderator: told by the community notice; nothing new for anyone else.
      await client.query(
        `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds") VALUES ($1, $2, 'solo2', $3)`,
        [row(9), W3, soloRole]
      );
      await file(R3, 'rep3', 10);
      await queues.announceReport({ id: R3, reporterId: 'rep3' });
      expect([toldTo[R3].type, toldTo[R3].ids]).toEqual(['community_nickname_report', ['solo2']]);
      // And a fourth report finds every regulator already holding a notice: nobody is told again.
      const R4 = '53000000-0000-4000-8000-000000000014';
      await file(R4, 'rep4', 5);
      await queues.announceReport({ id: R4, reporterId: 'rep4' });
      expect(toldTo[R4]).toBeUndefined();
      // Handled once (the version cleared, every report on it reviewed): gone from both bells.
      await client.query(`UPDATE content_reports SET status = 'reviewed' WHERE "contentId" = $1`, [
        `${row(8)}@1`,
      ]);
      expect(await shown('solo2', R3)).toBe(false);
      expect(await shown('platform', R2, 'admin_report')).toBe(false);
    } finally {
      await ds.destroy();
      await client.query(
        `DELETE FROM post_notifications WHERE type IN ('admin_report', 'community_nickname_report')`
      );
      await client.query(`DELETE FROM content_reports WHERE "contentType" = 'nickname'`);
      await client.query(`DELETE FROM channel_members`);
      await client.query(`DELETE FROM channel_roles`);
      await client.query(`UPDATE users SET admin = false WHERE id = 'platform'`);
    }
  });

  describe("the owner's rule of 2026-11-03: no BDE moderates content in another BDE's or an institution's name", () => {
    /** `AssociationsService` on the real SQL; `isContentModerator` (a query builder) is the door, stubbed open. */
    const service = () =>
      Object.assign(Object.create(AssociationsService.prototype), {
        memberRepo: {
          query: async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows,
        },
        logger: new Logger('bde-moderation.it'),
        isContentModerator: async () => true,
      }) as AssociationsService;
    const comment = async (moderator: string, postId: string, commentId: string) =>
      (await client.query(BDE_MODERATES_COMMENT_SQL, [moderator, postId, commentId])).rows[0]
        .moderates as boolean;
    const live = async (moderator: string, id: string) =>
      (await client.query(BDE_MODERATES_LIVE_SQL, [moderator, id])).rows[0].moderates as boolean;
    const OFFICERS = [
      { officer: 'seMod', bde: 'se', post: P.seStudentPost, expect: 'forA' },
      { officer: 'gaMod', bde: 'ga', post: P.gaStudentPost, expect: 'forB' },
    ] as const;

    it.each(MATRIX.map((row, i) => [row.who, i] as const))(
      "content in %s: a post, a live and a comment under each BDE's own scope",
      async (_who, i) => {
        const row = MATRIX[i];
        for (const { officer, bde, post, expect: key } of OFFICERS) {
          const allowed = row[key];
          // A PERSON's comment is judged by its place alone: under a post of the officer's scope it
          // is the officer's, whoever's student wrote it. An association's is judged by its name.
          const commentAllowed = row.asso === null ? true : allowed;
          // Hide, unhide, unmask, delete, read the anonymous author: `mayModeratePost`'s SQL.
          expect({ officer, post: (await posts(officer)).includes(row.post) }).toEqual({
            officer,
            post: allowed,
          });
          // Cut a live, hide a line of its chat: `mayModerateLive`'s SQL.
          expect({ officer, live: await live(officer, matrixLive(i)) }).toEqual({
            officer,
            live: allowed,
          });
          // Delete a comment (the route and the served bin): under a post of the officer's OWN
          // scope, so the place alone would say yes - the publisher is what is judged.
          expect({ officer, comment: await comment(officer, post, matrixComment(bde, i)) }).toEqual(
            { officer, comment: commentAllowed }
          );
        }
      }
    );

    it("never reaches a comment under the OTHER BDE's post, whoever publishes it", async () => {
      for (const i of MATRIX.keys()) {
        expect(await comment('seMod', P.gaStudentPost, matrixComment('ga', i))).toBe(false);
        expect(await comment('gaMod', P.seStudentPost, matrixComment('se', i))).toBe(false);
      }
    });

    it("judges a student's comment on itself: an institution's reply does not shield it (lead, 2026-11-04)", async () => {
      expect(await comment('seMod', P.seStudentPost, THREAD.instReplied)).toBe(true);
      // The reply itself stays the platform admin's.
      expect(await comment('seMod', P.seStudentPost, THREAD.instReply)).toBe(false);
      // The same thread with a reply by a club A governs is A's.
      expect(await comment('seMod', P.seStudentPost, THREAD.clubReplied)).toBe(true);
      expect(await comment('seMod', P.seStudentPost, THREAD.clubReply)).toBe(true);
    });

    it('serves the same bin as the route answers: `commentRights` on the real publisher set', async () => {
      // The in-memory twin (`moderatesComment`) must agree with `BDE_MODERATES_COMMENT_SQL` on
      // every comment of the post, or a moderator would see a bin the route refuses.
      const svc = service();
      const stored = (
        await client.query(`SELECT comments FROM posts WHERE id = $1`, [P.seStudentPost])
      ).rows[0].comments as StoredComment[];
      for (const officer of ['seMod', 'gaMod']) {
        const v: CommentViewer = {
          viewerId: officer,
          isGlobalAdmin: false,
          isModerator: await svc.mayModeratePost(officer, P.seStudentPost),
          managedAssociationIds: new Set(),
          moderatedAssociationIds: await svc.moderatedAssociationIds(
            officer,
            stored.map((c) => c.associationId ?? '').filter(Boolean)
          ),
          moderatedInstitutionIds: await svc.moderatedInstitutionIds(
            officer,
            stored.map((c) => c.associationId ?? '').filter(Boolean)
          ),
        };
        for (const c of stored) {
          const served = commentRights(c, v).canDelete;
          expect({ officer, id: c.id, served }).toEqual({
            officer,
            id: c.id,
            served: await comment(officer, P.seStudentPost, c.id ?? ''),
          });
        }
      }
    });

    it('narrows the report queue to what the BDE may act on - an escalated item is not listed', async () => {
      const reports: [string, string, string][] = [
        ['31000000-0000-4000-8000-000000000001', 'post', P.instSePost],
        ['31000000-0000-4000-8000-000000000002', 'post', P.bdeGaPost],
        ['31000000-0000-4000-8000-000000000003', 'comment', matrixComment('se', 1)], // institution
        ['31000000-0000-4000-8000-000000000004', 'comment', matrixComment('se', 0)], // BDE B
        ['31000000-0000-4000-8000-000000000005', 'comment', matrixComment('se', 2)], // club A
        ['31000000-0000-4000-8000-000000000006', 'comment', THREAD.instReplied],
        ['31000000-0000-4000-8000-000000000007', 'live', matrixLive(1)], // institution
        ['31000000-0000-4000-8000-000000000008', 'live', matrixLive(2)], // club A
      ];
      for (const [id, type, contentId] of reports) {
        await client.query(
          `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, $2, $3)`,
          [id, type, contentId]
        );
      }
      const mine = async (moderator: string) =>
        (
          await client.query(
            `SELECT r.id FROM content_reports r WHERE r.id::text LIKE '31%' AND ${reportInBdeScopeSql('r', '$1')} ORDER BY r.id`,
            [moderator]
          )
        ).rows.map((r) => (r.id as string).slice(-1));
      // 6 is a student's comment under an institution's reply: the student's comment is A's.
      expect(await mine('seMod')).toEqual(['5', '6', '8']);
      // BDE B sees its own post's report and nothing under A's student's post.
      expect(await mine('gaMod')).toEqual(['2']);
      const svc = service();
      for (const [id] of reports) {
        // Reviewing follows the queue, and the platform admin reviews every one.
        expect(await svc.mayModerateReport(undefined, id, { isGlobalAdmin: true })).toBe(true);
      }
      expect(await svc.mayModerateReport('seMod', reports[0][0])).toBe(false);
      expect(await svc.mayModerateReport('seMod', reports[4][0])).toBe(true);
    });

    it('classifies the refusal at the throw: reserved to the platform admin, or out of scope', async () => {
      const reserved = async (kind: string, id: string, postId: string | null = null) =>
        (await client.query(MODERATION_RESERVED_SQL, [kind, id, postId])).rows[0]
          .reserved as boolean;
      expect(await reserved('post', P.instSePost)).toBe(true);
      expect(await reserved('post', P.bdeGaPost)).toBe(true);
      expect(await reserved('post', P.clubGaPost)).toBe(false);
      expect(await reserved('live', matrixLive(1))).toBe(true);
      expect(await reserved('live', matrixLive(3))).toBe(false);
      expect(await reserved('comment', matrixComment('se', 1), P.seStudentPost)).toBe(true);
      expect(await reserved('comment', matrixComment('se', 3), P.seStudentPost)).toBe(false);
      expect(await reserved('comment', THREAD.instReplied)).toBe(false);
      expect(await reserved('comment', THREAD.instReply)).toBe(true);
      expect(await reserved('report', '31000000-0000-4000-8000-000000000001')).toBe(true);
      expect(await reserved('post', 'not-a-uuid')).toBe(false);

      const svc = service();
      const codeOf = async (target: Parameters<AssociationsService['refuseModeration']>[1]) => {
        const refusal = await svc.refuseModeration('seMod', target).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(ForbiddenException);
        return ((refusal as ForbiddenException).getResponse() as { code: string }).code;
      };
      expect(await codeOf({ kind: 'post', id: P.instSePost })).toBe(
        MODERATION_RESERVED_TO_PLATFORM_ADMIN
      );
      expect(await codeOf({ kind: 'post', id: P.bdeGaPost })).toBe(
        MODERATION_RESERVED_TO_PLATFORM_ADMIN
      );
      expect(await codeOf({ kind: 'comment', id: THREAD.instReply, postId: P.seStudentPost })).toBe(
        MODERATION_RESERVED_TO_PLATFORM_ADMIN
      );
      expect(await codeOf({ kind: 'post', id: P.clubGaPost })).toBe(MODERATION_OUT_OF_SCOPE);
      expect(await codeOf({ kind: 'user', id: 'gaStudent' })).toBe(MODERATION_OUT_OF_SCOPE);
    });

    it('leaves the platform admin global over every row of the matrix', async () => {
      const svc = service();
      const admin = { isGlobalAdmin: true };
      const allPosts = MATRIX.map((r) => r.post);
      expect([...(await svc.moderatedPostIds('admin', allPosts, admin))].sort()).toEqual(
        [...new Set(allPosts)].sort()
      );
      for (const i of MATRIX.keys()) {
        expect(await svc.mayModerateLive('admin', matrixLive(i), admin)).toBe(true);
        for (const { bde, post } of OFFICERS) {
          expect(await svc.mayModerateComment('admin', post, matrixComment(bde, i), admin)).toBe(
            true
          );
        }
      }
      const publishers: string[] = MATRIX.flatMap((r) => (r.asso ? [r.asso] : []));
      expect([...(await svc.moderatedAssociationIds('admin', publishers, admin))].sort()).toEqual(
        [...publishers].sort()
      );
      // And the served bin: an admin deletes an institution's comment.
      const v: CommentViewer = {
        isGlobalAdmin: true,
        isModerator: true,
        managedAssociationIds: new Set(),
        moderatedAssociationIds: new Set(),
        moderatedInstitutionIds: new Set(),
      };
      const institutional = { id: THREAD.instReply, userId: 'seStudent', associationId: A.instSe };
      expect(commentRights(institutional, v).canDelete).toBe(true);
    });

    it('tombstones what a protected reply answers, takes what it moderates, at every level (lead, 2026-11-04)', async () => {
      // The route itself (`POST /moderation/comments/:id/delete`) on the real tables: the door
      // (`mayModerateComment`), the publisher set, the plan and the stored jsonb.
      const post = '10000000-0000-4000-8000-00000000000c';
      const thread: StoredComment[] = [
        { id: 'tb-root', userId: 'gaStudent', text: 'root', media: { mediaId: 'm-root' } },
        { id: 'tb-inst', parentId: 'tb-root', userId: 'seStudent', associationId: A.instSe },
        { id: 'tb-bdeB', parentId: 'tb-root', userId: 'gaMod', associationId: A.bdeGa },
        { id: 'tb-club', parentId: 'tb-root', userId: 'seStudent', associationId: A.clubSe },
        { id: 'tb-st', parentId: 'tb-root', userId: 'seStudent', text: 'student' },
        { id: 'tb-st-inst', parentId: 'tb-st', userId: 'seStudent', associationId: A.instSe },
        { id: 'tb-st-anon', parentId: 'tb-st', userId: 'gaStudent', anonymous: true },
      ];
      await client.query(
        `INSERT INTO posts (id, "authorId", "associationId", comments) VALUES ($1, 'seStudent', NULL, $2)`,
        [post, JSON.stringify(thread)]
      );
      // The bell: one row about the club reply the delete takes, one about the root it tombstones,
      // one about the institution's reply it keeps.
      for (const [commentId, text] of [
        ['tb-club', 'club words'],
        ['tb-root', 'root words'],
        ['tb-inst', 'inst words'],
      ]) {
        await client.query(
          `INSERT INTO post_notifications ("postId", "commentId", text) VALUES ($1, $2, $3)`,
          [post, commentId, text]
        );
      }
      // The media service, as `applyMediaRetentionClass` calls it.
      const released: string[] = [];
      const http = {
        post: jest.fn((_url: string, body: { mediaIds: string[] }) => {
          released.push(...body.mediaIds);
          return of({ data: { changed: body.mediaIds.length } });
        }),
      };
      const ds = new DataSource({
        type: 'postgres',
        url: URL,
        entities: [ContentReport],
        synchronize: false,
        extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
      });
      await ds.initialize();
      try {
        const route = new ModerationController(
          new ModerationService(ds.getRepository(ContentReport), {} as never, http as never),
          service(),
          { announceReport: jest.fn() } as never
        );
        const stored = async () =>
          (await client.query(`SELECT comments FROM posts WHERE id = $1`, [post])).rows[0]
            .comments as StoredComment[];

        // The institution's reply is refused at the door, typed, and nothing moves.
        const refusal = await route
          .deleteReportedComment('tb-inst', 'seMod', undefined)
          .catch((e: unknown) => e);
        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: MODERATION_RESERVED_TO_PLATFORM_ADMIN,
        });
        expect(await stored()).toEqual(thread);

        // The student's root is A's: it goes, as does every descendant A moderates; what A does not
        // moderate (an institution's, BDE B's) stays, under tombstones of what it answered.
        const done = await route.deleteReportedComment('tb-root', 'seMod', undefined);
        expect([...done.removedIds].sort()).toEqual(['tb-club', 'tb-st-anon']);
        expect([...done.tombstoneIds].sort()).toEqual(['tb-root', 'tb-st']);
        const after = await stored();
        expect(after.map((c) => c.id)).toEqual([
          'tb-root',
          'tb-inst',
          'tb-bdeB',
          'tb-st',
          'tb-st-inst',
        ]);
        const root = after[0];
        expect(root).toMatchObject({ id: 'tb-root', text: '', removedByModeration: true });
        expect(root.media).toBeUndefined();
        expect(after[3]).toMatchObject({ id: 'tb-st', text: '', removedByModeration: true });
        // A tombstone names nobody: a block with its writer could otherwise probe who it was.
        expect(after.filter((c) => c.removedByModeration).map((c) => c.userId)).toEqual([
          undefined,
          undefined,
        ]);
        // The media of what the moderation took are released, as on the comment's own route.
        expect(released).toEqual(['m-root']);
        // The bell forgets the removed reply and blanks the tombstoned root's preview.
        const bell = (
          await client.query(
            `SELECT "commentId", text FROM post_notifications
              WHERE "postId" = $1 AND type <> 'moderation_notice' ORDER BY "commentId"`,
            [post]
          )
        ).rows;
        expect(bell).toEqual([
          { commentId: 'tb-inst', text: 'inst words' },
          { commentId: 'tb-root', text: '' },
        ]);

        // A tombstone left with no reply goes with the last thing it was kept for.
        await route.deleteReportedComment('tb-st-inst', 'admin', 'true');
        expect((await stored()).map((c) => c.id)).toEqual(['tb-root', 'tb-inst', 'tb-bdeB']);
        await route.deleteReportedComment('tb-inst', 'admin', 'true');
        await route.deleteReportedComment('tb-bdeB', 'admin', 'true');
        expect(await stored()).toEqual([]);
      } finally {
        await ds.destroy();
      }
    });
  });

  describe("an institution's moderators (owner, 2026-11-15, decisions 3 and 4)", () => {
    /** `AssociationsService` on the real SQL, its door (`isContentModerator`) included. */
    const service = () =>
      Object.assign(Object.create(AssociationsService.prototype), {
        memberRepo: {
          query: async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows,
        },
        logger: new Logger('bde-moderation.it'),
      }) as AssociationsService;
    const users = async (moderator: string) =>
      (
        await client.query(BDE_MODERATED_USER_IDS_SQL, [
          moderator,
          ['seStudent', 'gaStudent', 'pdisStudent', 'staff'],
        ])
      ).rows
        .map((r) => r.id as string)
        .sort();
    const live = async (moderator: string, id: string) =>
      (await client.query(BDE_MODERATES_LIVE_SQL, [moderator, id])).rows[0].moderates as boolean;
    const comment = async (moderator: string, postId: string, commentId: string) =>
      (await client.query(BDE_MODERATES_COMMENT_SQL, [moderator, postId, commentId])).rows[0]
        .moderates as boolean;
    const reads = async (moderator: string, postId: string) =>
      (await client.query(BDE_MODERATION_READ_OPENS_POST_SQL, [moderator, postId])).rows[0]
        .reads as boolean;

    it('an institution governing a space with no BDE moderates none of its students (decision 3)', async () => {
      // pdisStudent belongs to PDIS x saint-etienne, which instGov governs: no person, no personal
      // post, no personal live of that space is govMod's - they stay with the platform admin.
      expect(await users('govMod')).toEqual([]);
      expect(await posts('govMod')).toEqual([]);
      expect(await live('govMod', L.pdisLive)).toBe(false);
      expect(await reads('govMod', P.pdisStudentPost)).toBe(false);
      // Nor does an institution's moderator reach students through its own audience.
      expect(await users('instMod')).toEqual([]);
      // The platform admin keeps the space.
      const svc = service();
      expect(await svc.mayModerateUser('admin', 'pdisStudent', { isGlobalAdmin: true })).toBe(true);
      expect(await svc.mayModeratePost('admin', P.pdisStudentPost, { isGlobalAdmin: true })).toBe(
        true
      );
    });

    it("refuses the institution's moderator a mute of a governed space's student, typed", async () => {
      const route = new ModerationController({} as never, service(), {} as never);
      const refusal = await route
        .muteUser('pdisStudent', 'govMod', undefined, { reason: 'x' } as never)
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      // It moderates SOMEWHERE - its institution's content - and nothing else: its own code, so
      // the client never tells it "outside your BDE's spaces" (decision 3).
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: MODERATION_OUTSIDE_OWN_INSTITUTION,
      });
    });

    it("its own MODERATE members moderate the institution's own content (decision 4)", async () => {
      // Posts: hide, unhide, delete, unmask, read the anonymous author.
      expect(await posts('instMod')).toEqual([P.instSePost]);
      expect(await reads('instMod', P.instSePost)).toBe(true);
      // Its live (matrix row 1 is the institution's): cut it, hide a line of its chat.
      expect(await live('instMod', matrixLive(1))).toBe(true);
      expect(await live('instMod', L.seLive)).toBe(false);
      // A person's comment under its post.
      expect(await comment('instMod', P.instSePost, INST_THREAD.student)).toBe(true);
      // A club's comment under its post is the club's content, as it is under a BDE's post.
      expect(await comment('instMod', P.instSePost, INST_THREAD.club)).toBe(false);
      // A comment in its name, under a student's post it does not otherwise moderate.
      expect(await comment('instMod', P.seStudentPost, THREAD.instReply)).toBe(true);
      expect(await comment('instMod', P.seStudentPost, matrixComment('se', 1))).toBe(true);
      // The student's comment that reply answers is not the institution's.
      expect(await comment('instMod', P.seStudentPost, THREAD.instReplied)).toBe(false);
      // An institution governing a space moderates nothing of ANOTHER institution.
      expect(await posts('govMod')).not.toContain(P.instSePost);
      expect(await comment('govMod', P.seStudentPost, THREAD.instReply)).toBe(false);
    });

    it('a BDE still moderates none of it', async () => {
      for (const bdeMod of ['seMod', 'gaMod']) {
        expect(await posts(bdeMod)).not.toContain(P.instSePost);
        expect(await live(bdeMod, matrixLive(1))).toBe(false);
        expect(await comment(bdeMod, P.instSePost, INST_THREAD.student)).toBe(false);
        expect(await comment(bdeMod, P.seStudentPost, THREAD.instReply)).toBe(false);
      }
    });

    it('narrows the report queue: its own content, never a person', async () => {
      const reports: [string, string, string][] = [
        ['32000000-0000-4000-8000-000000000001', 'post', P.instSePost],
        ['32000000-0000-4000-8000-000000000002', 'comment', INST_THREAD.student],
        ['32000000-0000-4000-8000-000000000003', 'live', matrixLive(1)],
        ['32000000-0000-4000-8000-000000000004', 'comment', THREAD.instReply],
        ['32000000-0000-4000-8000-000000000005', 'user', 'pdisStudent'],
        ['32000000-0000-4000-8000-000000000006', 'post', P.pdisStudentPost],
        ['32000000-0000-4000-8000-000000000007', 'comment', INST_THREAD.club],
      ];
      for (const [id, type, contentId] of reports) {
        await client.query(
          `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, $2, $3)`,
          [id, type, contentId]
        );
      }
      const mine = async (moderator: string) =>
        (
          await client.query(
            `SELECT r.id FROM content_reports r WHERE r.id::text LIKE '32%' AND ${reportInBdeScopeSql('r', '$1')} ORDER BY r.id`,
            [moderator]
          )
        ).rows.map((r) => (r.id as string).slice(-1));
      expect(await mine('instMod')).toEqual(['1', '2', '3', '4']);
      expect(await mine('govMod')).toEqual([]);
    });

    it('opens the door to an institution moderator, and to no other flag', async () => {
      const svc = service();
      for (const who of ['seMod', 'gaMod', 'instMod', 'govMod']) {
        expect({ who, door: await svc.isContentModerator(who) }).toEqual({ who, door: true });
      }
      for (const who of ['seVal', 'clubMod', 'seStudent']) {
        expect({ who, door: await svc.isContentModerator(who) }).toEqual({ who, door: false });
      }
    });

    it("answers the bio erasure's question on the real predicate: in scope passes, the rest is typed (decision 16)", async () => {
      const svc = service();
      const codeOf = async (moderator: string, target: string) =>
        svc.assertModeratesUser(moderator, target).then(
          () => 'allowed',
          (e: unknown) => (e as ForbiddenException).getResponse() as { code: string }
        );
      // A BDE moderator of a person's space: allowed; of another BDE's space: out of scope.
      expect(await codeOf('seMod', 'seStudent')).toBe('allowed');
      expect(await codeOf('seMod', 'gaStudent')).toEqual(
        expect.objectContaining({ code: MODERATION_OUT_OF_SCOPE })
      );
      // An institution's moderator, or its governor, reaches no person.
      expect(await codeOf('instMod', 'seStudent')).toEqual(
        expect.objectContaining({ code: MODERATION_OUTSIDE_OWN_INSTITUTION })
      );
      expect(await codeOf('govMod', 'pdisStudent')).toEqual(
        expect.objectContaining({ code: MODERATION_OUTSIDE_OWN_INSTITUTION })
      );
      // Not a moderator anywhere: the door's own code.
      expect(await codeOf('seStudent', 'seStudent')).toEqual(
        expect.objectContaining({ code: MODERATOR_REQUIRED })
      );
    });

    it('classifies a refusal: reserved for a BDE on its content, its own code for an institution on a student', async () => {
      const svc = service();
      const codeOf = async (
        who: string,
        target: Parameters<AssociationsService['refuseModeration']>[1]
      ) => {
        const refusal = await svc.refuseModeration(who, target).catch((e: unknown) => e);
        return ((refusal as ForbiddenException).getResponse() as { code: string }).code;
      };
      expect(await codeOf('seMod', { kind: 'post', id: P.instSePost })).toBe(
        MODERATION_RESERVED_TO_PLATFORM_ADMIN
      );
      // Decision 3: the student of the space the institution governs is not its to moderate.
      expect(await codeOf('govMod', { kind: 'post', id: P.pdisStudentPost })).toBe(
        MODERATION_OUTSIDE_OWN_INSTITUTION
      );
      expect(await codeOf('govMod', { kind: 'user', id: 'pdisStudent' })).toBe(
        MODERATION_OUTSIDE_OWN_INSTITUTION
      );
      expect(await codeOf('instMod', { kind: 'live', id: L.seLive })).toBe(
        MODERATION_OUTSIDE_OWN_INSTITUTION
      );
      // A BDE moderator out of its spaces keeps the BDE wording.
      expect(await codeOf('seMod', { kind: 'user', id: 'pdisStudent' })).toBe(
        MODERATION_OUT_OF_SCOPE
      );
      expect(await codeOf('seStudent', { kind: 'post', id: P.instSePost })).toBe(
        MODERATOR_REQUIRED
      );
    });

    it('serves the same bin as the route answers, under its post and in its name', async () => {
      const svc = service();
      for (const postId of [P.instSePost, P.seStudentPost]) {
        const stored = (await client.query(`SELECT comments FROM posts WHERE id = $1`, [postId]))
          .rows[0].comments as StoredComment[];
        const publishers = stored.map((c) => c.associationId ?? '').filter(Boolean);
        const v: CommentViewer = {
          viewerId: 'instMod',
          isGlobalAdmin: false,
          isModerator: await svc.mayModeratePost('instMod', postId),
          managedAssociationIds: new Set(),
          moderatedAssociationIds: await svc.moderatedAssociationIds('instMod', publishers),
          moderatedInstitutionIds: await svc.moderatedInstitutionIds('instMod', publishers),
        };
        for (const c of stored) {
          expect({ postId, id: c.id, served: commentRights(c, v).canDelete }).toEqual({
            postId,
            id: c.id,
            served: await comment('instMod', postId, c.id ?? ''),
          });
        }
      }
    });

    it("deletes its own comment under a post it does not moderate, tombstoned over a student's reply (the route)", async () => {
      // `POST /moderation/comments/:id/delete` on the real tables: the door passes the comment in
      // the institution's name, and the student's reply under it - a post instMod does not
      // moderate - is NOT taken: the root is tombstoned over it. The institution's own reply goes.
      const post = '10000000-0000-4000-8000-00000000000f';
      const thread: StoredComment[] = [
        { id: 'im-root', userId: 'seStudent', associationId: A.instSe, text: 'inst words' },
        { id: 'im-st', parentId: 'im-root', userId: 'gaStudent', text: 'student reply' },
        { id: 'im-inst', parentId: 'im-root', userId: 'seStudent', associationId: A.instSe },
      ];
      await client.query(
        `INSERT INTO posts (id, "authorId", "associationId", comments) VALUES ($1, 'seStudent', NULL, $2)`,
        [post, JSON.stringify(thread)]
      );
      const ds = new DataSource({
        type: 'postgres',
        url: URL,
        entities: [ContentReport],
        synchronize: false,
        extra: { options: `${SPEC_SESSION} -c search_path=${schema},public` },
      });
      await ds.initialize();
      try {
        const route = new ModerationController(
          new ModerationService(
            ds.getRepository(ContentReport),
            {} as never,
            {
              post: jest.fn(() => of({ data: { changed: 0 } })),
            } as never
          ),
          service(),
          {} as never
        );
        expect(await posts('instMod')).not.toContain(post);
        const done = await route.deleteReportedComment('im-root', 'instMod', undefined);
        expect([...done.removedIds]).toEqual(['im-inst']);
        expect([...done.tombstoneIds]).toEqual(['im-root']);
        const after = (await client.query(`SELECT comments FROM posts WHERE id = $1`, [post]))
          .rows[0].comments as StoredComment[];
        expect(after.map((c) => c.id)).toEqual(['im-root', 'im-st']);
        expect(after[0]).toMatchObject({ id: 'im-root', text: '', removedByModeration: true });
        expect(after[1]).toMatchObject({ id: 'im-st', text: 'student reply' });
        // The student's reply itself stays refused to the institution, typed as its own.
        const refusal = await route
          .deleteReportedComment('im-st', 'instMod', undefined)
          .catch((e: unknown) => e);
        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: MODERATION_OUTSIDE_OWN_INSTITUTION,
        });
      } finally {
        await ds.destroy();
      }
    });
  });
  describe('THE MODERATION JOURNAL: each act is read by its peers (owner, 2026-11-15, decision 13)', () => {
    const { POST_AS_ASSO } = AssociationPermissionFlag;
    const db = {
      query: (sql: string, params?: unknown[]) => client.query(sql, params).then((r) => r.rows),
    };
    const read = (userId: string, isGlobalAdmin = false) =>
      readJournal(db, { userId, isGlobalAdmin }, { limit: 200, offset: 0 });
    const acts = async (userId: string, isGlobalAdmin = false) =>
      (await read(userId, isGlobalAdmin)).map((r) => `${r.act}:${r.actorId}`).sort();

    beforeAll(async () => {
      await client.query(`DELETE FROM moderation_journal`);
      await client.query(`DELETE FROM post_notifications`);
      // A second moderator of each place, and two holders of the club's bureau.
      const peers: [string, string, number][] = [
        ['seMod2', A.bdeSe, MODERATE],
        ['instMod2', A.instSe, MODERATE],
        ['clubHolder', A.clubSe, POST_AS_ASSO],
        ['clubHolder2', A.clubSe, POST_AS_ASSO],
      ];
      for (const [userId, asso, permissions] of peers) {
        await client.query(
          `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
          [asso, userId, permissions]
        );
      }
      await client.query(`UPDATE users SET "displayName" = id`);
      const entries: JournalEntry[] = [
        {
          act: 'post_hidden',
          capacity: 'moderator',
          actorId: 'seMod',
          target: { kind: 'post', id: P.seStudentPost },
          // A hide's reason in the shape `composeActReason` writes (decision 14).
          reason: 'harassment: said more',
        },
        {
          act: 'post_unmasked',
          capacity: 'moderator',
          actorId: 'seMod',
          target: { kind: 'post', id: P.clubSePost },
        },
        {
          act: 'user_muted',
          capacity: 'moderator',
          actorId: 'gaMod',
          target: { kind: 'user', id: 'gaStudent' },
          reason: 'spam',
        },
        {
          act: 'post_hidden',
          capacity: 'moderator',
          actorId: 'instMod',
          target: { kind: 'post', id: P.instSePost },
        },
        {
          act: 'comment_hidden',
          capacity: 'owner',
          actorId: 'clubHolder',
          target: { kind: 'comment', id: 'cm-se', postId: P.clubSePost },
        },
        {
          act: 'comment_hidden',
          capacity: 'owner',
          actorId: 'seStudent',
          target: { kind: 'comment', id: 'cm-ga', postId: P.gaStudentPost },
        },
        {
          act: 'user_muted',
          capacity: 'platform',
          actorId: 'admin',
          target: { kind: 'user', id: 'pdisStudent' },
        },
        // A moderator row about a student of the space the INSTITUTION governs: no BDE there, so no
        // institution member is its peer (decision 3) - the platform admin alone reads it.
        {
          act: 'user_unmuted',
          capacity: 'moderator',
          actorId: 'someone',
          target: { kind: 'user', id: 'pdisStudent' },
        },
      ];
      for (const entry of entries) await journalModerationAct(db, entry);
      await client.query(
        `INSERT INTO bio_erasures ("targetUserId", "actorUserId", "actorRole", "erasedBio", reason)
         VALUES ('seStudent', 'seMod', 'bde-moderator', 'old bio', 'insult'),
                ('gaStudent', 'admin', 'platform-admin', 'old bio', 'insult')`
      );
    });

    it('tells the person acted on WHICH PLACE acted - never who - for each notifying act, and says nothing for the others (decision 14)', async () => {
      const notices = (
        await client.query(
          `SELECT "recipientId", "postId", type, "actorId", "actorName", text, meta
             FROM post_notifications ORDER BY id`
        )
      ).rows;
      const told = notices.map((n) => [
        n.recipientId,
        n.meta.action,
        n.meta.placeKind,
        n.meta.placeName,
      ]);
      expect(told).toEqual([
        // seMod hid seStudent's post: the BDE that governs the student's space.
        ['seStudent', 'hidden', 'bde', 'bdeSe'],
        // gaMod muted gaStudent, with a reason code.
        ['gaStudent', 'muted', 'bde', 'bdeGa'],
        // instMod hid a post in the institution's name: the institution, not a BDE.
        ['seStudent', 'hidden', 'institution', 'instSe'],
        // The platform admin muted pdisStudent: the platform, no name.
        ['pdisStudent', 'muted', 'platform', null],
      ]);
      expect(notices[1].text).toBe('spam');
      expect(notices[1].meta.reason).toBe('spam');
      expect(notices[0].meta.openable).toBe(true);
      // A given reason reaches the notice as its code and the moderator's words; an absent one leaves both empty.
      expect([notices[0].text, notices[0].meta.reason, notices[0].meta.note]).toEqual([
        'harassment',
        'harassment',
        'said more',
      ]);
      expect([notices[2].text, notices[2].meta.reason, notices[2].meta.note]).toEqual([
        '',
        null,
        null,
      ]);
      // THE RED LINE, asserted on the stored rows: nothing names the person who acted.
      for (const n of notices) {
        expect(n.type).toBe('moderation_notice');
        expect(n.actorId).toBe('');
        expect(n.actorName).toBe('');
        const stored = JSON.stringify(n);
        for (const actor of ['seMod', 'gaMod', 'instMod', 'admin', 'someone']) {
          expect(stored).not.toContain(actor);
        }
      }
      // No notice for an unmask, an unmute, nor a place owner's or an author's silent hide of a comment.
    });

    it('a mute tells the person once: a retry or a second moderator muting the already muted adds a journal row and no second notice', async () => {
      await client.query(
        `CREATE TABLE IF NOT EXISTS user_moderation (
           "userId" text PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false,
           "mutedBy" text, "mutedAt" timestamptz, "mutedReason" text)`
      );
      const manager = {
        query: db.query,
        transaction: async (fn: (m: typeof db) => Promise<unknown>) => {
          await client.query('BEGIN');
          try {
            const out = await fn(db);
            await client.query('COMMIT');
            return out;
          } catch (e) {
            await client.query('ROLLBACK');
            throw e;
          }
        },
      };
      const svc = new ModerationService(
        {} as never,
        { manager, create: (r: unknown) => r } as never,
        {} as never
      );
      const told = async () =>
        (
          await client.query(
            `SELECT count(*)::int AS n FROM post_notifications
              WHERE "recipientId" = 'seStudent' AND meta->>'action' = 'muted'`
          )
        ).rows[0].n as number;
      const journaled = async () =>
        (
          await client.query(
            `SELECT count(*)::int AS n FROM moderation_journal
              WHERE act = 'user_muted' AND "targetId" = 'seStudent'`
          )
        ).rows[0].n as number;
      try {
        await svc.muteUser('seStudent', 'seMod', 'spam', false);
        expect([await told(), await journaled()]).toEqual([1, 1]);
        await svc.muteUser('seStudent', 'seMod', 'spam', false);
        await svc.muteUser('seStudent', 'instMod', 'harassment', false);
        // The journal keeps every act (decision 13); the person was told when the mute began.
        expect([await told(), await journaled()]).toEqual([1, 3]);
        // Unmuted, then muted again: a mute that starts anew is told anew.
        await client.query(
          `UPDATE user_moderation SET "isMuted" = false WHERE "userId" = 'seStudent'`
        );
        await svc.muteUser('seStudent', 'seMod', undefined, false);
        expect(await told()).toBe(2);
      } finally {
        await client.query(`DELETE FROM user_moderation WHERE "userId" = 'seStudent'`);
        await client.query(
          `DELETE FROM post_notifications WHERE "recipientId" = 'seStudent' AND meta->>'action' = 'muted'`
        );
        await client.query(
          `DELETE FROM moderation_journal WHERE act = 'user_muted' AND "targetId" = 'seStudent'`
        );
      }
    });

    it('an erased bio is told once, naming the place captured at ACT time and the reason, never the actor (decision 16)', async () => {
      const E = {
        bde: '30000000-0000-4000-8000-000000000001',
        admin: '30000000-0000-4000-8000-000000000002',
        gone: '30000000-0000-4000-8000-000000000004',
        race: '30000000-0000-4000-8000-000000000005',
        ghost: '30000000-0000-4000-8000-000000000006',
        off: '30000000-0000-4000-8000-000000000003',
      };
      const bellRows = async (ids: string[] = Object.values(E)) =>
        (
          await client.query(
            `SELECT "recipientId", "postId", type, "actorId", "actorName", text, meta
               FROM post_notifications WHERE meta->>'erasureId' = ANY($1) ORDER BY id`,
            [ids]
          )
        ).rows;
      try {
        // The place is read when the authority is proven (what `may-moderate` hands core-service).
        const place = await actingPlaceOfPersonAct(db, 'seMod', 'seStudent');
        expect(place).toEqual({ kind: 'bde', name: 'bdeSe' });
        const asBde = { erasureId: E.bde, targetUserId: 'seStudent', place, reason: 'insult' };
        expect(await noticeBioErased(db, asBde)).toBe('told');
        // A retry after a lost answer: nothing more is written.
        expect(await noticeBioErased(db, asBde)).toBe('already');
        // The platform admin's: the platform, no name.
        expect(
          await noticeBioErased(db, {
            erasureId: E.admin,
            targetUserId: 'gaStudent',
            place: { kind: 'platform', name: null },
            reason: null,
          })
        ).toBe('told');
        const rows = await bellRows();
        expect(
          rows.map((n) => [n.recipientId, n.meta.action, n.meta.subject, n.meta.placeKind])
        ).toEqual([
          ['seStudent', 'erased', 'account', 'bde'],
          ['gaStudent', 'erased', 'account', 'platform'],
        ]);
        expect([rows[0].meta.placeName, rows[0].meta.note, rows[1].meta.placeName]).toEqual([
          'bdeSe',
          'insult',
          null,
        ]);
        // THE RED LINE, on the stored rows: nothing names the person who acted.
        for (const n of rows) {
          expect(n.type).toBe('moderation_notice');
          expect([n.actorId, n.actorName]).toEqual(['', '']);
          const stored = JSON.stringify(n);
          for (const actor of ['seMod', 'admin']) expect(stored).not.toContain(actor);
        }
        // No place was captured (a contract gap, or an old answer): the neutral kind, no accusation.
        const accuse = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        expect(
          await noticeBioErased(db, {
            ...asBde,
            erasureId: E.gone,
            targetUserId: 'gaStudent',
            place: null,
          })
        ).toBe('told');
        expect(accuse).not.toHaveBeenCalled();
        accuse.mockRestore();
        expect((await bellRows([E.gone]))[0].meta.placeKind).toBe('moderation');
        // A person with no account here has nobody to tell: a verdict that closes the question.
        expect(
          await noticeBioErased(db, { ...asBde, erasureId: E.ghost, targetUserId: 'nobody' })
        ).toBe('skipped');
        expect(await bellRows([E.ghost])).toHaveLength(0);
        // A person whose "moderation" category is off is not told.
        await client.query(
          `INSERT INTO notification_preference ("userId", "disabledCategories")
           VALUES ('seStudent', '["moderation"]'::jsonb)
           ON CONFLICT ("userId") DO UPDATE SET "disabledCategories" = '["moderation"]'::jsonb`
        );
        expect(await noticeBioErased(db, { ...asBde, erasureId: E.off })).toBe('skipped');
        await client.query(`DELETE FROM notification_preference WHERE "userId" = 'seStudent'`);
        expect(await bellRows([E.off])).toHaveLength(0);

        // TWO REAL SESSIONS, each in its own transaction, on an erasure not yet told: the schema's key
        // decides - one writes, the other waits for its commit and answers `already`.
        const sessions = await Promise.all(
          [0, 1].map(async () => {
            const c = new Client({
              connectionString: URL,
              options: `${SPEC_SESSION} -c search_path=${schema},public`,
            });
            await c.connect();
            return c;
          })
        );
        try {
          const verdicts = await Promise.all(
            sessions.map(async (c) => {
              await c.query('BEGIN');
              try {
                const v = await noticeBioErased(
                  { query: (sql, params) => c.query(sql, params).then((r) => r.rows) },
                  { ...asBde, erasureId: E.race }
                );
                await c.query('COMMIT');
                return v;
              } catch (e) {
                await c.query('ROLLBACK');
                throw e;
              }
            })
          );
          expect([...verdicts].sort((a, b) => a.localeCompare(b))).toEqual(['already', 'told']);
          expect(await bellRows([E.race])).toHaveLength(1);
        } finally {
          await Promise.all(sessions.map((c) => c.end()));
        }
      } finally {
        await client.query(`DELETE FROM notification_preference WHERE "userId" = 'seStudent'`);
        await client.query(`DELETE FROM post_notifications WHERE meta->>'erasureId' = ANY($1)`, [
          Object.values(E),
        ]);
      }
    });

    it('a person who switched the "moderation" category off is not told: the act and its journal row stand (principle 3)', async () => {
      await client.query(
        `INSERT INTO notification_preference ("userId", "disabledCategories")
         VALUES ('seStudent', '["moderation"]'::jsonb)
         ON CONFLICT ("userId") DO UPDATE SET "disabledCategories" = '["moderation"]'::jsonb`
      );
      const count = async (table: string) =>
        (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
      const [notices, journal] = [
        await count('post_notifications'),
        await count('moderation_journal'),
      ];
      await client.query('BEGIN');
      try {
        await journalModerationAct(db, {
          act: 'post_hidden',
          capacity: 'moderator',
          actorId: 'seMod',
          target: { kind: 'post', id: P.seStudentPost },
        });
        expect(await count('moderation_journal')).toBe(journal + 1);
        expect(await count('post_notifications')).toBe(notices);
      } finally {
        await client.query('ROLLBACK');
        await client.query(`DELETE FROM notification_preference WHERE "userId" = 'seStudent'`);
      }
    });

    it('a moderator row whose place cannot be resolved is told under the neutral kind, never a BDE that did not act', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await client.query('BEGIN');
      try {
        await journalModerationAct(db, {
          act: 'post_hidden',
          capacity: 'moderator',
          // Holds no MODERATE membership anywhere: nothing names a place.
          actorId: 'seStudent',
          target: { kind: 'post', id: P.gaStudentPost },
        });
        const row = (
          await client.query(
            `SELECT meta FROM post_notifications
              WHERE "recipientId" = 'gaStudent' AND "postId" = $1 AND meta->>'action' = 'hidden'`,
            [P.gaStudentPost]
          )
        ).rows[0];
        expect(row.meta).toMatchObject({ placeKind: 'moderation', placeName: null });
        expect(String(error.mock.calls)).toContain('no acting place resolved');
      } finally {
        await client.query('ROLLBACK');
        error.mockRestore();
      }
    });

    it('an act that fails after its notice was written leaves no notice and no journal row (one transaction)', async () => {
      const count = async () =>
        (await client.query(`SELECT count(*)::int AS n FROM post_notifications`)).rows[0]
          .n as number;
      const before = await count();
      await client.query('BEGIN');
      await journalModerationAct(db, {
        act: 'post_hidden',
        capacity: 'moderator',
        actorId: 'seMod',
        target: { kind: 'post', id: P.seStudentPost },
      });
      // The notice exists inside the transaction; the act then fails and rolls back.
      expect(await count()).toBe(before + 1);
      await client.query('ROLLBACK');
      expect(await count()).toBe(before);
    });

    it("a moderator's removal of a comment tells the comment's WRITER, never the post's author, and never the actor (decision 14)", async () => {
      // In a transaction rolled back: the journal and the bell stay as the other tests read them.
      await client.query('BEGIN');
      try {
        await journalModerationAct(db, {
          act: 'comment_removed',
          capacity: 'moderator',
          actorId: 'seMod',
          target: { kind: 'comment', id: 'cm-se', postId: P.clubSePost },
          reason: 'harassment: said more',
          // The writer, the actor (never told of their own act), and nobody.
          told: ['gaStudent', 'seMod', null],
        });
        const rows = (
          await client.query(
            `SELECT "recipientId", "postId", text, meta FROM post_notifications
              WHERE meta->>'subject' = 'comment'`
          )
        ).rows;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          recipientId: 'gaStudent',
          postId: P.clubSePost,
          text: 'harassment',
          meta: {
            action: 'deleted',
            subject: 'comment',
            placeKind: 'bde',
            placeName: 'bdeSe',
            reason: 'harassment',
            note: 'said more',
            openable: false,
          },
        });
      } finally {
        await client.query('ROLLBACK');
      }
    });

    it('stores the place the act was taken for, and the capacity it was taken in', async () => {
      const rows = (
        await client.query(
          `SELECT act, "actedAs", "actorId", "placeAssociationId"::text AS assoc, "placeAuthorId" AS author
           FROM moderation_journal ORDER BY "createdAt", id`
        )
      ).rows;
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            act: 'post_hidden',
            actedAs: 'moderator',
            actorId: 'seMod',
            assoc: null,
            author: 'seStudent',
          },
          {
            act: 'post_unmasked',
            actedAs: 'moderator',
            actorId: 'seMod',
            assoc: A.clubSe,
            author: 'seStudent',
          },
          {
            act: 'comment_hidden',
            actedAs: 'bureau',
            actorId: 'clubHolder',
            assoc: A.clubSe,
            author: 'seStudent',
          },
          {
            act: 'comment_hidden',
            actedAs: 'author',
            actorId: 'seStudent',
            assoc: null,
            author: 'gaStudent',
          },
          {
            act: 'user_muted',
            actedAs: 'platform',
            actorId: 'admin',
            assoc: null,
            author: 'pdisStudent',
          },
        ])
      );
    });

    it("a BDE moderator reads its BDE's acts and its own, never another BDE's, an institution's, a bureau's or the platform's", async () => {
      expect(await acts('seMod2')).toEqual([
        'bio_erased:seMod',
        'post_hidden:seMod',
        'post_unmasked:seMod',
      ]);
      expect(await acts('gaMod')).toEqual(['user_muted:gaMod']);
    });

    it("an institution's moderator reads its own content's acts and never an act on a student (decision 3, owner 2026-12-01)", async () => {
      expect(await acts('instMod2')).toEqual(['post_hidden:instMod']);
      expect(await acts('govMod')).toEqual([]);
    });

    it("a holder reads its bureau's acts; a person their own; the platform admin every row, the adopted bio erasures included", async () => {
      expect(await acts('clubHolder2')).toEqual(['comment_hidden:clubHolder']);
      expect(await acts('seStudent')).toEqual(['comment_hidden:seStudent']);
      expect(await acts('nobody')).toEqual([]);
      expect(await acts('admin', true)).toEqual([
        'bio_erased:admin',
        'bio_erased:seMod',
        'comment_hidden:clubHolder',
        'comment_hidden:seStudent',
        'post_hidden:instMod',
        'post_hidden:seMod',
        'post_unmasked:seMod',
        'user_muted:admin',
        'user_muted:gaMod',
        'user_unmuted:someone',
      ]);
    });

    it('names the actor, and only a person who was the TARGET - never the author behind a post', async () => {
      const rows = await read('admin', true);
      const mute = rows.find((r) => r.act === 'user_muted' && r.actorId === 'gaMod')!;
      expect(mute).toMatchObject({
        actorName: 'gaMod',
        targetUserId: 'gaStudent',
        targetUserName: 'gaStudent',
        reason: 'spam',
        reasonParts: { code: 'spam', note: null },
      });
      const hide = rows.find((r) => r.act === 'post_hidden' && r.actorId === 'seMod')!;
      // The read splits the stored reason ONCE (`splitReason`): the client never parses a string.
      expect(hide).toMatchObject({
        targetUserId: null,
        targetUserName: null,
        // The stored string stays beside the split: builds that draw it as text still read it.
        reason: 'harassment: said more',
        reasonParts: { code: 'harassment', note: 'said more' },
      });
      const unmask = rows.find((r) => r.act === 'post_unmasked')!;
      expect(unmask).toMatchObject({ placeName: 'clubSe' });
    });

    it('journals a moderation read ONCE per moderator and target, and an act that rolls back leaves no row', async () => {
      const read1 = {
        act: 'moderation_read',
        capacity: 'moderator',
        actorId: 'seMod',
        target: { kind: 'post', id: P.seStudentPost },
      } as const;
      await journalModerationAct(db, read1);
      await journalModerationAct(db, read1);
      const count = async (act: string) =>
        (
          await client.query(`SELECT count(*)::int AS n FROM moderation_journal WHERE act = $1`, [
            act,
          ])
        ).rows[0].n;
      expect(await count('moderation_read')).toBe(1);

      await client.query('BEGIN');
      await journalModerationAct(db, {
        act: 'post_deleted',
        capacity: 'moderator',
        actorId: 'seMod',
        target: { kind: 'post', id: P.seStudentPost },
      });
      await client.query('ROLLBACK');
      expect(await count('post_deleted')).toBe(0);
    });

    it('never shows a person the acts on their own account or content, even when they are a peer of its place', async () => {
      // seStudent becomes a moderator of BDE SE: a peer of the place of every act on their content.
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'seStudent', $2)`,
        [A.bdeSe, MODERATE]
      );
      try {
        // seMod2, a peer, reads the acts on seStudent's post and bio; seStudent reads only their own act.
        expect(await acts('seMod2')).toEqual(
          expect.arrayContaining(['bio_erased:seMod', 'post_hidden:seMod', 'post_unmasked:seMod'])
        );
        expect(await acts('seStudent')).toEqual(['comment_hidden:seStudent']);
      } finally {
        await client.query(
          `DELETE FROM association_members WHERE "associationId" = $1 AND "userId" = 'seStudent'`,
          [A.bdeSe]
        );
      }
    });

    it('serves no row past the 90-day window, whether or not the weekly purge reached it yet', async () => {
      await client.query(
        `INSERT INTO moderation_journal (act, "actedAs", "targetKind", "targetId", "placeAuthorId", "actorId", "createdAt")
         VALUES ('post_hidden', 'moderator', 'post', $1, 'seStudent', 'oldMod', now() - interval '91 days')`,
        [P.seStudentPost]
      );
      try {
        expect(await acts('admin', true)).not.toContain('post_hidden:oldMod');
        expect(await acts('oldMod')).toEqual([]);
      } finally {
        await client.query(`DELETE FROM moderation_journal WHERE "actorId" = 'oldMod'`);
      }
    });

    it("an institution's bureau never reads a student named by its act; an association's bureau does (owner, 2026-12-01)", async () => {
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'instHolder2', $2)`,
        [A.instSe, POST_AS_ASSO]
      );
      await client.query(
        `INSERT INTO moderation_journal (act, "actedAs", "targetKind", "targetId", "placeAssociationId", "placeAuthorId", "actorId")
         VALUES ('live_viewer_removed', 'bureau', 'user', 'seStudent', $1, 'instHolder', 'instHolder'),
                ('live_viewer_removed', 'bureau', 'user', 'seStudent', $2, 'clubHolder', 'clubHolder')`,
        [A.instSe, A.clubSe]
      );
      try {
        expect(await acts('instHolder2')).toEqual([]);
        expect(await acts('instHolder')).toEqual(['live_viewer_removed:instHolder']);
        expect(await acts('clubHolder2')).toContain('live_viewer_removed:clubHolder');
      } finally {
        await client.query(`DELETE FROM moderation_journal WHERE act = 'live_viewer_removed'`);
        await client.query(
          `DELETE FROM association_members WHERE "associationId" = $1 AND "userId" = 'instHolder2'`,
          [A.instSe]
        );
      }
    });

    it("a report reviewed after its content is gone takes the place its deletion journaled; a nickname report, its setter's", async () => {
      // The queue removes the comment (journaled with its place while it stands), then reviews its
      // report: the comment is in no post any more.
      const before = (
        await client.query(`SELECT comments FROM posts WHERE id = $1`, [P.clubSePost])
      ).rows[0].comments as unknown[] | null;
      const setComments = (list: unknown[]) =>
        client.query(`UPDATE posts SET comments = $2::jsonb WHERE id = $1`, [
          P.clubSePost,
          JSON.stringify(list),
        ]);
      await setComments([...(before ?? []), { id: 'cm-gone', userId: 'gaStudent', text: 'x' }]);
      await journalModerationAct(db, {
        act: 'comment_removed',
        capacity: 'moderator',
        actorId: 'seMod',
        target: { kind: 'comment', id: 'cm-gone', postId: P.clubSePost },
      });
      await setComments(before ?? []);
      const gone = '00000000-0000-4000-8000-00000000c0de';
      const nick = '00000000-0000-4000-8000-0000000041c4';
      await client.query(
        `INSERT INTO content_reports (id, "contentType", "contentId", "reportedUserId")
         VALUES ($1, 'comment', 'cm-gone', NULL), ($2, 'nickname', 'member:1', 'seStudent')`,
        [gone, nick]
      );
      try {
        for (const id of [gone, nick]) {
          await journalModerationAct(db, {
            act: 'report_reviewed',
            capacity: 'moderator',
            actorId: 'seMod',
            target: { kind: 'report', id },
          });
        }
        const places = (
          await client.query(
            `SELECT "targetId", "placeAssociationId"::text AS assoc, "placeAuthorId" AS author
               FROM moderation_journal WHERE act = 'report_reviewed' ORDER BY "targetId"`
          )
        ).rows;
        expect(places).toEqual(
          expect.arrayContaining([
            { targetId: gone, assoc: A.clubSe, author: 'seStudent' },
            { targetId: nick, assoc: null, author: 'seStudent' },
          ])
        );
        expect(places).toHaveLength(2);
        // Scoped, so its peers read both.
        expect(await acts('seMod2')).toEqual(
          expect.arrayContaining(['report_reviewed:seMod', 'comment_removed:seMod'])
        );
      } finally {
        await client.query(
          `DELETE FROM moderation_journal WHERE act IN ('report_reviewed', 'comment_removed')`
        );
        await client.query(`DELETE FROM content_reports WHERE id IN ($1, $2)`, [gone, nick]);
      }
    });

    it("a TOMBSTONE is gone: an institution's comment under a student's post, removed then reviewed, stays the institution's (review of 89be6358)", async () => {
      const before = (
        await client.query(`SELECT comments FROM posts WHERE id = $1`, [P.seStudentPost])
      ).rows[0].comments;
      const standing = { id: 'cm-inst', associationId: A.instSe, userId: 'instMod', text: 'x' };
      const tombstone = { id: 'cm-inst', parentId: null, text: '', removedByModeration: true };
      const setComments = (list: unknown[]) =>
        client.query(`UPDATE posts SET comments = $2::jsonb WHERE id = $1`, [
          P.seStudentPost,
          JSON.stringify(list),
        ]);
      const report = '00000000-0000-4000-8000-0000000070b5';
      try {
        await setComments([...(before ?? []), standing]);
        // The removal is journaled while the comment stands (as `writeComments` does), then the
        // moderator's delete leaves a tombstone under its replies.
        await journalModerationAct(db, {
          act: 'comment_removed',
          capacity: 'moderator',
          actorId: 'instMod',
          target: { kind: 'comment', id: 'cm-inst', postId: P.seStudentPost },
        });
        await setComments([...(before ?? []), tombstone]);
        await client.query(
          `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, 'comment', 'cm-inst')`,
          [report]
        );
        await journalModerationAct(db, {
          act: 'report_reviewed',
          capacity: 'moderator',
          actorId: 'instMod',
          target: { kind: 'report', id: report },
        });
        expect(
          (
            await client.query(
              `SELECT "placeAuthorId" AS author, "publisherAssociationId"::text AS publisher
                 FROM moderation_journal WHERE "targetId" = $1`,
              [report]
            )
          ).rows
        ).toEqual([{ author: 'seStudent', publisher: A.instSe }]);
        // The institution's moderators read it; the student's BDE does not.
        expect(await acts('instMod2')).toEqual(
          expect.arrayContaining(['comment_removed:instMod', 'report_reviewed:instMod'])
        );
        expect(await acts('seMod2')).not.toContain('report_reviewed:instMod');
      } finally {
        await setComments(before ?? []);
        await client.query(
          `DELETE FROM moderation_journal WHERE "actorId" = 'instMod' AND act IN ('comment_removed', 'report_reviewed')`
        );
        await client.query(`DELETE FROM content_reports WHERE id = $1`, [report]);
      }
    });

    it('the erasure anonymises the actor per row (two erased readers of one post never collide) and the person acted on', async () => {
      await journalModerationAct(db, {
        act: 'moderation_read',
        capacity: 'moderator',
        actorId: 'seMod2',
        target: { kind: 'post', id: P.seStudentPost },
      });
      const journalStatements = ERASURE_STATEMENTS.filter((st) =>
        st.label.startsWith('moderation_journal')
      );
      expect(journalStatements.map((st) => st.label)).toEqual([
        'moderation_journal_actor',
        'moderation_journal_place_author',
        'moderation_journal_target_person',
      ]);
      for (const erased of ['seMod', 'seMod2', 'gaStudent']) {
        for (const st of journalStatements) await client.query(st.sql, erasureParams(st, erased));
      }
      const left = (
        await client.query(
          `SELECT count(*)::int AS n FROM moderation_journal
          WHERE "actorId" IN ('seMod', 'seMod2', 'gaStudent') OR "placeAuthorId" = 'gaStudent' OR "targetId" = 'gaStudent'`
        )
      ).rows[0].n;
      expect(left).toBe(0);
      expect(
        (
          await client.query(
            `SELECT count(*)::int AS n FROM moderation_journal WHERE act = 'moderation_read'`
          )
        ).rows[0].n
      ).toBe(2);
    });
  });
});
