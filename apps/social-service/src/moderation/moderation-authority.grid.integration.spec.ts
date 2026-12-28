/**
 * THE MODERATION AUTHORITY GRID, ASSERTED (docs/wiki/moderation-authority.md, "The grids"), against a
 * REAL PostgreSQL: one row of the page is one row below, one column of the page is one role.
 *
 * Every row declares `{ grid, action, cells, ask }`: `grid` and `action` are the page's own words (its
 * heading and the Action column of its table, cut at the first parenthesis), `cells` is the answer the
 * page gives per role, and `ask` runs the REAL predicate on the real SQL - never a mock of
 * `mayModeratePost`. A row whose rule is a private method or lives in another service carries a
 * `delegated` pointer instead: the file that asserts it and a string that file must still hold.
 * A cell the page marks as a GAP (a bracketed tag) is an `it.todo` named after its tag; the
 * parity guard (`.github/scripts/tests/moderation-grid-parity.test.mjs`) fails a CI run when a page row
 * has no row here, or when the todo count of a tag differs from the page's.
 *
 * ROLES: AP platform admin, BM BDE moderator, IM institution moderator, HO holder of `POST_AS_ASSO`
 * (and `PROPOSE_EVENT`, `MANAGE_FORMS`) in the association, AU author, BC broadcaster, SA parent BDE
 * super-admin, AV BDE agenda validator, CM community moderator, PO place owner, RD reader.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL` like `bde-moderation.integration.spec.ts`; everything happens in a
 * throwaway schema, dropped at the end.
 */
import { eventSliceSetupSql } from '../spaces/event-slices.it-fixture';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { ForbiddenException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateReportDto } from './dto/moderation.dto';
import { LivesService } from '../lives/lives.service';
import { PostsService } from '../posts/posts.service';
import { PG_SESSION_OPTIONS } from '../common/pg-session-options';
import { memberCanModerateSql } from '../channels/moderation-grant';
import { MODERATION_GRANTING_PERMISSIONS, roleGrantsModeration } from '../channels/permissions';
import {
  communityModeratesNicknameReportSql,
  mayWriteCommunityNickname,
  mutedActorRefused,
} from '../channels/community-nicknames';
import {
  commentHideRights,
  commentRights,
  mayRestoreComment,
  publishesPost,
  serveComment,
  type CommentViewer,
  type StoredComment,
} from '../posts/comment-identity';
import { managesForm, readsFormAnswers, rewritesForm, type MayAct } from '../forms/form-ownership';
import { MAY_PIN_IN_SPACE_SQL } from '../posts/space-pins';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/** The repository root: this file is apps/social-service/src/moderation/. */
const REPO_ROOT = join(__dirname, '..', '..', '..', '..');

const { MODERATE, VALIDATE_EVENTS, POST_AS_ASSO, PROPOSE_EVENT, MANAGE_FORMS, MANAGE_ASSO } =
  AssociationPermissionFlag;

/** The associations, institutions and spaces of the fixture. */
const A = {
  bdeSe: '00000000-0000-4000-8000-0000000000b1', // the BDE of ICM x saint-etienne
  clubSe: '00000000-0000-4000-8000-0000000000c1', // a CHILD association of bdeSe
  clubNone: '00000000-0000-4000-8000-0000000000c4', // a PARENTLESS association: no rule, no parent
  instSe: '00000000-0000-4000-8000-0000000000d1', // an institution, rule (NULL, saint-etienne)
  instGov: '00000000-0000-4000-8000-0000000000d2', // an institution governing a space with NO BDE
} as const;
const INSTITUTIONS: ReadonlySet<string> = new Set([A.instSe, A.instGov]);

/** One person per role (fictional ids, never a real account). */
const U = {
  AP: 'grid-admin',
  BM: 'grid-bde-mod', // MODERATE in bdeSe
  IM: 'grid-inst-mod', // MODERATE in instSe
  GM: 'grid-gov-mod', // MODERATE in instGov (an institution governing a space with no BDE)
  HO: 'grid-holder', // POST_AS_ASSO | PROPOSE_EVENT | MANAGE_FORMS in clubSe
  AU: 'grid-author', // an ICM x saint-etienne student; author and broadcaster
  SA: 'grid-super-admin', // MANAGE_ASSO in bdeSe
  AV: 'grid-validator', // VALIDATE_EVENTS in bdeSe
  CM: 'grid-community-mod',
  RD: 'grid-reader', // a student of the same space with no membership
  WR: 'grid-writer', // writes the comments the roles judge
} as const;

const P = {
  clubPost: '10000000-0000-4000-8000-000000000001', // clubSe's post, by AU
  personalPost: '10000000-0000-4000-8000-0000000000a4', // AU's own post
  instPost: '10000000-0000-4000-8000-000000000007', // instSe's post, by AU
  clubReplay: '10000000-0000-4000-8000-000000000011', // a replay in clubSe's name
  instReplay: '10000000-0000-4000-8000-000000000012', // a replay in instSe's name
  personalReplay: '10000000-0000-4000-8000-000000000013', // AU's own replay
  goneReport: '10000000-0000-4000-8000-0000000000ff', // names no row
} as const;

const L = {
  personal: '20000000-0000-4000-8000-000000000001', // AU's own live
  club: '20000000-0000-4000-8000-000000000002', // in clubSe's name, broadcast by AU
  inst: '20000000-0000-4000-8000-000000000003', // in instSe's name, broadcast by AU
} as const;

const R = {
  clubPost: '30000000-0000-4000-8000-000000000001',
  instPost: '30000000-0000-4000-8000-000000000002',
  clubComment: '30000000-0000-4000-8000-000000000003',
  instComment: '30000000-0000-4000-8000-000000000004',
  user: '30000000-0000-4000-8000-000000000005',
  live: '30000000-0000-4000-8000-000000000006',
  instLive: '30000000-0000-4000-8000-000000000007',
  liveChat: '30000000-0000-4000-8000-000000000008',
  instLiveChat: '30000000-0000-4000-8000-00000000000b',
  nickname: '30000000-0000-4000-8000-000000000009',
  gone: '30000000-0000-4000-8000-00000000000a',
} as const;

const EVENT = '40000000-0000-4000-8000-000000000001'; // organised by clubSe
const WORKSPACE = '50000000-0000-4000-8000-000000000001';
const MEMBER_ROW = '50000000-0000-4000-8000-0000000000a1'; // the member whose nickname is reported
const ROLE_ROW = '50000000-0000-4000-8000-0000000000b1';

/** The comments of the fixture, all under `personalPost` unless noted. */
const C = {
  person: 'cm-person', // the writer's own name
  anon: 'cm-anon', // the writer, anonymous
  club: 'cm-club', // in clubSe's name
  inst: 'cm-inst', // under instPost, by the writer
} as const;

type Role = keyof typeof U | 'ORG' | 'MF' | 'BC' | 'PO';
type Cells = Partial<Record<Role, boolean>>;

interface Fixture {
  svc: AssociationsService;
  /** The REAL `PostsService`, built on the prototype: its private `assertMayManage` and `viewerSeesWriter` run as shipped. */
  posts: PostsService;
  /** The REAL `LivesService`: its `speaksFor` and `holdsAssociationOf` run as shipped. */
  lives: LivesService;
  client: Client;
}

interface GridRow {
  /** The page's own heading, lower-cased: posts, comments, lives, agenda, forms, people, reports, journal. */
  grid: string;
  /** The Action column of the page, cut at its first parenthesis, colon or dash. */
  action: string;
  /** The page's answer per role; a role the page marks `-` is simply absent. */
  cells?: Cells;
  /** Runs the REAL predicate for `role` and answers whether it lets it act. */
  ask?: (role: Role, f: Fixture) => Promise<boolean>;
  /** A rule asserted elsewhere (a private method, another service): the file and a string it must hold. */
  delegated?: { file: string; needle: string };
}

/** The person a role is in the fixture. */
const userOf = (role: Role): string =>
  role === 'ORG' || role === 'MF' ? U.HO : role === 'BC' || role === 'PO' ? U.AU : U[role];
const adminOpts = (role: Role) => (role === 'AP' ? { isGlobalAdmin: true } : undefined);

/** A refusal (403) is `false`, anything else that throws is a defect of the spec. */
async function passes(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
}

/** The post a role is asked about: an institution's for IM, its own for AU, a club's otherwise. */
const postFor = (role: Role): string =>
  role === 'IM' ? P.instPost : role === 'AU' ? P.personalPost : P.clubPost;
/** The replay a role is asked about. */
const replayFor = (role: Role): string =>
  role === 'IM' ? P.instReplay : role === 'BC' ? P.personalReplay : P.clubReplay;
/** The live a role is asked about. */
const liveFor = (role: Role): string =>
  role === 'IM' ? L.inst : role === 'BC' ? L.personal : L.club;

/** The REAL `PostsService.assertMayManage` on the fixture's post: a typed 403 is "no". */
async function mayManagePost(role: Role, post: string, f: Fixture): Promise<boolean> {
  const row = (
    await f.client.query(`SELECT id, "authorId", "associationId" FROM posts WHERE id = $1`, [post])
  ).rows[0];
  const manage = (
    f.posts as unknown as {
      assertMayManage: (p: unknown, user: string, admin: boolean) => Promise<string>;
    }
  ).assertMayManage.bind(f.posts);
  return passes(() => manage(row, userOf(role), role === 'AP'));
}

/** The REAL `PostsService.viewerSeesWriter`, fed the moderation half of the context by the real predicate. */
async function seesWriter(
  role: Role,
  served: { id: string; anonymous?: boolean; associationId?: string | null; authorId: string },
  f: Fixture
): Promise<boolean> {
  const user = userOf(role);
  const moderates = await f.svc.mayModeratePost(user, served.id, adminOpts(role));
  const sees = (
    f.posts as unknown as {
      viewerSeesWriter: (post: unknown, viewer: unknown) => boolean;
    }
  ).viewerSeesWriter.bind(f.posts);
  return sees(served, {
    viewerId: user,
    isGlobalAdmin: role === 'AP',
    moderatedIds: new Set(moderates ? [served.id] : []),
  });
}

/** Whether the report route's own validation (`CreateReportDto`) lets `contentType` through. */
async function reportRouteAccepts(contentType: string): Promise<boolean> {
  const errors = await validate(
    plainToInstance(CreateReportDto, { contentType, contentId: 'x', reason: 'spam' })
  );
  return !errors.some((e) => e.property === 'contentType');
}

/** The viewer `CommentIdentityService.viewerFor` would build, from the same real predicates. */
async function viewerOf(role: Role, post: string, f: Fixture): Promise<CommentViewer> {
  const user = userOf(role);
  const opts = adminOpts(role);
  const ids = [A.clubSe, A.instSe];
  const managed = new Set<string>();
  for (const id of ids) if (await f.svc.mayAct(user, id, POST_AS_ASSO)) managed.add(id);
  const facts = (
    await f.client.query(`SELECT id, "authorId", "associationId" FROM posts WHERE id = $1`, [post])
  ).rows[0];
  return {
    viewerId: user,
    isGlobalAdmin: role === 'AP',
    isModerator: await f.svc.mayModeratePost(user, post, opts),
    managedAssociationIds: managed,
    moderatedAssociationIds: await f.svc.moderatedAssociationIds(user, ids, opts),
    moderatedInstitutionIds: await f.svc.moderatedInstitutionIds(user, ids, opts),
    isPostPublisher: publishesPost(facts, user, managed),
  };
}

/** The post a comment of `role`'s row sits under, and which comment. */
const commentSubject = (role: Role, which: 'person' | 'anon' | 'club' = 'person') =>
  role === 'IM'
    ? { post: P.instPost, comment: C.inst }
    : { post: P.personalPost, comment: C[which] };

/** A stored comment of the fixture, as `posts.comments` holds it. */
async function commentOf(post: string, id: string, f: Fixture): Promise<StoredComment> {
  const comments = (await f.client.query(`SELECT comments FROM posts WHERE id = $1`, [post]))
    .rows[0].comments as StoredComment[];
  const found = comments.find((c) => c.id === id);
  if (!found) throw new Error(`fixture comment ${id} missing`);
  return found;
}

/** The form facts of an association form and of a personal one. */
const ASSO_FORM = { associationId: A.clubSe, ownerId: null } as never;
const PERSONAL_FORM = { associationId: null, ownerId: U.AU } as never;
const mayActOf =
  (f: Fixture): MayAct =>
  (u, a, flag, o) =>
    f.svc.mayAct(u, a, flag, o);

/** A moderator reads a report in the queue when the real scope predicate says so. */
const reportReadBy = (role: Role, report: string, f: Fixture) =>
  f.svc.mayModerateReport(userOf(role), report, adminOpts(role));

/** The owners of a live row, as `LivesService.speaksFor` reads them. */
async function liveOwners(live: string, f: Fixture) {
  return (
    await f.client.query(`SELECT "broadcasterId", "associationId" FROM lives WHERE id = $1`, [live])
  ).rows[0] as { broadcasterId: string; associationId: string | null };
}

/** The REAL `LivesService.holdsAssociationOf`. */
async function liveHolds(role: Role, live: string, f: Fixture): Promise<boolean> {
  return f.lives.holdsAssociationOf(userOf(role), await liveOwners(live, f));
}

/** The REAL `LivesService.speaksFor`. */
async function liveSpeaksFor(role: Role, live: string, f: Fixture): Promise<boolean> {
  return (await f.lives.speaksFor(userOf(role), await liveOwners(live, f))) !== null;
}

/** Who reads a reported nickname: the platform admin (recourse) or the community's moderator, never a BDE. */
async function nicknameReportHandledBy(role: Role, f: Fixture): Promise<boolean> {
  if (role === 'CM') {
    const rows = (
      await f.client.query(
        `SELECT ${communityModeratesNicknameReportSql('r', '$1')} AS ok FROM content_reports r WHERE r.id = $2`,
        [userOf(role), R.nickname]
      )
    ).rows;
    return rows[0]?.ok === true;
  }
  return reportReadBy(role, R.nickname, f);
}

const ROWS: GridRow[] = [
  // ---- Posts ------------------------------------------------------------------------------
  {
    grid: 'posts',
    action: 'Moderation read',
    cells: { AP: true, BM: true, IM: true, HO: false, AU: false, RD: false },
    ask: (role, f) => f.svc.mayReadToModeratePost(userOf(role), postFor(role), adminOpts(role)),
  },
  {
    grid: 'posts',
    action: "Read one's own hidden post, CanaReel or replay, read-only",
    // The two cells of this row are gaps: today an author reads nothing of their own hidden post.
  },
  {
    grid: 'posts',
    action: 'Participate',
    delegated: {
      file: 'apps/social-service/src/posts/post-openable.integration.spec.ts',
      needle: 'a platform admin by id: moderates, never participates (2026-11-14)',
    },
  },
  {
    grid: 'posts',
    action: 'Hide / unhide',
    cells: { AP: true, BM: true, IM: true, HO: false, AU: false, RD: false },
    ask: (role, f) => f.svc.mayModeratePost(userOf(role), postFor(role), adminOpts(role)),
  },
  {
    grid: 'posts',
    action: 'Delete',
    cells: { AP: true, BM: true, IM: true, HO: true, AU: true, RD: false },
    ask: (role, f) => mayManagePost(role, postFor(role), f),
  },
  {
    grid: 'posts',
    action: 'Unmask an anonymous post',
    cells: { AP: true, BM: true, AU: false, RD: false },
    ask: (role, f) => f.svc.mayModeratePost(userOf(role), postFor(role), adminOpts(role)),
  },
  {
    grid: 'posts',
    action: 'See the real author of an anonymous post',
    cells: { AP: true, BM: true, AU: true, RD: false },
    // The REAL private `viewerSeesWriter`, fed an anonymous post of AU.
    ask: (role, f) =>
      seesWriter(
        role,
        { id: postFor(role), anonymous: true, associationId: null, authorId: U.AU },
        f
      ),
  },
  {
    grid: 'posts',
    action: "See the writer of an association's post",
    cells: { AP: true, BM: true, IM: true, HO: false, RD: false },
    // The REAL private `viewerSeesWriter`, fed a post published in an association's name.
    ask: (role, f) =>
      seesWriter(
        role,
        {
          id: postFor(role),
          anonymous: false,
          associationId: role === 'IM' ? A.instSe : A.clubSe,
          authorId: U.AU,
        },
        f
      ),
  },
  {
    grid: 'posts',
    action: 'Edit the text',
    delegated: {
      file: 'apps/social-service/src/posts/posts.service.can-manage.spec.ts',
      needle: "code: 'POST_EDIT_PUBLISHER_ONLY'",
    },
  },
  {
    grid: 'posts',
    action: 'Pin in a space',
    cells: { AP: true, BM: true, IM: false, HO: false, AU: false, RD: false },
    ask: async (role, f) => {
      // BM pins in the space its BDE governs; IM is the institution that governs a space with NO BDE.
      const space = (
        await f.client.query(
          role === 'IM'
            ? `SELECT id FROM spaces WHERE campus = 'saint-etienne' AND formation = 'PDIS'`
            : `SELECT id FROM spaces WHERE campus = 'saint-etienne' AND formation = 'ICM'`
        )
      ).rows[0].id as string;
      const who = role === 'IM' ? U.GM : userOf(role);
      const may = (await f.client.query(MAY_PIN_IN_SPACE_SQL, [who, role === 'AP', space])).rows[0];
      return may.may === true;
    },
  },
  {
    grid: 'posts',
    action: 'Auto-hide',
    // Behaviour through the real service, in its own spec: the title is the pointer.
    delegated: {
      file: 'apps/social-service/src/moderation/moderation.service.spec.ts',
      needle: 'auto-hides a post at the threshold, and counts content_reports to decide it',
    },
  },
  // ---- Comments ---------------------------------------------------------------------------
  {
    grid: 'comments',
    action: 'Moderation read under a hidden post',
    cells: { AP: true, BM: true, IM: true, PO: false, HO: false, AU: false, RD: false },
    ask: (role, f) =>
      f.svc.mayReadToModeratePost(userOf(role), commentSubject(role).post, adminOpts(role)),
  },
  {
    grid: 'comments',
    action: 'See the real writer',
    cells: { AP: true, BM: true, IM: true, PO: false, HO: false, AU: true, RD: false },
    ask: async (role, f) => {
      // The comment is anonymous; the AU column is its writer (WR), asked as the writer.
      const { post, comment } = commentSubject(role, 'anon');
      const stored = await commentOf(post, comment, f);
      const viewer = await viewerOf(role === 'AU' ? 'WR' : role, post, f);
      const served = serveComment(stored, viewer, { id: post }, new Map());
      return 'userId' in served;
    },
  },
  {
    grid: 'comments',
    action: "Hide another's comment, silently",
    cells: { PO: true, HO: false, RD: false },
    ask: async (role, f) => {
      const { post, comment } = commentSubject(role);
      const stored = await commentOf(post, comment, f);
      return commentHideRights(stored, await viewerOf(role, post, f)).canHide;
    },
  },
  {
    grid: 'comments',
    action: 'Restore a hidden comment, silently',
    cells: { AP: true, BM: true, IM: true, PO: true, AU: false, RD: false },
    ask: async (role, f) => {
      const { post, comment } = commentSubject(role);
      const hidden: StoredComment = {
        ...(await commentOf(post, comment, f)),
        hidden: { by: 'author', at: '2026-12-01T00:00:00.000Z' },
      };
      // AU is the comment's writer (WR): silent for them, they restore nothing.
      const viewer = await viewerOf(role === 'AU' ? 'WR' : role, post, f);
      return commentHideRights(hidden, viewer).canRestore;
    },
  },
  {
    grid: 'comments',
    action: 'Delete',
    cells: { AP: true, BM: true, IM: true, PO: false, HO: true, AU: true, RD: false },
    ask: async (role, f) => {
      const { post, comment } = commentSubject(role, role === 'HO' ? 'club' : 'person');
      const stored = await commentOf(post, comment, f);
      const viewer = await viewerOf(role === 'AU' ? 'WR' : role, post, f);
      return commentRights(stored, viewer).canDelete;
    },
  },
  {
    grid: 'comments',
    action: 'Edit the text',
    cells: { AP: false, BM: false, IM: false, PO: false, HO: true, AU: true, RD: false },
    ask: async (role, f) => {
      const { post, comment } = commentSubject(role, role === 'HO' ? 'club' : 'person');
      const stored = await commentOf(post, comment, f);
      const viewer = await viewerOf(role === 'AU' ? 'WR' : role, post, f);
      return commentRights(stored, viewer).canEdit;
    },
  },
  {
    grid: 'comments',
    action: 'Delete from the reports queue',
    cells: { AP: true, BM: true, IM: true },
    ask: (role, f) => {
      const { post, comment } = commentSubject(role);
      return f.svc.mayModerateComment(userOf(role), post, comment, adminOpts(role));
    },
  },
  {
    grid: 'comments',
    action: 'Auto-hide',
    delegated: {
      file: 'apps/social-service/src/moderation/moderation.service.spec.ts',
      needle: 'hides it on the fifth pending report, in its own transaction',
    },
  },
  // ---- Lives ------------------------------------------------------------------------------
  {
    grid: 'lives',
    action: 'Watch outside the audience',
    delegated: {
      file: 'apps/social-service/src/lives/lives.integration.spec.ts',
      needle:
        'a platform admin watches a replay only where its live would have let them: never outside its audience',
    },
  },
  {
    grid: 'lives',
    action: 'Moderation read of a replay',
    cells: { AP: true, BM: true, IM: true, HO: false, BC: false, RD: false },
    ask: (role, f) => f.svc.mayReadToModeratePost(userOf(role), replayFor(role), adminOpts(role)),
  },
  {
    grid: 'lives',
    action: "Read one's own hidden replay, read-only",
    // The two cells of this row are gaps: today a broadcaster reads nothing of their own hidden replay.
  },
  {
    grid: 'lives',
    action: 'End the live',
    cells: { HO: true, BC: true, RD: false },
    // `LivesService.speaksFor`: the broadcaster, or a `POST_AS_ASSO` holder of the live's association.
    ask: (role, f) => liveSpeaksFor(role, liveFor(role), f),
  },
  {
    grid: 'lives',
    action: 'Cut',
    cells: { AP: true, BM: true, IM: true, HO: false, RD: false },
    ask: (role, f) => f.svc.mayModerateLive(userOf(role), liveFor(role), adminOpts(role)),
  },
  {
    grid: 'lives',
    action: 'Hide a chat line, live open',
    cells: { AP: true, BM: true, IM: true, HO: true, BC: true, RD: false },
    // Open: whoever speaks for the live, or staff.
    ask: async (role, f) =>
      (await liveSpeaksFor(role, liveFor(role), f)) ||
      (await f.svc.mayModerateLive(userOf(role), liveFor(role), adminOpts(role))),
  },
  {
    grid: 'lives',
    action: 'Hide a chat line after the live ended',
    cells: { AP: true, BM: true, IM: true, HO: true, BC: false, RD: false },
    // Ended: staff, or a holder of the live's association, never a personal live's broadcaster.
    ask: async (role, f) =>
      (await liveHolds(role, liveFor(role), f)) ||
      (await f.svc.mayModerateLive(userOf(role), liveFor(role), adminOpts(role))),
  },
  {
    grid: 'lives',
    action: 'Remove a viewer',
    cells: { AP: false, BM: false, IM: false, HO: true, BC: true, RD: false },
    ask: (role, f) => liveSpeaksFor(role, liveFor(role), f),
  },
  {
    grid: 'lives',
    action: 'Withdraw or restore the right to broadcast',
    cells: { AP: true, BM: true, IM: false, HO: false, BC: false, RD: false },
    ask: (role, f) => f.svc.mayModerateUser(userOf(role), U.AU, adminOpts(role)),
  },
  {
    grid: 'lives',
    action: 'Hide / delete a replay',
    cells: { AP: true, BM: true, IM: true, HO: true, BC: true, RD: false },
    ask: (role, f) => mayManagePost(role, replayFor(role), f),
  },
  {
    grid: 'lives',
    action: 'Auto-hide a chat line',
    // A chat line is no post: the report path never auto-hides it.
    delegated: {
      file: 'apps/social-service/src/moderation/moderation.service.spec.ts',
      needle: 'never auto-hides on a report that is not about a post',
    },
  },
  // ---- Agenda events ----------------------------------------------------------------------
  {
    grid: 'agenda',
    action: 'Validate / reject',
    cells: { AP: true, AV: true, SA: false, ORG: false, RD: false },
    ask: (role, f) => f.svc.mayValidateEvent(userOf(role), EVENT, adminOpts(role)),
  },
  {
    grid: 'agenda',
    action: 'Edit the text or the date',
    cells: { AP: false, AV: false, SA: false, ORG: true, RD: false },
    ask: (role, f) =>
      passes(() => f.svc.assertMayRewriteEvent(userOf(role), role === 'AP', A.clubSe, EVENT)),
  },
  {
    grid: 'agenda',
    action: 'Delete',
    cells: { AP: true, AV: true, SA: true, ORG: true, RD: false },
    ask: (role, f) =>
      passes(() => f.svc.assertMayRegulateEvent(userOf(role), role === 'AP', A.clubSe, EVENT)),
  },
  {
    grid: 'agenda',
    action: 'Report',
    cells: { AP: false },
    // The report route's own validation refuses an event.
    ask: () => reportRouteAccepts('event'),
  },
  // ---- Forms ------------------------------------------------------------------------------
  {
    grid: 'forms',
    action: "Edit an association form's questions or text",
    cells: { AP: false, SA: false, MF: true, BM: false, RD: false },
    ask: (role, f) => rewritesForm(ASSO_FORM, { userId: userOf(role) }, mayActOf(f)),
  },
  {
    grid: 'forms',
    action: 'Close or delete an association form',
    cells: { AP: true, SA: true, MF: true, BM: false, RD: false },
    ask: (role, f) =>
      managesForm(ASSO_FORM, { userId: userOf(role), isGlobalAdmin: role === 'AP' }, mayActOf(f)),
  },
  {
    grid: 'forms',
    action: 'Read or export its answers',
    // The members' tier alone (owner, 2026-12-24): the admin and the parent BDE seat themselves first.
    cells: { AP: false, SA: false, MF: true, BM: false, RD: false },
    ask: (role, f) => readsFormAnswers(ASSO_FORM, { userId: userOf(role) }, mayActOf(f)),
  },
  {
    grid: 'forms',
    action: 'Edit a personal form',
    cells: { AP: false, AU: true, BM: false, RD: false },
    ask: (role, f) => rewritesForm(PERSONAL_FORM, { userId: userOf(role) }, mayActOf(f)),
  },
  {
    grid: 'forms',
    action: 'Delete a personal form',
    cells: { AP: true, AU: true, BM: false, RD: false },
    ask: (role, f) =>
      managesForm(
        PERSONAL_FORM,
        { userId: userOf(role), isGlobalAdmin: role === 'AP' },
        mayActOf(f)
      ),
  },
  {
    grid: 'forms',
    action: 'Report a form',
    cells: { AP: false },
    ask: () => reportRouteAccepts('form'),
  },
  {
    grid: 'forms',
    action: "A post's poll",
    // A post's poll is edited under the post's own edit authority (`assertMayEdit`), asserted there.
    delegated: {
      file: 'apps/social-service/src/posts/posts.service.can-manage.spec.ts',
      needle: "code: 'POST_EDIT_PUBLISHER_ONLY'",
    },
  },
  {
    grid: 'forms',
    action: 'Close a salon poll',
    delegated: {
      file: 'apps/social-service/src/channels/channel.service.spec.ts',
      needle: 'closePoll lets a moderator close another member poll',
    },
  },
  // ---- Groups -----------------------------------------------------------------------------
  {
    grid: 'groups',
    action: 'Report a message',
    // No report route exists for a message (a privacy decision): the DTO refuses the type.
    cells: { RD: false },
    ask: () => reportRouteAccepts('message'),
  },
  // ---- People -----------------------------------------------------------------------------
  {
    grid: 'people',
    action: 'Edit name, campus, cursus, roles',
    delegated: {
      file: 'apps/core-service/src/users/admin-person-page.guards.spec.ts',
      needle: 'refuses a non-admin request with a 403 and lets an admin one through',
    },
  },
  {
    grid: 'people',
    action: 'Erase a bio',
    cells: { AP: true, BM: true, IM: false, CM: false, RD: false },
    ask: (role, f) => f.svc.mayModerateUser(userOf(role), U.AU, adminOpts(role)),
  },
  {
    grid: 'people',
    action: 'Report a person',
    cells: { RD: true },
    ask: () => reportRouteAccepts('user'),
  },
  {
    grid: 'people',
    action: 'Mute / unmute',
    cells: { AP: true, BM: true, IM: false, CM: false, RD: false },
    ask: (role, f) => f.svc.mayModerateUser(userOf(role), U.AU, adminOpts(role)),
  },
  {
    grid: 'people',
    action: "Set another member's nickname",
    cells: { AP: false, BM: false, IM: false, CM: true, RD: false },
    // The actor's grant is read from the real community seat by the real SQL, then fed to the real rule.
    ask: async (role, f) => {
      const seat = (
        await f.client.query(
          `SELECT ${memberCanModerateSql('m')} AS ok FROM channel_members m WHERE m."workspaceId" = $1 AND m."userId" = $2`,
          [WORKSPACE, userOf(role)]
        )
      ).rows[0];
      return mayWriteCommunityNickname({
        actorIsTarget: false,
        isReset: false,
        actorCanModerate: seat?.ok === true,
      });
    },
  },
  {
    grid: 'people',
    action: 'Handle a reported nickname',
    cells: { AP: true, BM: false, IM: false, CM: true, RD: false },
    ask: (role, f) => nicknameReportHandledBy(role, f),
  },
  {
    grid: 'people',
    action: 'Suspend an account',
    delegated: {
      file: 'apps/core-service/src/users/account-suspension.controller.spec.ts',
      needle: 'is a global-admin route (the platform admin alone, never a BDE)',
    },
  },
  // ---- Reports ----------------------------------------------------------------------------
  {
    grid: 'reports',
    action: 'post',
    cells: { AP: true, BM: true, IM: true, RD: false },
    ask: (role, f) => reportReadBy(role, role === 'IM' ? R.instPost : R.clubPost, f),
  },
  {
    grid: 'reports',
    action: 'comment',
    cells: { AP: true, BM: true, IM: true, RD: false },
    ask: (role, f) => reportReadBy(role, role === 'IM' ? R.instComment : R.clubComment, f),
  },
  {
    grid: 'reports',
    action: 'user',
    cells: { AP: true, BM: true, IM: false, RD: false },
    ask: (role, f) => reportReadBy(role, R.user, f),
  },
  {
    grid: 'reports',
    action: 'live, live_chat',
    cells: { AP: true, BM: true, IM: true, RD: false },
    ask: async (role, f) =>
      (await reportReadBy(role, role === 'IM' ? R.instLive : R.live, f)) &&
      (await reportReadBy(role, role === 'IM' ? R.instLiveChat : R.liveChat, f)),
  },
  {
    grid: 'reports',
    action: 'nickname',
    cells: { AP: true, BM: false, IM: false, CM: true, RD: false },
    ask: (role, f) => nicknameReportHandledBy(role, f),
  },
  {
    grid: 'reports',
    action: 'content gone',
    cells: { AP: true, BM: false, IM: false, RD: false },
    ask: (role, f) => reportReadBy(role, R.gone, f),
  },
  // ---- Journal and notice -----------------------------------------------------------------
  {
    grid: 'journal',
    action: 'The other moderators of the same place',
    delegated: {
      file: 'apps/social-service/src/spaces/bde-moderation.integration.spec.ts',
      needle: "a BDE moderator reads its BDE's acts and its own, never another BDE's",
    },
  },
  {
    grid: 'journal',
    action: 'The person whose content was hidden or deleted, or whose bio was erased',
    delegated: {
      file: 'apps/social-service/src/spaces/bde-moderation.integration.spec.ts',
      needle:
        'an erased bio is told once, naming the place captured at ACT time and the reason, never the actor (decision 16)',
    },
  },
  {
    grid: 'journal',
    action: 'The writer of a comment the place owner hid',
    delegated: {
      file: 'apps/social-service/src/posts/comment-identity.spec.ts',
      needle: 'is read whole by its writer, who is told nothing: no mark, no restore',
    },
  },
];

maybe('THE MODERATION AUTHORITY GRID against PostgreSQL', () => {
  const schema = `modgrid_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  let fixture: Fixture;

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
      CREATE TABLE channel_roles (id uuid PRIMARY KEY, "workspaceId" uuid NOT NULL,
        permissions text NOT NULL DEFAULT '');
      CREATE TABLE channel_members (id uuid PRIMARY KEY, "workspaceId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, "roleIds" text NOT NULL DEFAULT '',
        nickname varchar(100), "nicknameSetBy" varchar(255), "nicknameSetAt" timestamptz);
    `);
    for (const [key, id] of Object.entries(A)) {
      await client.query(
        `INSERT INTO associations (id, name, "isBDE", type) VALUES ($1, $2, $3, $4)`,
        [id, key, key === 'bdeSe', INSTITUTIONS.has(id) ? 'institution' : 'association']
      );
    }
    await client.query(`UPDATE associations SET "parentAssociationId" = $2 WHERE id = $1`, [
      A.clubSe,
      A.bdeSe,
    ]);
    await client.query(migration('071_spaces.sql'));
    await client.query(migration('072_drop_is_bde.sql'));
    await client.query(`DELETE FROM association_audiences`);
    for (const [asso, formation, campus] of [
      [A.bdeSe, 'ICM', 'saint-etienne'],
      [A.clubSe, 'ICM', 'saint-etienne'],
      [A.instSe, null, 'saint-etienne'],
    ]) {
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
        [asso, formation, campus]
      );
    }
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'saint-etienne' AND formation = 'PDIS'`,
      [A.instGov]
    );
    const members: [string, string, number][] = [
      [U.BM, A.bdeSe, MODERATE],
      [U.IM, A.instSe, MODERATE],
      [U.GM, A.instGov, MODERATE],
      [U.HO, A.clubSe, POST_AS_ASSO | PROPOSE_EVENT | MANAGE_FORMS],
      [U.SA, A.bdeSe, MANAGE_ASSO],
      [U.AV, A.bdeSe, VALIDATE_EVENTS],
    ];
    for (const [userId, asso, permissions] of members) {
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
        [asso, userId, permissions]
      );
    }
    for (const id of [U.BM, U.AU, U.RD, U.WR, U.HO]) {
      await client.query(`INSERT INTO users (id, campus, cursus) VALUES ($1, $2, $3)`, [
        id,
        'saint-etienne',
        JSON.stringify([{ formation: 'ICM', promo: 2027 }]),
      ]);
    }
    const stored = (id: string, extra: object = {}) => ({ id, userId: U.WR, ...extra });
    const posts: [string, string | null, unknown[], string | null][] = [
      [P.clubPost, A.clubSe, [], null],
      [
        P.personalPost,
        null,
        [
          stored(C.person),
          stored(C.anon, { anonymous: true }),
          stored(C.club, { associationId: A.clubSe, userId: U.AU }),
        ],
        null,
      ],
      [P.instPost, A.instSe, [stored(C.inst)], null],
      [P.clubReplay, A.clubSe, [], 'replay'],
      [P.instReplay, A.instSe, [], 'replay'],
      [P.personalReplay, null, [], 'replay'],
    ];
    for (const [id, asso, comments, kind] of posts) {
      await client.query(
        `INSERT INTO posts (id, kind, "authorId", "associationId", comments) VALUES ($1, $2, $3, $4, $5)`,
        [id, kind, U.AU, asso, JSON.stringify(comments)]
      );
    }
    for (const [id, asso] of [
      [L.personal, null],
      [L.club, A.clubSe],
      [L.inst, A.instSe],
    ]) {
      await client.query(`INSERT INTO lives VALUES ($1, $2, $3)`, [id, U.AU, asso]);
    }
    await client.query(
      `INSERT INTO association_calendar_events (id, "associationId") VALUES ($1, $2)`,
      [EVENT, A.clubSe]
    );
    const reports: [string, string, string][] = [
      [R.clubPost, 'post', P.clubPost],
      [R.instPost, 'post', P.instPost],
      [R.clubComment, 'comment', C.person],
      [R.instComment, 'comment', C.inst],
      [R.user, 'user', U.AU],
      [R.live, 'live', L.club],
      [R.instLive, 'live', L.inst],
      [R.liveChat, 'live_chat', L.club],
      [R.instLiveChat, 'live_chat', L.inst],
      [R.nickname, 'nickname', `${MEMBER_ROW}@1`],
      [R.gone, 'post', P.goneReport],
    ];
    for (const [id, type, contentId] of reports) {
      await client.query(
        `INSERT INTO content_reports (id, "contentType", "contentId") VALUES ($1, $2, $3)`,
        [id, type, contentId]
      );
    }
    for (const [report, live] of [
      [R.liveChat, L.club],
      [R.instLiveChat, L.inst],
    ]) {
      await client.query(`INSERT INTO live_chat_reported_lines VALUES ($1, $2)`, [report, live]);
    }
    // A community: a moderator role, its holder CM, and a member whose nickname somebody else set.
    await client.query(`INSERT INTO channel_roles VALUES ($1, $2, $3)`, [
      ROLE_ROW,
      WORKSPACE,
      MODERATION_GRANTING_PERMISSIONS[0],
    ]);
    await client.query(
      `INSERT INTO channel_members (id, "workspaceId", "userId", "roleIds") VALUES ($1, $2, $3, $4)`,
      ['50000000-0000-4000-8000-0000000000a2', WORKSPACE, U.CM, ROLE_ROW]
    );
    await client.query(
      `INSERT INTO channel_members (id, "workspaceId", "userId", nickname, "nicknameSetBy", "nicknameSetAt")
       VALUES ($1, $2, $3, 'insult', $4, now())`,
      [MEMBER_ROW, WORKSPACE, U.RD, U.WR]
    );
    // The REAL service on the real SQL; the repositories it reads by entity answer from the same schema.
    const query = async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows;
    const svc = Object.assign(Object.create(AssociationsService.prototype), {
      memberRepo: {
        query,
        findOne: async ({ where }: { where: { associationId: string; userId: string } }) =>
          (
            await client.query(
              `SELECT permissions FROM association_members WHERE "associationId" = $1 AND "userId" = $2`,
              [where.associationId, where.userId]
            )
          ).rows[0] ?? null,
      },
      assoRepo: {
        findOne: async ({ where }: { where: { id: string } }) =>
          (await client.query(`SELECT id, type FROM associations WHERE id = $1`, [where.id]))
            .rows[0] ?? null,
      },
      calendarRepo: {
        findOne: async ({ where }: { where: { id: string } }) =>
          (
            await client.query(
              `SELECT id, "associationId" FROM association_calendar_events WHERE id = $1`,
              [where.id]
            )
          ).rows[0] ?? null,
      },
      logger: new Logger('moderation-authority.grid'),
    }) as AssociationsService;
    const logger = new Logger('moderation-authority.grid');
    const postsService = Object.assign(Object.create(PostsService.prototype), {
      associationsService: svc,
      logger,
    }) as PostsService;
    const lives = Object.assign(Object.create(LivesService.prototype), {
      associations: svc,
      logger,
    }) as LivesService;
    fixture = { svc, posts: postsService, lives, client };
    // WP-E: the per-slice agenda tables, the seeding trigger and migration 260's backfill of what was seeded.
    await client.query(eventSliceSetupSql());
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  for (const row of ROWS) {
    describe(`${row.grid}: ${row.action}`, () => {
      if (row.delegated) {
        const { file, needle } = row.delegated;
        it(`is asserted in ${file}`, () => {
          const path = join(REPO_ROOT, file);
          expect(existsSync(path)).toBe(true);
          expect(readFileSync(path, 'utf8')).toContain(needle);
        });
      }
      for (const [role, expected] of Object.entries(row.cells ?? {}) as [Role, boolean][]) {
        it(`${role}: ${expected ? 'yes' : 'no'}`, async () => {
          expect(await row.ask!(role, fixture)).toBe(expected);
        });
      }
    });
  }

  describe('the rules a cell words in prose, beyond its yes or no', () => {
    it('comments: the post publisher never restores an auto-hide, the moderators do', async () => {
      const stored: StoredComment = {
        ...(await commentOf(P.personalPost, C.person, fixture)),
        hidden: { by: 'reports', at: '2026-12-01T00:00:00.000Z' },
      };
      expect(mayRestoreComment(stored, await viewerOf('PO', P.personalPost, fixture))).toBe(false);
      expect(mayRestoreComment(stored, await viewerOf('BM', P.personalPost, fixture))).toBe(true);
      expect(mayRestoreComment(stored, await viewerOf('AP', P.personalPost, fixture))).toBe(true);
    });

    it('comments: the place owner never hides a comment in their own association name', async () => {
      const own = await commentOf(P.personalPost, C.club, fixture);
      expect(commentHideRights(own, await viewerOf('PO', P.personalPost, fixture)).canHide).toBe(
        true
      );
      expect(commentHideRights(own, await viewerOf('HO', P.personalPost, fixture)).canHide).toBe(
        false
      );
    });

    it("agenda: an institution's event is validated by the BDE of the space it targets", async () => {
      expect(await fixture.svc.mayValidateEventsOf(U.AV, A.instSe)).toBe(true);
    });

    it('agenda: a kind-only update stays reachable to the regulating tier, one more field does not', async () => {
      expect(
        await passes(() =>
          fixture.svc.assertMayRewriteEvent(U.AV, false, A.clubSe, EVENT, { kind: 'holiday' })
        )
      ).toBe(true);
      expect(
        await passes(() =>
          fixture.svc.assertMayRewriteEvent(U.AV, false, A.clubSe, EVENT, {
            kind: 'holiday',
            title: 'x',
          })
        )
      ).toBe(false);
    });

    it('people: the named member always clears their own nickname, and a muted actor only that', () => {
      expect(
        mayWriteCommunityNickname({ actorIsTarget: true, isReset: true, actorCanModerate: false })
      ).toBe(true);
      expect(mutedActorRefused({ actorMuted: true, actorIsTarget: false, isReset: false })).toBe(
        true
      );
      expect(mutedActorRefused({ actorMuted: true, actorIsTarget: true, isReset: true })).toBe(
        false
      );
    });

    it('people: the SQL twin of the community moderation grant agrees with roleGrantsModeration', async () => {
      const sql = (
        await client.query(
          `SELECT ${memberCanModerateSql('x')} AS ok FROM (SELECT $1::text AS "roleIds") x`,
          [ROLE_ROW]
        )
      ).rows[0].ok as boolean;
      expect(sql).toBe(roleGrantsModeration([MODERATION_GRANTING_PERMISSIONS[0]]));
    });
  });

  // The gaps the page tags are `it.todo` rows in `moderation-authority.grid.gaps.spec.ts`: the CI job
  // that runs this file refuses any skipped or todo test.
});
