/**
 * FOLLOW REQUESTS (WP-F2) against a REAL PostgreSQL: ask, the inbox, accept, refuse, withdraw, and
 * the block - migration 114 included.
 *
 * What only the database can prove: that an acceptance is one conditional UPDATE a racing withdraw
 * cannot leave half-done, that a block in either direction stops a request, its listing and its
 * acceptance in the same statement, that a person is told ONCE per pair from the
 * `user_follow_notices` row however the asker loops, and that the block severing removes a row
 * WHATEVER its status. The notification service is the REAL `PostNotificationsService` over a
 * real `post_notifications` table, so the bell row AND the push content key it maps are asserted -
 * only the push transport is a recorder.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every `*.integration.spec.ts`; CI's
 * `test-social-integration` sets it. Locally, against any throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- follow-requests.integration
 */
import { eventSliceTablesDdl } from '../spaces/event-slices.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { PG_SESSION_OPTIONS } from '../common/pg-session-options';
import { DataSource } from 'typeorm';
import { ReviewCohortBoundaryException } from '../review-cohort';
import { UserFollow } from './entities/user-follow.entity';
import {
  FOLLOW_ASKS_PER_DAY,
  FOLLOW_CODES,
  FOLLOW_PENDING_MAX,
  FollowsService,
} from './follows.service';
import {
  FOLLOW_ACCEPTED_NOTIFICATION,
  FOLLOW_PAGE_MAX,
  FOLLOW_REQUEST_NOTIFICATION,
  FollowRequestsService,
} from './follow-requests.service';
import { InternalController } from '../internal/internal.controller';
import { PostNotification } from '../posts/entities/post-notification.entity';
import { POST_LIST_CACHE_PREFIX, POST_LIST_GENERATION_KEY } from '../posts/post-list-cache';
import { FOLLOW_CURSOR_INVALID } from './follow-cursor';
import { PostNotificationsService } from '../posts/post-notifications.service';
import {
  createPostNotificationsTable,
  createBellTargetTables,
} from '../posts/post-notifications.it-schema';
import type { PushContent } from '../push/push-content';
import { FOLLOW_REQUESTS_TARGET, NOTIFICATIONS_TARGET } from '../push/push-target';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION_114 = readFileSync(
  join(__dirname, '..', 'migrations', '114_user_follow_status.sql'),
  'utf8'
);

/** One push the real notification service handed to the transport. */
type Pushed = { to: string; key: string; actor: string; target: string | undefined };

/** The people of this file; anyone else - `zed`, an association's id - is nobody to follow. */
const PEOPLE = ['ann', 'bob', 'cid', 'dan', 'eve'];

/** What a refused ask must carry: the typed code, read from the exception, never its message. */
const codeOf = (e: unknown): unknown =>
  (e as { getResponse?: () => { code?: string } }).getResponse?.().code;

maybe('follow requests against PostgreSQL (WP-F2)', () => {
  const schema = `follow_req_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let follows: FollowsService;
  let notifications: PostNotificationsService;
  let requests: FollowRequestsService;
  const pushed: Pushed[] = [];
  /** The internal routes' secret for this file, set for its duration and restored after. */
  const IT_SECRET = 'follow-req-it-secret';
  let secretBefore: string | undefined;
  /** The internal controller, with only the repository its severing route reads. */
  const severing = () =>
    new InternalController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(UserFollow),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { deliverOwedTopUpsBeforeErasure: async () => ({ delivered: 0, stillOwed: 0 }) } as never
    );

  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);
  const statusOf = async (a: string, b: string): Promise<string | null> => {
    const { rows } = await q(
      `SELECT status FROM user_follows WHERE "followerUserId" = $1 AND "followedUserId" = $2`,
      [a, b]
    );
    return rows[0]?.status ?? null;
  };
  /** The push transport, the one thing not real: what the mapping produced is the assertion. */
  /** The feed cache: what was dropped is the assertion. */
  const dropped: string[] = [];
  /** The per-reader generations moved: whose pages alone were dropped. */
  const droppedFor: string[] = [];
  const redis = {
    incrEach: (keys: readonly string[]) => {
      droppedFor.push(...keys);
      return Promise.resolve();
    },
    deleteMatching: () => Promise.resolve(0),
    incr: () => Promise.resolve(1),
    deleteByPattern: (match: string) => {
      dropped.push(match);
      return Promise.resolve(1);
    },
  };
  const push = {
    notifyContent: (to: string, content: PushContent, data: Record<string, string>) => {
      pushed.push({ to, key: content.key, actor: content.actorName, target: data.target });
      return Promise.resolve();
    },
  };
  const bellOf = async (recipient: string): Promise<string[]> => {
    const { rows } = await q(
      `SELECT type || ':' || "actorId" AS r FROM post_notifications WHERE "recipientId" = $1
        ORDER BY "createdAt", type`,
      [recipient]
    );
    return rows.map((r) => r.r as string);
  };
  const refusalOf = (asking: Promise<unknown>): Promise<unknown> =>
    asking.then(
      () => 'written',
      (e: unknown) => e
    );
  const block = (blocker: string, blocked: string) =>
    q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [blocker, blocked]);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema}, public`);
    // The table as production has it before 114, then 114 as it ships.
    await admin.query(`
      CREATE TABLE user_follows (
        id uuid PRIMARY KEY,
        "followerUserId" varchar(255) NOT NULL,
        "followedUserId" varchar(255) NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_user_follows_pair" UNIQUE ("followerUserId", "followedUserId"));
      CREATE TABLE user_blocks ("blockerId" varchar(255) NOT NULL, "blockedId" varchar(255) NOT NULL);
      CREATE TABLE users (id varchar(255) PRIMARY KEY, "displayName" varchar, "firstName" varchar,
        "lastName" varchar, admin boolean NOT NULL DEFAULT false, campus varchar(32),
        cursus jsonb NOT NULL DEFAULT '[]', posts text[] NOT NULL DEFAULT '{}');
      -- What the block severing (migration 121's member reposts) and the bell's member-repost gate
      -- (the post predicate) read since WP-F6: the visibility schema, through its migrations below.
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL, "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb,
        anonymous boolean NOT NULL DEFAULT false, "hiddenByModeration" boolean NOT NULL DEFAULT false,
        "publishedAt" timestamptz NOT NULL DEFAULT now(),
        -- The bell reads a comment's writer behind an empty actor (bellRowActorAccountSql).
        comments jsonb NOT NULL DEFAULT '[]');
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL, slug varchar NOT NULL,
        type varchar NOT NULL DEFAULT 'association', archived boolean NOT NULL DEFAULT false,
        "isBDE" boolean NOT NULL DEFAULT false, "createdBy" varchar(255));
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS user_moderation ("userId" varchar(255) PRIMARY KEY, "isMuted" boolean NOT NULL DEFAULT false);
    `);
    // The bell's table as the estates hold it - its columns' types from the migrations (#3019's 500).
    await createPostNotificationsTable(q);
    // Only the default differs: rows written in one transaction must still order by when.
    await admin.query(
      `ALTER TABLE post_notifications ALTER COLUMN "createdAt" SET DEFAULT clock_timestamp()`
    );
    for (const name of [
      '071_spaces.sql',
      '072_drop_is_bde.sql',
      '073_republications.sql',
      '078_read_grants.sql',
      '132_read_grant_readers.sql',
      '121_member_reposts.sql',
      // The bell re-reads a birthday notice against its date (`birthdayRowShownSql`).
      '148_profile_birthdays.sql',
    ]) {
      await admin.query(readFileSync(join(__dirname, '..', 'migrations', name), 'utf8'));
    }
    // The bell's validator gate resolves the per-slice agenda tables (WP-E).
    await admin.query(eventSliceTablesDdl());
    for (const id of PEOPLE) {
      await admin.query(`INSERT INTO users (id, "displayName") VALUES ($1, $2)`, [
        id,
        id.toUpperCase(),
      ]);
    }
    await admin.query(MIGRATION_114);
    // An acceptance resets the new follower's bell in its own statement (engagement WP-3, L3).
    await admin.query(
      readFileSync(join(__dirname, '..', 'migrations', '142_account_bells.sql'), 'utf8')
    );
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [UserFollow, PostNotification],
      synchronize: false,
      // The service's own session settings (`PG_SESSION_OPTIONS`), as `AppModule` opens its pool.
      extra: { options: `${PG_SESSION_OPTIONS} -c search_path=${schema}` },
    });
    await ds.initialize();
    follows = new FollowsService(
      {} as never,
      ds.getRepository(UserFollow),
      {} as never,
      redis as never
    );
    notifications = new PostNotificationsService(
      ds.getRepository(PostNotification),
      { manager: ds.manager } as never,
      push as never,
      {} as never
    );
    requests = new FollowRequestsService(follows, notifications, ds, redis as never);
    secretBefore = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = IT_SECRET;
    // The bell's one statement reads what its target gates name (`bell-row-gates.ts`).
    await createBellTargetTables(q);
  });

  afterAll(async () => {
    if (secretBefore === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = secretBefore;
    await ds.destroy();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  beforeEach(async () => {
    pushed.length = 0;
    dropped.length = 0;
    droppedFor.length = 0;
    await q(`DELETE FROM user_follows; DELETE FROM user_blocks; DELETE FROM post_notifications;
             DELETE FROM user_follow_notices`);
  });

  it('an ask writes ONE pending request and tells the person asked ONCE, however many taps', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => requests.ask('ann', 'bob')));
    expect(answers.every((a) => a.ok && a.status === 'pending')).toBe(true);
    expect(await statusOf('ann', 'bob')).toBe('pending');
    expect(await bellOf('bob')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:ann`]);
    // Through the REAL mapping: a push with its content key, the asker's name and the typed target.
    expect(pushed).toEqual([
      { to: 'bob', key: 'social_follow_request', actor: 'ANN', target: FOLLOW_REQUESTS_TARGET },
    ]);
  });

  it('ask -> withdraw -> ask, in a loop, tells the person ONCE: the notice is durable state', async () => {
    for (let i = 0; i < 5; i++) {
      await requests.ask('ann', 'bob');
      await requests.leave('ann', 'bob');
    }
    await requests.ask('ann', 'bob');
    expect(pushed.map((x) => x.key)).toEqual(['social_follow_request']);
    // The request still reaches its person: in the inbox, and as ONE bell row, written again
    // without a push.
    expect((await requests.incoming('bob', 50)).map((r) => r.userId)).toEqual(['ann']);
    expect(await bellOf('bob')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:ann`]);
  });

  it.each([
    ['an unknown id', 'zed'],
    ['an association id', '7a1c2d9e-0000-4000-8000-000000000001'],
  ])('an ask of %s is refused 404 FOLLOW_TARGET_NOT_FOUND and writes nothing', async (_c, id) => {
    const refusal = await refusalOf(requests.ask('ann', id));
    expect(refusal).toBeInstanceOf(NotFoundException);
    expect(codeOf(refusal)).toBe(FOLLOW_CODES.targetNotFound);
    expect(await statusOf('ann', id)).toBeNull();
    expect(pushed).toEqual([]);
  });

  it.each([
    ['the asker blocked the person', 'ann', 'bob'],
    ['the person blocked the asker', 'bob', 'ann'],
  ])(
    'across a block (%s) the ask is refused 403 FOLLOW_BLOCKED: no row, nobody told',
    async (_c, blocker, blocked) => {
      await block(blocker, blocked);
      const refusal = await refusalOf(requests.ask('ann', 'bob'));
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(codeOf(refusal)).toBe(FOLLOW_CODES.blocked);
      expect(await statusOf('ann', 'bob')).toBeNull();
      expect(pushed).toEqual([]);
      expect(await bellOf('bob')).toEqual([]);
    }
  );

  it('the inbox is the pending requests FOR the caller, newest first, minus a block, and counts the same', async () => {
    await requests.ask('ann', 'bob');
    await q(
      `UPDATE user_follows SET "createdAt" = now() - interval '1 hour' WHERE "followerUserId" = 'ann'`
    );
    await requests.ask('cid', 'bob');
    await requests.ask('dan', 'bob');
    await requests.accept('bob', 'dan');
    await requests.ask('eve', 'bob');
    await block('bob', 'eve'); // the severing call failed: the row is still there, never shown
    await requests.ask('bob', 'ann'); // bob's own outgoing ask is not in his inbox

    const inbox = await requests.incoming('bob', 50);
    expect(inbox.map((r) => r.userId)).toEqual(['cid', 'ann']);
    expect(await requests.incomingCount('bob')).toEqual({ pending: 2 });
    const first = await requests.incoming('bob', 1);
    expect(first.map((r) => r.userId)).toEqual(['cid']);
    expect((await requests.incoming('bob', 1, first[0].cursor)).map((r) => r.userId)).toEqual([
      'ann',
    ]);
    expect(await requests.incoming('ann', 50)).toEqual([
      { userId: 'bob', createdAt: expect.any(Date), cursor: expect.any(String) },
    ]);
  });

  it('an acceptance makes the follow and tells the asker; a second one, or one never asked, is a 404', async () => {
    await requests.ask('ann', 'bob');
    pushed.length = 0;
    expect(await requests.accept('bob', 'ann')).toEqual({ ok: true });
    expect(await statusOf('ann', 'bob')).toBe('accepted');
    const { rows } = await q(
      `SELECT "acceptedAt" FROM user_follows WHERE "followerUserId" = 'ann' AND "followedUserId" = 'bob'`
    );
    expect(rows[0].acceptedAt).toBeInstanceOf(Date);
    expect(await follows.getFollowedUserIdsForUser('ann')).toEqual(['bob']);
    expect(await bellOf('ann')).toEqual([`${FOLLOW_ACCEPTED_NOTIFICATION}:bob`]);
    expect(pushed).toEqual([
      { to: 'ann', key: 'social_follow_accepted', actor: 'BOB', target: NOTIFICATIONS_TARGET },
    ]);
    await expect(requests.accept('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
    await expect(requests.accept('bob', 'zed')).rejects.toBeInstanceOf(NotFoundException);
    // Only the person ASKED answers: the asker cannot accept their own request.
    await requests.ask('cid', 'bob');
    await expect(requests.accept('cid', 'bob')).rejects.toBeInstanceOf(NotFoundException);
    expect(await statusOf('cid', 'bob')).toBe('pending');
  });

  it('unfollow -> ask -> accept again tells neither side a second time', async () => {
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    await requests.leave('ann', 'bob');
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    expect(pushed.map((x) => x.key)).toEqual(['social_follow_request', 'social_follow_accepted']);
    expect(await statusOf('ann', 'bob')).toBe('accepted');
  });

  /** The review cohort (review-cohort.ts): no ask and no acceptance crosses it, either way. */
  describe('the review cohort', () => {
    const saved = process.env.SERVICE_ACCOUNT_USER_ID;
    afterEach(() => {
      if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
      else process.env.SERVICE_ACCOUNT_USER_ID = saved;
    });

    it.each([
      ['a review account asking a member', 'ann'],
      ['a member asking a review account', 'bob'],
    ])('refuses %s, typed, and writes and tells nothing', async (_case, reviewer) => {
      process.env.SERVICE_ACCOUNT_USER_ID = reviewer;
      const err = await requests.ask('ann', 'bob').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReviewCohortBoundaryException);
      expect(await statusOf('ann', 'bob')).toBeNull();
      expect(await bellOf('bob')).toEqual([]);
      expect(pushed).toEqual([]);
    });

    it.each([
      ['the asker is a review account', 'ann'],
      ['the person asked is a review account', 'bob'],
    ])('refuses an acceptance written before the rule when %s', async (_case, reviewer) => {
      await requests.ask('ann', 'bob');
      process.env.SERVICE_ACCOUNT_USER_ID = reviewer;
      const err = await requests.accept('bob', 'ann').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReviewCohortBoundaryException);
      expect(await statusOf('ann', 'bob')).toBe('pending');
    });

    it('leaves every row written before the rule out of the lists and the bell, both ways', async () => {
      // ann -> bob accepted, cid -> bob pending, bob -> dan pending, and their bell rows: all
      // written before bob became a review account.
      await requests.ask('ann', 'bob');
      await requests.accept('bob', 'ann');
      await requests.ask('cid', 'bob');
      await requests.ask('bob', 'dan');
      expect((await notifications.getNotifications('bob')).length).toBeGreaterThan(0);
      process.env.SERVICE_ACCOUNT_USER_ID = 'bob';
      expect(await requests.followers('bob', 50)).toEqual([]);
      expect(await requests.incoming('bob', 50)).toEqual([]);
      expect(await requests.incomingCount('bob')).toEqual({ pending: 0 });
      expect(await requests.outgoing('bob', 50)).toEqual([]);
      expect(await requests.incoming('dan', 50)).toEqual([]);
      expect(await notifications.getNotifications('bob')).toEqual([]);
      expect(await notifications.getNotifications('dan')).toEqual([]);
      expect(await notifications.getNotifications('ann')).toEqual([]);
      // The rows are still there: lifting the cohort shows them again, nothing was deleted.
      delete process.env.SERVICE_ACCOUNT_USER_ID;
      expect((await requests.followers('bob', 50)).map((r) => r.userId)).toEqual(['ann']);
    });

    it('lets two review accounts ask and accept each other', async () => {
      process.env.SERVICE_ACCOUNT_USER_ID = 'ann,bob';
      await requests.ask('ann', 'bob');
      expect(await requests.accept('bob', 'ann')).toEqual({ ok: true });
      expect(await statusOf('ann', 'bob')).toBe('accepted');
    });
  });

  it('no acceptance across a block, even when the severing never ran', async () => {
    await requests.ask('ann', 'bob');
    await block('ann', 'bob');
    await expect(requests.accept('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
    expect(await statusOf('ann', 'bob')).toBe('pending');
  });

  it('an acceptance racing a withdraw never leaves a follow behind the withdraw', async () => {
    for (let i = 0; i < 20; i++) {
      await requests.ask('ann', 'bob');
      const [accepted, withdrawn] = await Promise.allSettled([
        requests.accept('bob', 'ann'),
        requests.leave('ann', 'bob'),
      ]);
      expect(withdrawn.status).toBe('fulfilled');
      // Either outcome is right; the only error an acceptance may meet is "no pending request".
      const acceptError = accepted.status === 'rejected' ? accepted.reason : null;
      expect(acceptError === null || acceptError instanceof NotFoundException).toBe(true);
      expect(await statusOf('ann', 'bob')).toBeNull();
    }
  });

  it('a refusal deletes the request, tells nobody and removes its bell row; the asker may ask again', async () => {
    await requests.ask('ann', 'bob');
    expect(await bellOf('bob')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:ann`]);
    pushed.length = 0;
    expect(await requests.refuse('bob', 'ann')).toEqual({ ok: true });
    expect(await statusOf('ann', 'bob')).toBeNull();
    expect(pushed).toEqual([]);
    expect(await bellOf('bob')).toEqual([]);
    expect(await bellOf('ann')).toEqual([]);
    await expect(requests.refuse('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
    // Asked again: the request stands in the inbox with its bell row, and no second push.
    await requests.ask('ann', 'bob');
    expect(await statusOf('ann', 'bob')).toBe('pending');
    expect(pushed).toEqual([]);
    expect(await bellOf('bob')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:ann`]);
  });

  it('a refusal never touches an accepted follow', async () => {
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    await expect(requests.refuse('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
    expect(await statusOf('ann', 'bob')).toBe('accepted');
  });

  it('a withdrawn request takes its bell row along; an unfollow keeps the history', async () => {
    await requests.ask('ann', 'bob');
    await requests.leave('ann', 'bob');
    expect(await bellOf('bob')).toEqual([]);
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    await requests.leave('ann', 'bob');
    expect(await statusOf('ann', 'bob')).toBeNull();
    expect(await bellOf('ann')).toEqual([`${FOLLOW_ACCEPTED_NOTIFICATION}:bob`]);
  });

  it('the block severing removes every row between the two, pending or accepted, both directions, and their request bell rows', async () => {
    const internal = severing();
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    await requests.ask('bob', 'ann'); // pending the other way
    await requests.ask('ann', 'cid'); // a third person: untouched
    await requests.ask('dan', 'bob'); // a third person's request to one of them: untouched
    expect(await internal.severFollowsBetween('ann', 'bob', IT_SECRET)).toEqual({
      ok: true,
      removed: 2,
    });
    expect(await statusOf('ann', 'bob')).toBeNull();
    expect(await statusOf('bob', 'ann')).toBeNull();
    expect(await statusOf('ann', 'cid')).toBe('pending');
    // Both requests' bell rows go; the acceptance is history, and dan's request is not theirs.
    expect(await bellOf('bob')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:dan`]);
    expect(await bellOf('ann')).toEqual([`${FOLLOW_ACCEPTED_NOTIFICATION}:bob`]);
    expect(await bellOf('cid')).toEqual([`${FOLLOW_REQUEST_NOTIFICATION}:ann`]);
  });

  describe('the caller own lists (WP-F3)', () => {
    /** `fan` asks `bob` and `bob` accepts: a follower. */
    const followerOf = async (fan: string, whom: string) => {
      await requests.ask(fan, whom);
      await requests.accept(whom, fan);
    };

    it('my followers are the ACCEPTED ones, most recently accepted first, never a pending ask, never across a block', async () => {
      await followerOf('ann', 'bob');
      await q(
        `UPDATE user_follows SET "acceptedAt" = now() - interval '1 hour' WHERE "followerUserId" = 'ann'`
      );
      await followerOf('cid', 'bob');
      await requests.ask('dan', 'bob'); // still a request
      await followerOf('eve', 'bob');
      await block('eve', 'bob'); // the severing never ran: the row stays, never listed
      await followerOf('bob', 'ann'); // whom bob follows is not his followers

      const mine = await requests.followers('bob', 50);
      expect(mine.map((r) => r.userId)).toEqual(['cid', 'ann']);
      const firstPage = await requests.followers('bob', 1);
      expect(
        (await requests.followers('bob', 1, firstPage[0].cursor)).map((r) => r.userId)
      ).toEqual(['ann']);
    });

    it('a follower is dated by the ACCEPTANCE, not by the ask', async () => {
      // ann asked a day ago and was accepted now; cid asked and was accepted an hour ago.
      await requests.ask('ann', 'bob');
      await q(
        `UPDATE user_follows SET "createdAt" = now() - interval '1 day' WHERE "followerUserId" = 'ann'`
      );
      await followerOf('cid', 'bob');
      await q(
        `UPDATE user_follows SET "acceptedAt" = now() - interval '1 hour' WHERE "followerUserId" = 'cid'`
      );
      await requests.accept('bob', 'ann');
      const mine = await requests.followers('bob', 50);
      expect(mine.map((r) => r.userId)).toEqual(['ann', 'cid']);
      const { rows } = await q(
        `SELECT "acceptedAt" FROM user_follows WHERE "followerUserId" = 'ann' AND "followedUserId" = 'bob'`
      );
      expect(mine[0].createdAt).toEqual(rows[0].acceptedAt);
    });

    it('removing a follower deletes the follow at once, tells nobody, and they may ask again', async () => {
      await followerOf('ann', 'bob');
      expect(await follows.getFollowedUserIdsForUser('ann')).toEqual(['bob']);
      pushed.length = 0;
      expect(await requests.removeFollower('bob', 'ann')).toEqual({ ok: true });
      expect(await statusOf('ann', 'bob')).toBeNull();
      // Every reader of a follow reads this row (WP-F1): with it gone, the Suivis arm stops here,
      // and the announce sweep and the live push are pinned in reader-spaces and lives specs.
      expect(await follows.getFollowedUserIdsForUser('ann')).toEqual([]);
      // ...and ann's cached Suivis page goes too, as on a block.
      expect(dropped).toEqual([`${POST_LIST_CACHE_PREFIX}*`]);
      expect(pushed).toEqual([]);
      await expect(requests.removeFollower('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
      expect((await requests.ask('ann', 'bob')).status).toBe('pending');
    });

    it('a pending request is refused, not removed; and nobody removes a follow that is not theirs', async () => {
      await requests.ask('ann', 'bob');
      await expect(requests.removeFollower('bob', 'ann')).rejects.toBeInstanceOf(NotFoundException);
      expect(await statusOf('ann', 'bob')).toBe('pending');
      await requests.accept('bob', 'ann');
      // ann is bob's follower, not the other way round: ann cannot "remove" bob.
      await expect(requests.removeFollower('ann', 'bob')).rejects.toBeInstanceOf(NotFoundException);
      expect(await statusOf('ann', 'bob')).toBe('accepted');
    });

    it('my sent requests are the unanswered ones I asked, and a withdraw takes one off the list', async () => {
      await requests.ask('ann', 'bob');
      await q(
        `UPDATE user_follows SET "createdAt" = now() - interval '1 hour' WHERE "followedUserId" = 'bob'`
      );
      await requests.ask('ann', 'cid');
      await followerOf('ann', 'dan'); // answered: not a request any more
      await requests.ask('eve', 'ann'); // asked OF ann: her inbox, not her sent list

      expect((await requests.outgoing('ann', 50)).map((r) => r.userId)).toEqual(['cid', 'bob']);
      await requests.leave('ann', 'cid');
      expect((await requests.outgoing('ann', 50)).map((r) => r.userId)).toEqual(['bob']);
    });
  });

  it(`an asker with ${FOLLOW_PENDING_MAX} unanswered requests is refused 409 FOLLOW_PENDING_LIMIT; an existing request still answers`, async () => {
    await q(
      `INSERT INTO user_follows (id, "followerUserId", "followedUserId", status)
       SELECT gen_random_uuid(), 'ann', 'p' || i, 'pending' FROM generate_series(1, $1) i`,
      [FOLLOW_PENDING_MAX]
    );
    const refusal = await refusalOf(requests.ask('ann', 'bob'));
    expect(refusal).toBeInstanceOf(ConflictException);
    expect(codeOf(refusal)).toBe(FOLLOW_CODES.pendingLimit);
    expect(await statusOf('ann', 'bob')).toBeNull();
    expect(pushed).toEqual([]);
    expect(await requests.ask('ann', 'p1')).toEqual({ ok: true, status: 'pending' });
    // One answered or withdrawn, and the asker may ask again.
    await requests.leave('ann', 'p1');
    expect(await requests.ask('ann', 'bob')).toEqual({ ok: true, status: 'pending' });

    takeLogged('warn', '[FOLLOW] ann refused: 100 requests already unanswered');
  });

  it(`an asker who told ${FOLLOW_ASKS_PER_DAY} new people today is refused 429 FOLLOW_DAILY_LIMIT, but may re-ask someone already told`, async () => {
    const tellMany = (age: string) =>
      q(
        `INSERT INTO user_follow_notices ("followerUserId", "followedUserId", kind, "createdAt")
         SELECT 'ann', 'n' || i, 'request', now() - $2::interval FROM generate_series(1, $1) i`,
        [FOLLOW_ASKS_PER_DAY, age]
      );
    await tellMany('1 hour');
    const refusal = await refusalOf(requests.ask('ann', 'bob'));
    expect(refusal).toBeInstanceOf(HttpException);
    expect((refusal as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(codeOf(refusal)).toBe(FOLLOW_CODES.dailyLimit);
    expect(await statusOf('ann', 'bob')).toBeNull();
    // Somebody already told costs no push, so the cap does not apply to them.
    await q(
      `INSERT INTO user_follow_notices ("followerUserId", "followedUserId", kind) VALUES ('ann', 'cid', 'request')`
    );
    expect(await requests.ask('ann', 'cid')).toEqual({ ok: true, status: 'pending' });
    expect(pushed).toEqual([]);
    // A day later the window has moved on.
    await q(`DELETE FROM user_follow_notices WHERE "followedUserId" LIKE 'n%'`);
    await tellMany('25 hours');
    expect(await requests.ask('ann', 'bob')).toEqual({ ok: true, status: 'pending' });
    expect(pushed.map((x) => x.to)).toEqual(['bob']);

    takeLogged('warn', '[FOLLOW] ann refused: 50 new people asked in a day');
  });

  describe('the caps hold under concurrency: one asker, many parallel asks to distinct people', () => {
    /** How many asks run at once - more than the pool's connections, so some wait for one. */
    const PARALLEL = 24;
    const strangers = Array.from({ length: PARALLEL }, (_, i) => `par${i}`);

    beforeAll(async () => {
      for (const id of strangers) {
        await q(`INSERT INTO users (id, "displayName") VALUES ($1, $1) ON CONFLICT DO NOTHING`, [
          id,
        ]);
      }
      // Each written request holds its transaction open a moment after its counts were taken, so
      // asks that are not serialised overlap every time instead of only when the scheduler says so.
      await q(`
        CREATE FUNCTION slow_ask() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(0.05); RETURN NEW; END $$;
        CREATE TRIGGER slow_ask AFTER INSERT ON user_follows
          FOR EACH ROW WHEN (NEW."followedUserId" LIKE 'par%') EXECUTE FUNCTION slow_ask();`);
    });

    afterAll(async () => {
      await q(`DROP TRIGGER slow_ask ON user_follows; DROP FUNCTION slow_ask()`);
    });

    /** Runs every ask at once and sorts the outcomes: written, or the refusal's code. */
    const askAll = async () => {
      const outcomes = await Promise.all(strangers.map((id) => refusalOf(requests.ask('ann', id))));
      return {
        written: outcomes.filter((o) => o === 'written').length,
        codes: [...new Set(outcomes.filter((o) => o !== 'written').map(codeOf))],
      };
    };

    it(`${FOLLOW_PENDING_MAX - 1} unanswered requests and ${PARALLEL} asks at once: exactly one is written`, async () => {
      await q(
        `INSERT INTO user_follows (id, "followerUserId", "followedUserId", status)
         SELECT gen_random_uuid(), 'ann', 'p' || i, 'pending' FROM generate_series(1, $1) i`,
        [FOLLOW_PENDING_MAX - 1]
      );
      const { written, codes } = await askAll();
      expect(written).toBe(1);
      expect(codes).toEqual([FOLLOW_CODES.pendingLimit]);
      const { rows } = await q(
        `SELECT count(*)::int AS n FROM user_follows WHERE "followerUserId" = 'ann' AND status = 'pending'`
      );
      expect(rows[0].n).toBe(FOLLOW_PENDING_MAX);
      expect(pushed).toHaveLength(1);

      takeLogged('warn', '[FOLLOW] ann refused: 100 requests already unanswered', 23);
    });

    it(`${FOLLOW_ASKS_PER_DAY - 1} people told today and ${PARALLEL} asks at once: exactly one more is told`, async () => {
      await q(
        `INSERT INTO user_follow_notices ("followerUserId", "followedUserId", kind, "createdAt")
         SELECT 'ann', 'n' || i, 'request', now() - interval '1 hour' FROM generate_series(1, $1) i`,
        [FOLLOW_ASKS_PER_DAY - 1]
      );
      const { written, codes } = await askAll();
      expect(written).toBe(1);
      expect(codes).toEqual([FOLLOW_CODES.dailyLimit]);
      const { rows } = await q(
        `SELECT count(*)::int AS n FROM user_follow_notices
          WHERE "followerUserId" = 'ann' AND kind = 'request' AND "createdAt" > now() - interval '1 day'`
      );
      expect(rows[0].n).toBe(FOLLOW_ASKS_PER_DAY);
      expect(pushed).toHaveLength(1);

      takeLogged('warn', '[FOLLOW] ann refused: 50 new people asked in a day', 23);
    });
  });

  it('a request hidden by a block does not count against the pending cap', async () => {
    await q(
      `INSERT INTO user_follows (id, "followerUserId", "followedUserId", status)
       SELECT gen_random_uuid(), 'ann', 'p' || i, 'pending' FROM generate_series(1, $1) i`,
      [FOLLOW_PENDING_MAX - 1]
    );
    await requests.ask('ann', 'cid');
    // The severing never ran: the row stays, but the asker no longer sees it, nor can withdraw it.
    await block('cid', 'ann');
    expect(await requests.ask('ann', 'bob')).toEqual({ ok: true, status: 'pending' });
  });

  it('a block that commits DURING the ask retracts the request it wrote, and nobody is told', async () => {
    // The block lands between the insert's check and its commit: a trigger writes it in the
    // insert's own transaction, which is the interleaving a concurrent block can produce.
    await q(`
      CREATE FUNCTION block_during_ask() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO user_blocks ("blockerId", "blockedId") VALUES (NEW."followedUserId", NEW."followerUserId");
        RETURN NEW;
      END $$;
      CREATE TRIGGER block_during_ask AFTER INSERT ON user_follows
        FOR EACH ROW WHEN (NEW."followerUserId" = 'eve') EXECUTE FUNCTION block_during_ask();`);
    try {
      const refusal = await refusalOf(requests.ask('eve', 'bob'));
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(codeOf(refusal)).toBe(FOLLOW_CODES.blocked);
      expect(await statusOf('eve', 'bob')).toBeNull();
      expect(pushed).toEqual([]);
      expect(await bellOf('bob')).toEqual([]);
      // Nobody was told, so the notice it claimed goes too: no daily cap charged, no push lost.
      const { rows } = await q(`SELECT 1 FROM user_follow_notices WHERE "followerUserId" = 'eve'`);
      expect(rows).toEqual([]);
    } finally {
      await q(`DROP TRIGGER block_during_ask ON user_follows; DROP FUNCTION block_during_ask()`);
    }

    takeLogged('warn', '[FOLLOW] eve -> bob: a block committed during the ask - request retracted');
  });

  describe('a claim stands only for a notice sent', () => {
    const noticesOf = async (asker: string) =>
      (
        await q(
          `SELECT "followedUserId" AS p FROM user_follow_notices WHERE "followerUserId" = $1`,
          [asker]
        )
      ).rows.map((r) => r.p as string);

    afterEach(() => jest.restoreAllMocks());

    it('a block landing just before the push releases the claim, and a later ask pushes', async () => {
      // The block commits after the ask's own re-read, before the notification's: the window
      // between them, forced by blocking as the notification's re-read starts.
      const query = ds.query.bind(ds);
      jest
        .spyOn(ds, 'query')
        .mockImplementation(async (sql: string, params?: Parameters<DataSource['query']>[1]) => {
          if (/^\s*SELECT NOT NOT EXISTS/.test(sql)) await block('bob', 'ann');
          return query(sql, params);
        });
      expect(await requests.ask('ann', 'bob')).toEqual({ ok: true, status: 'pending' });
      jest.restoreAllMocks();
      expect(pushed).toEqual([]);
      expect(await noticesOf('ann')).toEqual([]);
      // Lifted, withdrawn and asked again: bob is told, since he never was.
      await q(`DELETE FROM user_blocks`);
      await requests.leave('ann', 'bob');
      await requests.ask('ann', 'bob');
      expect(pushed.map((x) => x.to)).toEqual(['bob']);
      expect(await noticesOf('ann')).toEqual(['bob']);

      takeLogged(
        'warn',
        '[FOLLOW-REQ] follow_request to bob not sent: a block now stands between them'
      );
    });

    it('a notification that throws releases the claim, and a later ask pushes', async () => {
      jest
        .spyOn(PostNotificationsService.prototype, 'createNotification')
        .mockRejectedValueOnce(new Error('notification store down'));
      expect(await requests.ask('ann', 'bob')).toEqual({ ok: true, status: 'pending' });
      expect(pushed).toEqual([]);
      expect(await noticesOf('ann')).toEqual([]);
      await requests.leave('ann', 'bob');
      await requests.ask('ann', 'bob');
      expect(pushed.map((x) => x.to)).toEqual(['bob']);

      takeLogged('warn', '[FOLLOW-REQ] follow_request to bob not written: notification store down');
    });
  });

  it('an acceptance whose block landed after it is written tells nobody', async () => {
    await requests.ask('ann', 'bob');
    pushed.length = 0;
    // The acceptance's UPDATE ran before the block; the push path re-reads it before sending.
    await q(`
      CREATE FUNCTION block_after_accept() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO user_blocks ("blockerId", "blockedId") VALUES (NEW."followerUserId", NEW."followedUserId");
        RETURN NEW;
      END $$;
      CREATE TRIGGER block_after_accept AFTER UPDATE ON user_follows
        FOR EACH ROW EXECUTE FUNCTION block_after_accept();`);
    try {
      expect(await requests.accept('bob', 'ann')).toEqual({ ok: true });
      expect(pushed).toEqual([]);
      expect(await bellOf('ann')).toEqual([]);
    } finally {
      await q(
        `DROP TRIGGER block_after_accept ON user_follows; DROP FUNCTION block_after_accept()`
      );
    }

    takeLogged(
      'warn',
      '[FOLLOW-REQ] follow_accepted to ann not sent: a block now stands between them'
    );
  });

  describe('the three lists page by cursor, never by offset', () => {
    /**
     * Writes `n` rows naming `owner` - as the person asked (`inbox`, `followers`) or the asker
     * (`sent`). HALF share ONE instant, so the row id alone orders them; the other half are a
     * microsecond apart, finer than a JS `Date` can carry - both are what a cursor must survive.
     */
    const seed = (n: number, owner: string, as: 'inbox' | 'followers' | 'sent') =>
      q(
        `INSERT INTO user_follows (id, "followerUserId", "followedUserId", "createdAt", status, "acceptedAt")
           SELECT gen_random_uuid(),
                  CASE WHEN $3 = 'sent' THEN $2 ELSE 'fan-' || g END,
                  CASE WHEN $3 = 'sent' THEN 'star-' || g ELSE $2 END,
                  CASE WHEN g % 2 = 0 THEN timestamp '2026-10-01 12:00:00'
                       ELSE timestamp '2026-10-01 12:00:00' + g * interval '1 microsecond' END,
                  CASE WHEN $3 = 'followers' THEN 'accepted' ELSE 'pending' END,
                  CASE WHEN $3 = 'followers'
                       THEN timestamptz '2026-10-02 12:00:00+00' + (g % 3) * interval '1 microsecond'
                       END
             FROM generate_series(1, $1::int) g`,
        [n, owner, as]
      );

    /** Reads a whole list, 100 at a time, the way the client does. */
    const readAll = async (
      read: (after?: string) => Promise<{ userId: string; cursor: string }[]>
    ): Promise<{ ids: string[]; pages: number }> => {
      const ids: string[] = [];
      let after: string | undefined;
      let pages = 0;
      for (;;) {
        const page = await read(after);
        pages++;
        ids.push(...page.map((r) => r.userId));
        if (page.length < FOLLOW_PAGE_MAX) return { ids, pages };
        after = page[page.length - 1].cursor;
      }
    };

    it.each(['inbox', 'followers', 'sent'] as const)(
      'a list of 250 (%s) is reachable whole: three pages, every person once, none skipped',
      async (list) => {
        await seed(250, 'bob', list);
        const read =
          list === 'inbox'
            ? (after?: string) => requests.incoming('bob', FOLLOW_PAGE_MAX, after)
            : list === 'followers'
              ? (after?: string) => requests.followers('bob', FOLLOW_PAGE_MAX, after)
              : (after?: string) => requests.outgoing('bob', FOLLOW_PAGE_MAX, after);
        const { ids, pages } = await readAll(read);
        expect(pages).toBe(3);
        expect(ids).toHaveLength(250);
        expect(new Set(ids).size).toBe(250);
      }
    );

    it('a row removed or added while the list is read shifts nothing: no one skipped, no one twice', async () => {
      await seed(250, 'bob', 'followers');
      const first = await requests.followers('bob', FOLLOW_PAGE_MAX);
      // Between two pages: bob removes someone from the page he has, and someone new is accepted.
      await requests.removeFollower('bob', first[0].userId);
      await q(
        `INSERT INTO user_follows (id, "followerUserId", "followedUserId", status, "acceptedAt")
           VALUES (gen_random_uuid(), 'newcomer', 'bob', 'accepted', now())`
      );
      const rest = await readAll((after) =>
        requests.followers('bob', FOLLOW_PAGE_MAX, after ?? first[first.length - 1].cursor)
      );
      const seen = [...first.map((r) => r.userId), ...rest.ids];
      // The 250 seeded, each once; the newcomer sorts BEFORE the cursor, so it is on a re-read.
      expect(new Set(seen).size).toBe(250);
      expect(seen).toHaveLength(250);
    });

    it('a cursor this server did not write is a 400 FOLLOW_CURSOR_INVALID, before any query', async () => {
      for (const bad of [
        'not-base64-json',
        Buffer.from(JSON.stringify(['yesterday', 'x'])).toString('base64url'),
        Buffer.from(
          JSON.stringify(["2026-10-01 12:00:00'; --", '00000000-0000-4000-8000-000000000000'])
        ).toString('base64url'),
      ]) {
        const refused = await refusalOf(requests.followers('bob', 10, bad));
        expect(refused).toBeInstanceOf(HttpException);
        expect((refused as HttpException).getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect((refused as HttpException).getResponse()).toMatchObject({
          code: FOLLOW_CURSOR_INVALID,
        });
      }
    });
  });

  it('an UNFOLLOW of an accepted follow drops the cached feed pages; a withdrawn request does not', async () => {
    await requests.ask('ann', 'bob');
    await requests.leave('ann', 'bob');
    expect(dropped).toEqual([]);
    await requests.ask('ann', 'bob');
    await requests.accept('bob', 'ann');
    await requests.leave('ann', 'bob');
    expect(dropped).toEqual([`${POST_LIST_CACHE_PREFIX}*`]);
  });

  it("an ACCEPTANCE drops the new follower's own feed pages, and nobody else's: the follow exists from that write", async () => {
    await requests.ask('ann', 'bob');
    expect(droppedFor).toEqual([]);
    await requests.accept('bob', 'ann');
    expect(droppedFor).toEqual([`${POST_LIST_GENERATION_KEY}:ann`]);
    expect(dropped).toEqual([]);
  });

  describe('withdraw: only a request nobody answered (engagement WP-2)', () => {
    it('removes a pending request and its bell row, and answers ok', async () => {
      await requests.ask('ann', 'bob');
      expect(await requests.withdraw('ann', 'bob')).toEqual({ ok: true });
      expect(await statusOf('ann', 'bob')).toBeNull();
      expect(await bellOf('bob')).toEqual([]);
    });

    it('NEVER removes an accepted follow: a 409 FOLLOW_REQUEST_ANSWERED, the row stays', async () => {
      await requests.ask('ann', 'bob');
      await requests.accept('bob', 'ann');
      const err = await refusalOf(requests.withdraw('ann', 'bob'));
      expect(codeOf(err)).toBe('FOLLOW_REQUEST_ANSWERED');
      expect((err as { getStatus: () => number }).getStatus()).toBe(409);
      expect(await statusOf('ann', 'bob')).toBe('accepted');
    });

    it('a request the person refused, or none at all, is a 404 FOLLOW_REQUEST_NOT_FOUND', async () => {
      await requests.ask('ann', 'bob');
      await requests.refuse('bob', 'ann');
      for (const to of ['bob', 'cid']) {
        const err = await refusalOf(requests.withdraw('ann', to));
        expect(codeOf(err)).toBe('FOLLOW_REQUEST_NOT_FOUND');
        expect((err as { getStatus: () => number }).getStatus()).toBe(404);
      }
    });

    it('leaves another asker request to the same person untouched', async () => {
      await requests.ask('ann', 'bob');
      await requests.ask('cid', 'bob');
      await requests.withdraw('ann', 'bob');
      expect(await statusOf('cid', 'bob')).toBe('pending');
    });
  });

  describe('userFollowStatuses: the chips of a whole page in ONE query (engagement WP-2)', () => {
    it('answers the caller own standing per id: accepted, pending, and nothing for the rest', async () => {
      await requests.ask('ann', 'bob');
      await requests.ask('ann', 'cid');
      await requests.accept('cid', 'ann');
      expect(await follows.userFollowStatuses('ann', ['bob', 'cid', 'dan', 'zed'])).toEqual({
        bob: 'pending',
        cid: 'accepted',
      });
    });

    it('is one SQL statement however many ids, and a repeated id counts once', async () => {
      const seen: string[] = [];
      const repo = ds.getRepository(UserFollow);
      const spy = jest.spyOn(repo, 'query').mockImplementation(((sql: string, p?: unknown[]) => {
        seen.push(sql);
        return ds.query(sql, p);
      }) as never);
      const svc = new FollowsService({} as never, repo, {} as never, {} as never);
      await svc.userFollowStatuses('ann', ['bob', 'bob', 'cid', 'dan', 'eve']);
      spy.mockRestore();
      expect(seen).toHaveLength(1);
    });

    it('reveals only the caller side: another account follow of the caller is invisible', async () => {
      await requests.ask('bob', 'ann');
      expect(await follows.userFollowStatuses('ann', ['bob'])).toEqual({});
    });

    it('a private account the caller never asked is none, whatever its own follows', async () => {
      await requests.ask('dan', 'eve');
      expect(await follows.userFollowStatuses('ann', ['dan', 'eve'])).toEqual({});
    });

    it('a block, in either direction, severs both follows - so it reads as the same none as follow-status', async () => {
      const internal = severing();
      await requests.ask('ann', 'bob');
      await requests.accept('bob', 'ann');
      await requests.ask('ann', 'cid');
      await requests.ask('ann', 'dan');
      await requests.accept('dan', 'ann');
      expect(await follows.userFollowStatuses('ann', ['bob', 'cid', 'dan'])).toEqual({
        bob: 'accepted',
        cid: 'pending',
        dan: 'accepted',
      });
      await internal.severFollowsBetween('ann', 'bob', IT_SECRET);
      await block('dan', 'ann');
      await internal.severFollowsBetween('dan', 'ann', IT_SECRET);
      expect(await follows.userFollowStatuses('ann', ['bob', 'cid', 'dan'])).toEqual({
        cid: 'pending',
      });
    });

    it('agrees with the single follow-status read for every id', async () => {
      await requests.ask('ann', 'bob');
      await requests.ask('ann', 'cid');
      await requests.accept('cid', 'ann');
      const ids = ['bob', 'cid', 'dan'];
      const batch = await follows.userFollowStatuses('ann', ids);
      for (const id of ids) {
        expect(batch[id] ?? null).toBe(await follows.userFollowStatus('ann', id));
      }
    });
  });
});
