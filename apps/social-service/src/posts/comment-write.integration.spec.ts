/**
 * NO COMMENT WRITE IS LOST TO ANOTHER (lead's review of #2999), against a REAL PostgreSQL.
 *
 * `posts.comments` is one jsonb array, so every comment write is a read-modify-write of it. Two
 * writers that each read the array and each store their copy lose one write: an add racing a
 * moderation delete brought the removed comment back, or dropped the new reply. `writeComments`
 * (`comment-write.ts`) serialises them on the post row's lock; this proves it with the SHIPPED
 * services racing for real.
 *
 * DETERMINISTIC, NO CLOCK: a third connection holds the row lock first, the two writers are started
 * and seen QUEUED on it (`pg_stat_activity.wait_event_type = 'Lock'`), then the lock is let go. Both
 * orders a scheduler could pick are covered, since both writers wait on the same lock.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`; everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException, GoneException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { ModerationService } from '../moderation/moderation.service';
import { Post } from './entities/post.entity';
import { PostInteractionsService } from './post-interactions.service';
import { PostsService } from './posts.service';
import { claimUnclaimedComments } from './comment-client-id';
import { ReelRetentionScheduler } from './reel-retention.scheduler';
import {
  CANDIDATE_POSTS_SQL,
  ERASURE_CLAIM_STATEMENTS,
  ERASURE_POST_LOCK_SQL,
  ERASURE_ROW_STATEMENTS,
  WRITE_SCRUBBED_POST_SQL,
  eraseSocialRows,
  type ErasureDb,
} from '../internal/account-erasure';
import { enterEdit, markEditApplied, retireEdit } from './queued-edit';
import type { CommentViewer, StoredComment } from './comment-identity';
import { ACTIVITY_DUMP_SQL, untilWaiting } from '../common/lock-wait.it-fixture';
import { hiddenCommentTextWithheldSql } from './post-notifications.service';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { createNotificationPreferenceTable } from './post-notifications.it-schema';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const MIGRATION_199 = readFileSync(
  join(__dirname, '..', 'migrations', '199_queued_write_ids.sql'),
  'utf8'
);
/** Who deletes in these races: a BDE moderator (the journal names the actor). */
// A platform admin: this spec is about the lock, not about which place acted (the notice of the
// delete names `platform` without a lookup).
const MODERATOR = { userId: 'moderator', isGlobalAdmin: true };

maybe('comment writes against PostgreSQL: none is lost to another', () => {
  const schema = `cwrite_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  let ds: DataSource;
  let interactions: PostInteractionsService;
  let moderation: ModerationService;
  let notifyPostActivity: jest.Mock;
  /** The standing `viewerFor` answers: the comment rights themselves are proven in `comment-identity.spec.ts`. */
  let standing: Partial<CommentViewer> = {};

  const stored = async (postId: string) =>
    (await client.query(`SELECT comments FROM posts WHERE id = $1`, [postId])).rows[0]
      .comments as StoredComment[];

  /**
   * Waits, by asking PostgreSQL and never a clock, until `n` sessions of THIS suite's pool (its
   * `application_name`; the suites share one database) are queued on a lock.
   */
  const queuedOnLock = (n: number) =>
    untilWaiting({
      what: `the ${n} writer(s) on the post's lock`,
      atLeast: n,
      waiting: async () => {
        const { rows } = await client.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE application_name = $1 AND wait_event_type = 'Lock'`,
          [schema]
        );
        return rows[0].n as number;
      },
      dump: async () => (await client.query(ACTIVITY_DUMP_SQL)).rows,
    });

  /** Runs `start` while another connection holds post `postId`'s row lock; lets go once all queued. */
  const raceUnderHeldLock = async <T>(postId: string, writers: (() => Promise<T>)[]) => {
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    try {
      await holder.query(`SET search_path TO ${schema}`);
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM posts WHERE id = $1 FOR UPDATE`, [postId]);
      const running: Promise<T>[] = [];
      for (const [i, writer] of writers.entries()) {
        running.push(writer());
        await queuedOnLock(i + 1);
      }
      await holder.query('COMMIT');
      return await Promise.all(running);
    } finally {
      await holder.end();
    }
  };

  const seed = async (postId: string, comments: StoredComment[]) => {
    await client.query(
      `INSERT INTO posts (id, "authorId", markdown, comments) VALUES ($1, 'author', '', $2)`,
      [postId, JSON.stringify(comments)]
    );
  };

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Post, ContentReport],
      synchronize: true,
      // Named after the suite's schema: a lock wait is looked for among THIS suite's sessions.
      extra: { options: `-c search_path=${schema},public`, application_name: schema, max: 6 },
    });
    await ds.initialize();
    await client.query(`
      CREATE TABLE ${schema}.users (id varchar PRIMARY KEY, "displayName" varchar,
        "firstName" varchar, "lastName" varchar);
      CREATE TABLE ${schema}.lives (id uuid PRIMARY KEY, "broadcasterId" varchar);
      CREATE TABLE ${schema}.post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
        "recipientId" varchar, type varchar NOT NULL DEFAULT '', "actorId" varchar,
        "actorName" varchar, meta jsonb, "commentId" varchar(255), text varchar NOT NULL);
    `);
    // The claim tables of queued comments and edits: the SHIPPED migration, so the DDL is proven too.
    await client.query(MIGRATION_199);
    // A moderation delete journals itself in its transaction (migration 195).
    await createModerationJournal(ds);
    notifyPostActivity = jest.fn(() => Promise.resolve());
    await createNotificationPreferenceTable((sql) => ds.query(sql));
    const notifications = {
      createNotification: jest.fn(() => Promise.resolve()),
      renderMentionsForPush: jest.fn((t: string) => Promise.resolve(t)),
      resolveActorName: jest.fn(() => Promise.resolve('Name')),
      resolveMentionedUserIds: jest.fn(() => [] as string[]),
      mentionRecipientsOf: jest.fn(() => Promise.resolve([] as string[])),
      // The daily cap, proven in `engagement-push-cap.integration.spec.ts`: open here.
      withinPushBudget: jest.fn((_type: string, ids: string[]) => Promise.resolve(ids)),
      // The author's door, proven in `entity-author-door.integration.spec.ts`: open here.
      postAuthorIsTold: jest.fn(() => Promise.resolve(true)),
      // The author's activity row: its own spec proves it, a no-op here.
      notifyPostActivity,
    };
    interactions = new PostInteractionsService(
      ds.getRepository(Post),
      notifications as never,
      { notifyContent: jest.fn(() => Promise.resolve()) } as never,
      {
        release: jest.fn(() => Promise.resolve()),
        deleteWithdrawnMedia: jest.fn(() =>
          Promise.resolve({ deleted: 0, absent: 0, cited: 0, refused: 0, notTaken: [] })
        ),
      } as never,
      {
        serve: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
        viewerFor: jest.fn(() =>
          Promise.resolve({
            viewerId: 'author',
            isGlobalAdmin: false,
            isModerator: false,
            managedAssociationIds: new Set<string>(),
            moderatedAssociationIds: new Set<string>(),
            moderatedInstitutionIds: new Set<string>(),
            ...standing,
          })
        ),
      } as never
    );
    // The trend's evaluation after a comment reads tables this schema does not build; it is proven
    // in `campus-trend.integration.spec.ts`.
    jest
      .spyOn(interactions as unknown as { evaluateTrend(id: string): void }, 'evaluateTrend')
      .mockImplementation(() => undefined);
    moderation = new ModerationService(ds.getRepository(ContentReport), {} as never, {} as never);
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('an add racing a moderation delete: the removed comment stays gone, the new comment stays', async () => {
    const postId = '40000000-0000-4000-8000-000000000001';
    await seed(postId, [
      { id: 'c1', userId: 'u1', text: 'moderated', parentId: null },
      { id: 'r1', userId: 'u2', text: 'reply', parentId: 'c1' },
      { id: 'keep', userId: 'u3', text: 'other thread', parentId: null },
    ]);
    // The add is a reply to a comment the delete leaves alone, the delete takes c1's thread.
    const [added] = await raceUnderHeldLock<unknown>(postId, [
      () => interactions.addComment(postId, { userId: 'u4', text: 'new', parentId: 'keep' }),
      () => moderation.deleteCommentById('c1', () => true, MODERATOR),
    ]);
    const after = await stored(postId);
    const newId = (added as { comment: { id: string } }).comment.id;
    expect(after.map((c) => c.id)).toEqual(['keep', newId]);
  });

  it('the other order: the delete queued first, the add after - same answer', async () => {
    const postId = '40000000-0000-4000-8000-000000000002';
    await seed(postId, [
      { id: 'c1', userId: 'u1', text: 'moderated', parentId: null },
      { id: 'keep', userId: 'u3', text: 'other thread', parentId: null },
    ]);
    const [, added] = await raceUnderHeldLock<unknown>(postId, [
      () => moderation.deleteCommentById('c1', () => true, MODERATOR),
      () => interactions.addComment(postId, { userId: 'u4', text: 'new', parentId: 'keep' }),
    ]);
    const newId = (added as { comment: { id: string } }).comment.id;
    expect((await stored(postId)).map((c) => c.id)).toEqual(['keep', newId]);
  });

  it('a reply to the comment being deleted is refused or taken - never left an orphan', async () => {
    const postId = '40000000-0000-4000-8000-000000000003';
    await seed(postId, [{ id: 'c1', userId: 'u1', text: 'moderated', parentId: null }]);
    const outcomes = await raceUnderHeldLock<unknown>(postId, [
      () => moderation.deleteCommentById('c1', () => true, MODERATOR),
      () =>
        interactions
          .addComment(postId, { userId: 'u4', text: 'late reply', parentId: 'c1' })
          .catch((e: unknown) => e),
    ]);
    // Whichever the lock let in first: the delete first, and the reply finds no parent (404) and
    // writes nothing; the reply first, and the delete meets it and takes it with the thread.
    const reply = outcomes[1] as { status?: number; comment?: unknown };
    expect(reply.comment !== undefined || reply.status === 404).toBe(true);
    expect(await stored(postId)).toEqual([]);
  });

  it('a hide racing a reply under the held lock: the mark and the reply both stay, in either order', async () => {
    standing = { isPostPublisher: true };
    for (const [n, order] of [
      ['08', 'hide first'],
      ['09', 'reply first'],
    ] as const) {
      const postId = `40000000-0000-4000-8000-0000000000${n}`;
      await seed(postId, [{ id: 'c1', userId: 'u1', text: 'out of place', parentId: null }]);
      const hide = () => interactions.hideComment(postId, 'c1', 'author');
      const reply = () =>
        interactions.addComment(postId, { userId: 'u4', text: 'a reply', parentId: 'c1' });
      await raceUnderHeldLock<unknown>(
        postId,
        order === 'hide first' ? [hide, reply] : [reply, hide]
      );
      const after = await stored(postId);
      expect(after).toHaveLength(2);
      const c1 = after.find((c) => c.id === 'c1')!;
      expect(c1.hidden).toEqual({ by: 'author', at: expect.any(String) });
      // Never a delete: the words and the writer are still stored, to be restored.
      expect(c1.text).toBe('out of place');
      expect(c1.userId).toBe('u1');
      expect(after.some((c) => c.parentId === 'c1')).toBe(true);
    }
  });

  it('a restore clears the mark and keeps the rest; a repeat of either direction changes nothing', async () => {
    standing = { isPostPublisher: true };
    const postId = '40000000-0000-4000-8000-000000000010';
    await seed(postId, [{ id: 'c1', userId: 'u1', text: 'words', likes: ['x'], parentId: null }]);
    await interactions.hideComment(postId, 'c1', 'author');
    const hiddenAt = (await stored(postId))[0].hidden;
    await interactions.hideComment(postId, 'c1', 'author');
    expect((await stored(postId))[0].hidden).toEqual(hiddenAt);
    await interactions.restoreComment(postId, 'c1', 'author');
    expect((await stored(postId))[0]).toEqual({
      id: 'c1',
      userId: 'u1',
      text: 'words',
      likes: ['x'],
      parentId: null,
    });
    await interactions.restoreComment(postId, 'c1', 'author');
  });

  it('a reader who publishes nothing, and is no moderator, can neither hide nor restore; nothing is written', async () => {
    standing = {};
    const postId = '40000000-0000-4000-8000-000000000011';
    await seed(postId, [
      { id: 'c1', userId: 'u1', text: 'a', parentId: null },
      { id: 'c2', userId: 'u1', text: 'b', parentId: null, hidden: { by: 'author', at: 'x' } },
    ]);
    await expect(interactions.hideComment(postId, 'c1', 'reader')).rejects.toMatchObject({
      response: { code: 'COMMENT_HIDE_FORBIDDEN' },
    });
    await expect(interactions.restoreComment(postId, 'c2', 'reader')).rejects.toMatchObject({
      response: { code: 'COMMENT_RESTORE_FORBIDDEN' },
    });
    takeLogged('warn', /^\[PERM\] comment hide refused user=reader /);
    takeLogged('warn', /^\[PERM\] comment restore refused user=reader /);
    const after = await stored(postId);
    expect(after[0]).not.toHaveProperty('hidden');
    expect(after[1].hidden).toEqual({ by: 'author', at: 'x' });
  });

  /** The private half of `createReport` that files a comment's report and applies the auto-hide. */
  const fileCommentReport = (reporter: string, commentId: string, postId: string) =>
    (
      moderation as unknown as {
        fileCommentReport(d: object, u: string | null, p: string): Promise<unknown>;
      }
    ).fileCommentReport(
      { reporterId: reporter, contentType: 'comment', contentId: commentId, reason: 'spam' },
      'u1',
      postId
    );

  it('the fifth pending report hides the comment in the same transaction; fewer leave it, and a hide already there is kept', async () => {
    const postId = '40000000-0000-4000-8000-000000000012';
    await seed(postId, [
      { id: 'cm', userId: 'u1', text: 'reported', parentId: null },
      { id: 'other', userId: 'u1', text: 'untouched', parentId: null },
    ]);
    for (const r of ['r1', 'r2', 'r3', 'r4']) await fileCommentReport(r, 'cm', postId);
    expect((await stored(postId))[0]).not.toHaveProperty('hidden');
    await fileCommentReport('r5', 'cm', postId);
    const after = await stored(postId);
    expect(after[0].hidden).toEqual({ by: 'reports', at: expect.any(String) });
    expect(after[0].text).toBe('reported');
    // Another comment of the same post is untouched.
    expect(after[1]).not.toHaveProperty('hidden');
    const at = after[0].hidden!.at;
    await fileCommentReport('r6', 'cm', postId);
    expect((await stored(postId))[0].hidden!.at).toBe(at);
    // The reports are all kept for review.
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM content_reports WHERE "contentId" = 'cm' AND status = 'pending'`
    );
    expect(rows[0].n).toBe(6);
  });

  it('two reports racing at three pending: the fifth is counted under the post lock, so the comment is hidden', async () => {
    const postId = '40000000-0000-4000-8000-000000000014';
    await seed(postId, [{ id: 'cr', userId: 'u1', text: 'reported', parentId: null }]);
    for (const r of ['b1', 'b2', 'b3']) await fileCommentReport(r, 'cr', postId);
    // Both reporters are queued on the post's lock before either runs: whichever goes second counts
    // the first's report, whatever order the scheduler picks.
    await raceUnderHeldLock(postId, [
      () => fileCommentReport('b4', 'cr', postId),
      () => fileCommentReport('b5', 'cr', postId),
    ]);
    expect((await stored(postId))[0].hidden).toEqual({ by: 'reports', at: expect.any(String) });
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM content_reports WHERE "contentId" = 'cr' AND status = 'pending'`
    );
    expect(rows[0].n).toBe(5);
  });

  it('the publisher hides, then the fifth report arrives: the hide is kept as the publisher own', async () => {
    standing = { isPostPublisher: true };
    const postId = '40000000-0000-4000-8000-000000000015';
    await seed(postId, [{ id: 'ch', userId: 'u1', text: 'reported', parentId: null }]);
    await interactions.hideComment(postId, 'ch', 'author');
    for (const r of ['d1', 'd2', 'd3', 'd4', 'd5']) await fileCommentReport(r, 'ch', postId);
    expect((await stored(postId))[0].hidden).toEqual({ by: 'author', at: expect.any(String) });
    // Restoring it is then the publisher's own, since its hide is the one standing.
    await interactions.restoreComment(postId, 'ch', 'author');
    expect((await stored(postId))[0]).not.toHaveProperty('hidden');
    standing = {};
  });

  it('an auto-hide is restored by a moderator, never by the publisher; a refused caller is told 403 whatever the state', async () => {
    const postId = '40000000-0000-4000-8000-000000000016';
    await seed(postId, [{ id: 'ca', userId: 'u1', text: 'reported', parentId: null }]);
    for (const r of ['e1', 'e2', 'e3', 'e4', 'e5']) await fileCommentReport(r, 'ca', postId);
    standing = { isPostPublisher: true };
    await expect(interactions.restoreComment(postId, 'ca', 'author')).rejects.toMatchObject({
      response: { code: 'COMMENT_RESTORE_FORBIDDEN' },
    });
    takeLogged('warn', /^\[PERM\] comment restore refused user=author /);
    expect((await stored(postId))[0].hidden?.by).toBe('reports');
    // A reader who may not hide is refused even on a comment that is already hidden (no state oracle).
    standing = {};
    await expect(interactions.hideComment(postId, 'ca', 'reader')).rejects.toMatchObject({
      response: { code: 'COMMENT_HIDE_FORBIDDEN' },
    });
    takeLogged('warn', /^\[PERM\] comment hide refused user=reader /);
    standing = { isModerator: true, isGlobalAdmin: true };
    await interactions.restoreComment(postId, 'ca', 'admin');
    expect((await stored(postId))[0]).not.toHaveProperty('hidden');
    standing = {};
  });

  it('the bell keeps no preview of a hidden comment, and gets it back on a restore (read-time)', async () => {
    const postId = '40000000-0000-4000-8000-000000000017';
    await seed(postId, [
      { id: 'cb1', userId: 'u1', text: 'words', parentId: null, hidden: { by: 'author', at: 'x' } },
      { id: 'cb2', userId: 'u1', text: 'plain', parentId: null },
    ]);
    const row = async (commentId: string | null) =>
      (
        await client.query(
          `INSERT INTO post_notifications ("postId", "commentId", text) VALUES ($1, $2, 'preview') RETURNING id`,
          [postId, commentId]
        )
      ).rows[0].id as number;
    const hiddenRow = await row('cb1');
    const plainRow = await row('cb2');
    const postRow = await row(null);
    const withheld = async () =>
      (
        await client.query(
          `SELECT n.id FROM post_notifications n WHERE n."postId" = $1 AND ${hiddenCommentTextWithheldSql('n')}`,
          [postId]
        )
      ).rows.map((r) => r.id as number);
    expect(await withheld()).toEqual([hiddenRow]);
    expect(await withheld()).not.toContain(plainRow);
    expect(await withheld()).not.toContain(postRow);
    await client.query(`UPDATE posts SET comments = (comments #- '{0,hidden}') WHERE id = $1`, [
      postId,
    ]);
    expect(await withheld()).toEqual([]);
  });

  it('a duplicate report is the typed 409 and never pushes the count over the threshold', async () => {
    const postId = '40000000-0000-4000-8000-000000000013';
    await seed(postId, [{ id: 'cd', userId: 'u1', text: 'reported', parentId: null }]);
    for (const r of ['a1', 'a2', 'a3', 'a4']) await fileCommentReport(r, 'cd', postId);
    await expect(fileCommentReport('a1', 'cd', postId)).rejects.toMatchObject({
      response: { code: 'ALREADY_REPORTED' },
    });
    expect((await stored(postId))[0]).not.toHaveProperty('hidden');
  });

  it('two likes on the same comment both count', async () => {
    const postId = '40000000-0000-4000-8000-000000000004';
    await seed(postId, [{ id: 'c1', userId: 'u1', text: 'liked', parentId: null, likes: [] }]);
    await raceUnderHeldLock(postId, [
      () => interactions.likeComment(postId, 'c1', 'a'),
      () => interactions.likeComment(postId, 'c1', 'b'),
    ]);
    expect(((await stored(postId))[0].likes as string[]).sort()).toEqual(['a', 'b']);
  });

  it('a save of a post loaded before a comment landed does not write the stale array back', async () => {
    // Every other writer of the row (a reaction, an edit of the post, a hide) saves the entity it
    // loaded; `comments` is `update: false`, so that save cannot undo a comment written meanwhile.
    const postId = '40000000-0000-4000-8000-000000000005';
    await seed(postId, []);
    const repo = ds.getRepository(Post);
    const stale = (await repo.findOne({ where: { id: postId } }))!;
    await interactions.addComment(postId, { userId: 'u4', text: 'landed meanwhile' });
    stale.reactions = { u9: 'like' };
    await repo.save(stale);
    expect((await stored(postId)).map((c) => c.text)).toEqual(['landed meanwhile']);
    const row = (await client.query(`SELECT reactions FROM posts WHERE id = $1`, [postId])).rows[0];
    expect(row.reactions).toEqual({ u9: 'like' });
  });

  it('a post not published yet takes no comment, its own author included; a published one does', async () => {
    const postId = '40000000-0000-4000-8000-000000000006';
    await seed(postId, []);
    await client.query(`UPDATE posts SET "scheduledAt" = now() + interval '1 day' WHERE id = $1`, [
      postId,
    ]);
    await expect(
      interactions.addComment(postId, { userId: 'author', text: 'early' })
    ).rejects.toMatchObject({ response: { code: 'COMMENT_POST_NOT_PUBLISHED' } });
    await expect(
      interactions.addComment(postId, { userId: 'u5', text: 'early' })
    ).rejects.toMatchObject({ response: { code: 'COMMENT_POST_NOT_PUBLISHED' } });
    expect(await stored(postId)).toEqual([]);
    await client.query(
      `UPDATE posts SET "scheduledAt" = now() - interval '1 minute' WHERE id = $1`,
      [postId]
    );
    await interactions.addComment(postId, { userId: 'u5', text: 'on time' });
    expect((await stored(postId)).map((c) => c.text)).toEqual(['on time']);
  });

  it('a reschedule committed while an add waits on the row lock refuses the add', async () => {
    const postId = '40000000-0000-4000-8000-000000000007';
    await seed(postId, []);
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    try {
      await holder.query(`SET search_path TO ${schema}`);
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM posts WHERE id = $1 FOR UPDATE`, [postId]);
      // The add is queued on the lock, then the post is rescheduled into the future and committed.
      const add = interactions.addComment(postId, { userId: 'u5', text: 'too late' });
      const settled = add.then(
        () => 'added',
        (e: { response?: { code?: string } }) => e.response?.code
      );
      await queuedOnLock(1);
      await holder.query(
        `UPDATE posts SET "scheduledAt" = now() + interval '1 day' WHERE id = $1`,
        [postId]
      );
      await holder.query('COMMIT');
      expect(await settled).toBe('COMMENT_POST_NOT_PUBLISHED');
    } finally {
      await holder.end();
    }
    expect(await stored(postId)).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------
  // THE ID A QUEUED COMMENT OR EDIT IS SENT UNDER (migration 199, review of #4484).
  // ---------------------------------------------------------------------------------------------
  const CID = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c6d';

  /** The `deletedAt` of a comment's claim, `null` for a live claim, `undefined` for none. */
  const claimOf = async (id: string) =>
    (
      await client.query(
        `SELECT "postId", "userId", "deletedAt" FROM comment_client_ids WHERE id = $1`,
        [id]
      )
    ).rows[0] as { postId: string; userId: string | null; deletedAt: Date | null } | undefined;

  /** Lets the fire-and-forget notice of a landed comment run, by yielding to the loop, never a clock. */
  const settleNotices = async () => {
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  /** A withdraw and an add of one id raced on the post's lock: the first, then the second, as queued. */
  const raceWithdrawAndAdd = async (n: string, order: 'add first' | 'withdraw first') => {
    standing = { viewerId: 'u1' };
    const postId = `40000000-0000-4000-8000-0000000000${n}`;
    const id = `0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c${n}`;
    await seed(postId, []);
    const add = () =>
      interactions
        .addComment(postId, { userId: 'u1', text: 'queued', id })
        .catch((e: unknown) => e);
    const withdraw = () => interactions.withdrawComment(postId, id, 'u1');
    const [first, second] = await raceUnderHeldLock<unknown>(
      postId,
      order === 'add first' ? [add, withdraw] : [withdraw, add]
    );
    return { postId, id, first, second };
  };

  it('S4: a withdraw racing an add of the same id, the add queued first: the comment lands, is deleted, and its id stays retired', async () => {
    const { postId, id, first, second } = await raceWithdrawAndAdd('20', 'add first');
    expect((first as { comment: { id?: string } }).comment.id).toBe(id);
    expect(second).toEqual({ ok: true, deleted: true });
    expect(await stored(postId)).toEqual([]);
    expect((await claimOf(id))?.deletedAt).toBeInstanceOf(Date);
  });

  it('S4: a withdraw racing an add of the same id, the withdraw queued first: the add is a 410 and nothing lands', async () => {
    const { postId, id, first, second } = await raceWithdrawAndAdd('21', 'withdraw first');
    expect(first).toEqual({ ok: true, deleted: false });
    expect(second).toBeInstanceOf(GoneException);
    expect(await stored(postId)).toEqual([]);
    expect((await claimOf(id))?.deletedAt).toBeInstanceOf(Date);
  });

  it('S4: two concurrent adds of one id make ONE comment and tell the post author ONCE', async () => {
    const postId = '40000000-0000-4000-8000-000000000022';
    const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c22';
    await seed(postId, []);
    notifyPostActivity.mockClear();
    const send = () => interactions.addComment(postId, { userId: 'u1', text: 'twice', id });
    const outcomes = await raceUnderHeldLock<{ comment: Record<string, unknown> }>(postId, [
      send,
      send,
    ]);
    expect(outcomes.map((o) => o.comment.id)).toEqual([id, id]);
    expect((await stored(postId)).map((c) => c.id)).toEqual([id]);
    await settleNotices();
    expect(notifyPostActivity).toHaveBeenCalledTimes(1);
  });

  it('M1: one id sent for two posts at once is ONE claim - the second is a 409 and writes nothing', async () => {
    const a = '40000000-0000-4000-8000-000000000023';
    const b = '40000000-0000-4000-8000-000000000024';
    await seed(a, []);
    await seed(b, []);
    const results = await Promise.all(
      [a, b].map((postId) =>
        interactions
          .addComment(postId, { userId: 'u1', text: 'same id', id: CID })
          .catch((e: unknown) => e)
      )
    );
    expect(results.filter((r) => r instanceof ConflictException)).toHaveLength(1);
    const winner = (await claimOf(CID))!.postId;
    expect([a, b]).toContain(winner);
    const holders = [a, b].filter((p) => p === winner);
    expect(holders).toHaveLength(1);
    for (const p of [a, b]) {
      expect((await stored(p)).map((c) => c.id)).toEqual(p === winner ? [CID] : []);
    }
    // Moderation's lookup by id alone now finds exactly the one comment.
    expect(await moderation.findPostIdForComment(CID)).toBe(winner);
  });

  it('M1: another writer posting a copied public id is refused and the original is untouched', async () => {
    const original = '40000000-0000-4000-8000-000000000025';
    const target = '40000000-0000-4000-8000-000000000026';
    const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c25';
    // A comment older than the claim table holds the id with no claim: the migration's BACKFILL
    // (re-run here over the seeded row - it is idempotent) is what claims it.
    await seed(original, [{ id, userId: 'u1', text: 'victim', parentId: null }]);
    await seed(target, []);
    await client.query(MIGRATION_199);
    expect(await claimOf(id)).toMatchObject({ postId: original, userId: 'u1', deletedAt: null });
    await expect(
      interactions.addComment(target, { userId: 'mallory', text: 'copy', id })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await stored(target)).toEqual([]);
    expect((await claimOf(id))?.postId).toBe(original);
    expect(await moderation.findPostIdForComment(id)).toBe(original);
  });

  it('M2: a moderator removal retires the id: a resend of the removed comment is a 410', async () => {
    const postId = '40000000-0000-4000-8000-000000000027';
    const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c27';
    await seed(postId, []);
    await interactions.addComment(postId, { userId: 'u1', text: 'to be moderated', id });
    await moderation.deleteCommentById(id, () => true, MODERATOR);
    expect(await stored(postId)).toEqual([]);
    expect((await claimOf(id))?.deletedAt).toBeInstanceOf(Date);
    notifyPostActivity.mockClear();
    await expect(
      interactions.addComment(postId, { userId: 'u1', text: 'to be moderated', id })
    ).rejects.toBeInstanceOf(GoneException);
    await settleNotices();
    expect(notifyPostActivity).not.toHaveBeenCalled();
    expect(await stored(postId)).toEqual([]);
  });

  it('M2: a prune of an emptied moderation tombstone retires its id too', async () => {
    const postId = '40000000-0000-4000-8000-000000000028';
    const parent = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c28';
    const reply = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c29';
    await seed(postId, [
      { id: parent, userId: 'u1', text: 'p', parentId: null },
      { id: reply, userId: 'u2', text: 'r', parentId: parent },
    ]);
    // The moderator may take the parent but not the reply: the parent stays as a tombstone.
    await moderation.deleteCommentById(parent, (c) => c.id !== reply, MODERATOR);
    expect((await stored(postId)).map((c) => c.id)).toEqual([parent, reply]);
    expect((await claimOf(parent))?.deletedAt ?? null).toBeNull();
    // The reply's own writer deletes it: the tombstone has nothing left to keep, and is pruned.
    standing = { viewerId: 'u2' };
    await interactions.deleteComment(postId, reply, 'u2');
    expect(await stored(postId)).toEqual([]);
    expect((await claimOf(parent))?.deletedAt).toBeInstanceOf(Date);
    expect((await claimOf(reply))?.deletedAt).toBeInstanceOf(Date);
  });

  it('M3: a withdrawal arriving while the edit is IN FLIGHT waits, then answers landed: true', async () => {
    const postId = '40000000-0000-4000-8000-000000000030';
    const editId = '5a1e8b6d-3d7c-4f0a-9b12-6d7e8f901230';
    await seed(postId, []);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const claimed = new Promise<void>((resolve) => (entered = resolve));
    const patch = ds.manager.transaction(async (m) => {
      expect(await enterEdit(m, editId, postId, 'u1')).toBe('apply');
      entered();
      await gate;
      await markEditApplied(m, editId);
    });
    // The withdrawal starts once the edit HOLDS its claim: "in flight" is a fact here, not a race
    // between two transactions that both start at once.
    await claimed;
    const withdraw = ds.manager.transaction((m) => retireEdit(m, editId, postId, 'u1'));
    // The withdrawal is seen QUEUED on the edit's row, asked of PostgreSQL, never a clock.
    await queuedOnLock(1);
    release();
    await patch;
    expect(await withdraw).toEqual({ landed: true });
  });

  it('M3: a withdrawal that commits first makes the PATCH a 410, and it applies nothing', async () => {
    const postId = '40000000-0000-4000-8000-000000000031';
    const editId = '5a1e8b6d-3d7c-4f0a-9b12-6d7e8f901231';
    await seed(postId, []);
    expect(await ds.manager.transaction((m) => retireEdit(m, editId, postId, 'u1'))).toEqual({
      landed: false,
    });
    await expect(
      ds.manager.transaction((m) => enterEdit(m, editId, postId, 'u1'))
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('M3: a PATCH sent again after it applied is a replay, and a failed one leaves no claim', async () => {
    const postId = '40000000-0000-4000-8000-000000000032';
    const editId = '5a1e8b6d-3d7c-4f0a-9b12-6d7e8f901232';
    await expect(
      ds.manager.transaction(async (m) => {
        await enterEdit(m, editId, postId, 'u1');
        throw new Error('the edit failed');
      })
    ).rejects.toThrow('the edit failed');
    expect(
      (await client.query(`SELECT 1 FROM queued_edit_ids WHERE id = $1`, [editId])).rowCount
    ).toBe(0);
    await ds.manager.transaction(async (m) => {
      await enterEdit(m, editId, postId, 'u1');
      await markEditApplied(m, editId);
    });
    expect(await ds.manager.transaction((m) => enterEdit(m, editId, postId, 'u1'))).toBe('replay');
    await expect(
      ds.manager.transaction((m) => enterEdit(m, editId, postId, 'mallory'))
    ).rejects.toBeInstanceOf(ConflictException);
  });

  // ---------------------------------------------------------------------------------------------
  // AN EDIT IS ONE TRANSACTION, AND A CLAIM LIVES AS LONG AS ITS POST (second review of #4484).
  // ---------------------------------------------------------------------------------------------
  describe('PostsService.updatePost on one connection', () => {
    let posts: PostsService;
    const UP = (n: string) => `40000000-0000-4000-8000-0000000001${n}`;
    const EID = (n: string) => `6b2f9c7e-4e8d-4a1b-8c23-7e8f90123a${n}`;
    const markdownOf = async (postId: string) =>
      (await client.query(`SELECT markdown FROM posts WHERE id = $1`, [postId])).rows[0]
        .markdown as string;
    const claimRow = async (editId: string) =>
      (
        await client.query(`SELECT "appliedAt", "retiredAt" FROM queued_edit_ids WHERE id = $1`, [
          editId,
        ])
      ).rows[0] as { appliedAt: Date | null; retiredAt: Date | null } | undefined;
    const base = (markdown: string) => ({ markdown, mediaIds: [] as string[] });

    beforeAll(() => {
      posts = new PostsService(
        ds.getRepository(Post),
        {
          setex: jest.fn(),
          get: jest.fn(),
          incr: jest.fn(() => Promise.resolve(1)),
          deleteByPattern: jest.fn(() => Promise.resolve(0)),
        } as never,
        {} as never,
        {} as never,
        { resolveMentionedUserIds: () => [] } as never,
        {
          assertOwnMedia: jest.fn(() => Promise.resolve()),
          deleteWithdrawnMedia: jest.fn(() =>
            Promise.resolve({ deleted: 0, absent: 0, cited: 0, refused: 0, notTaken: [] })
          ),
        } as never
      );
      // What is served is not this suite's question: what is STORED is.
      jest
        .spyOn(posts, 'serveToReader')
        .mockImplementation(async (post) => ({ id: post.id, markdown: post.markdown }) as never);
    });

    const seedPost = async (postId: string, markdown: string) => {
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, comments) VALUES ($1, 'u1', $2, '[]')`,
        [postId, markdown]
      );
    };

    it('M1: a failure AFTER the save rolls the edit back with its claim, and the resend then lands', async () => {
      const postId = UP('01');
      const editId = EID('01');
      await seedPost(postId, 'before');
      // The failure lands after the save, on the claim's own `appliedAt` write.
      await client.query(`
        CREATE FUNCTION ${schema}.refuse_applied() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'applied refused'; END; $$ LANGUAGE plpgsql;
        CREATE TRIGGER refuse_applied BEFORE UPDATE OF "appliedAt" ON ${schema}.queued_edit_ids
          FOR EACH ROW EXECUTE FUNCTION ${schema}.refuse_applied();
      `);
      const edit = { markdown: 'after', editId, base: base('before') };
      try {
        await expect(posts.updatePost(postId, 'u1', edit)).rejects.toThrow('applied refused');
      } finally {
        await client.query(`DROP TRIGGER refuse_applied ON ${schema}.queued_edit_ids`);
      }
      // Nothing is half done: the edit is not on the post AND the id is not claimed.
      expect(await markdownOf(postId)).toBe('before');
      expect(await claimRow(editId)).toBeUndefined();
      // So the queue's resend is no 409 STALE, and a withdraw would not claim it landed.
      await posts.updatePost(postId, 'u1', edit);
      expect(await markdownOf(postId)).toBe('after');
      expect((await claimRow(editId))?.appliedAt).toBeInstanceOf(Date);
      expect(await posts.withdrawEdit(postId, editId, 'u1', [])).toMatchObject({ landed: true });
    });

    it('M1: a resend of an applied edit is answered from the post and applies nothing twice', async () => {
      const postId = UP('02');
      const editId = EID('02');
      await seedPost(postId, 'before');
      await posts.updatePost(postId, 'u1', { markdown: 'first', editId, base: base('before') });
      await posts.updatePost(postId, 'u1', {
        markdown: 'a body the resend must not apply',
        editId,
        base: base('before'),
      });
      expect(await markdownOf(postId)).toBe('first');
    });

    it('S2: two edits written from the same text - the second waits for the first and is refused STALE', async () => {
      const postId = UP('03');
      await seedPost(postId, 'before');
      const send = (n: string, markdown: string) => () =>
        posts
          .updatePost(postId, 'u1', { markdown, editId: EID(n), base: base('before') })
          .catch((e: unknown) => e);
      const [first, second] = await raceUnderHeldLock<unknown>(postId, [
        send('03', 'one'),
        send('04', 'two'),
      ]);
      expect(first).toMatchObject({ markdown: 'one' });
      expect(second).toBeInstanceOf(ConflictException);
      expect((second as ConflictException).getResponse()).toMatchObject({
        code: 'POST_EDIT_STALE',
      });
      takeLogged(
        'warn',
        /^\[EDIT-QUEUE\] post 40000000 changed since the queued edit was written$/
      );
      expect(await markdownOf(postId)).toBe('one');
      // The refused edit left no claim.
      expect(await claimRow(EID('04'))).toBeUndefined();
    });

    it('S2: a withdrawal and an edit of the same id racing on the post: the answer is certain', async () => {
      const postId = UP('04');
      const editId = EID('05');
      await seedPost(postId, 'before');
      const [patch, withdraw] = await raceUnderHeldLock<unknown>(postId, [
        () =>
          posts
            .updatePost(postId, 'u1', { markdown: 'raced', editId, base: base('before') })
            .catch((e: unknown) => e),
        () => posts.withdrawEdit(postId, editId, 'u1', []),
      ]);
      expect(patch).toMatchObject({ markdown: 'raced' });
      expect(withdraw).toMatchObject({ ok: true, landed: true });
      expect(await markdownOf(postId)).toBe('raced');
    });

    it('M2: deleting a post deletes the claims naming it, comments and edits, and no other post claims', async () => {
      const gone = UP('05');
      const kept = UP('06');
      await seedPost(gone, 'x');
      await seedPost(kept, 'y');
      standing = { viewerId: 'u1' };
      const goneComment = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5d01';
      const keptComment = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5d02';
      await interactions.addComment(gone, { userId: 'u1', text: 'a', id: goneComment });
      await interactions.addComment(kept, { userId: 'u1', text: 'b', id: keptComment });
      await posts.updatePost(gone, 'u1', { markdown: 'x2', editId: EID('06') });
      await posts.updatePost(kept, 'u1', { markdown: 'y2', editId: EID('07') });
      await client.query(`DELETE FROM posts WHERE id = $1`, [gone]);
      expect(await claimOf(goneComment)).toBeUndefined();
      expect(await claimRow(EID('06'))).toBeUndefined();
      expect(await claimOf(keptComment)).toMatchObject({ postId: kept });
      expect(await claimRow(EID('07'))).toBeDefined();
    });

    it('M2: nothing is claimed for a post a delete took: a late PATCH is a 404, a late withdrawal writes nothing', async () => {
      const postId = UP('07');
      const editId = EID('08');
      await expect(
        posts.updatePost(postId, 'u1', { markdown: 'late', editId })
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await posts.withdrawEdit(postId, editId, 'u1', [])).toMatchObject({
        landed: false,
      });
      expect(await claimRow(editId)).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE ORDER OF EVERY LOCK IS THE POST, THEN THE CLAIM - THE ACCOUNT ERASURE INCLUDED (round 3).
  // ---------------------------------------------------------------------------------------------
  describe('the account erasure takes the post before the claim', () => {
    const ERASED = 'erased-user';
    const EP = (n: string) => `40000000-0000-4000-8000-0000000002${n}`;

    /**
     * The REAL `eraseSocialRows`, with only the statements that touch posts and claims sent to
     * PostgreSQL (the other tables of the erasure are not in this schema): the candidate read and
     * lock, the scrub write and the claims' anonymisation, in the order the function runs them.
     * `afterClaims` runs right after the claims' statements ran - the point where the old order held
     * the claim rows and had not locked the post yet.
     */
    const eraseWith = async (
      afterClaims: () => Promise<void>,
      afterPostLock: () => Promise<void> = async () => undefined,
      erasedId: string = ERASED
    ) => {
      const conn = new Client({ connectionString: URL, application_name: schema });
      await conn.connect();
      try {
        await conn.query(`SET search_path TO ${schema}, public`);
        await conn.query('BEGIN');
        const claimSql = new Set(ERASURE_CLAIM_STATEMENTS.map((s) => s.sql));
        // The row statements that touch posts or their notices, sent to PostgreSQL for real: a
        // purge deletes the same notices, the account's own posts are deleted, reactions removed.
        const rowSql = new Set(
          ERASURE_ROW_STATEMENTS.filter((s) =>
            ['post_notifications', 'posts', 'reactions'].includes(s.label)
          ).map((s) => s.sql)
        );
        const db: ErasureDb = {
          write: async (sql, params) => {
            if (!claimSql.has(sql) && sql !== WRITE_SCRUBBED_POST_SQL && !rowSql.has(sql)) return 0;
            const n = (await conn.query(sql, params)).rowCount ?? 0;
            if (claimSql.has(sql)) await afterClaims();
            return n;
          },
          read: async <T>(sql: string, params: unknown[]) => {
            if (sql === ERASURE_POST_LOCK_SQL) {
              const rows = (await conn.query(sql, params)).rows as T[];
              await afterPostLock();
              return rows;
            }
            return sql === CANDIDATE_POSTS_SQL ? ((await conn.query(sql, params)).rows as T[]) : [];
          },
        };
        await eraseSocialRows(db, erasedId);
        await conn.query('COMMIT');
      } catch (e) {
        await conn.query('ROLLBACK');
        throw e;
      } finally {
        await conn.end();
      }
    };

    /** A post holding the erased user's comment, and that comment's claim. */
    const seedErased = async (postId: string, commentId: string) => {
      await seed(postId, [{ id: commentId, userId: ERASED, text: 'mine', parentId: null }]);
      await client.query(
        `INSERT INTO comment_client_ids (id, "postId", "userId") VALUES ($1, $2, $3)`,
        [commentId, postId, ERASED]
      );
    };

    it('a post delete queued behind the erasure meets no deadlock: both finish, no claim is left', async () => {
      const postId = EP('01');
      const commentId = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5e01';
      await seedErased(postId, commentId);
      let contender!: Promise<unknown>;
      await eraseWith(async () => {
        contender = ds.query(`DELETE FROM posts WHERE id = $1`, [postId]);
        await queuedOnLock(1);
      });
      await contender;
      expect(await claimOf(commentId)).toBeUndefined();
    });

    it('a comment delete queued behind the erasure meets no deadlock either', async () => {
      const postId = EP('02');
      const commentId = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5e02';
      await seedErased(postId, commentId);
      standing = { viewerId: ERASED };
      let contender!: Promise<unknown>;
      await eraseWith(async () => {
        contender = interactions.deleteComment(postId, commentId, ERASED).catch((e: unknown) => e);
        await queuedOnLock(1);
      });
      // The erasure removed the comment first, so the delete finds nothing: an answer, not a 40P01.
      expect(await contender).toBeInstanceOf(NotFoundException);
      // The erased writer's claim is anonymised.
      expect((await claimOf(commentId))?.userId ?? null).toBeNull();
    });

    it('the claim of a comment the account already deleted is anonymised under its post lock', async () => {
      const postId = EP('03');
      const commentId = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5e03';
      await seed(postId, []);
      await client.query(
        `INSERT INTO comment_client_ids (id, "postId", "userId", "deletedAt") VALUES ($1, $2, $3, now())`,
        [commentId, postId, ERASED]
      );
      let contender!: Promise<unknown>;
      await eraseWith(async () => {
        // A writer of the post (holding its lock first, as everyone does) queues behind the erasure.
        contender = interactions
          .addComment(postId, { userId: 'u9', text: 'hi' })
          .catch((e: unknown) => e);
        await queuedOnLock(1);
      });
      await contender;
      expect((await claimOf(commentId))?.userId ?? null).toBeNull();
    });

    it('a reel purge queued behind the erasure meets no deadlock: the post first, then its notices', async () => {
      const reel = EP('20');
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, kind, "expiresAt", reactions) VALUES ($1, 'author', '', 'reel', now() - interval '1 hour', $2)`,
        [reel, JSON.stringify({ [ERASED]: 'like' })]
      );
      await client.query(
        `INSERT INTO post_notifications ("postId", text, "actorId", "recipientId") VALUES ($1, 'liked', $2, 'author')`,
        [reel, ERASED]
      );
      const scheduler = new ReelRetentionScheduler(
        ds.getRepository(Post),
        { purgeReelBlobs: jest.fn(() => Promise.resolve({})) } as never,
        {} as never
      );
      const report = { due: 1, deleted: 0, failed: 0, blobs: {} };
      let purge!: Promise<boolean>;
      await eraseWith(
        async () => undefined,
        async () => {
          // The erasure holds the post. The purge must WAIT on it BEFORE touching the notices: taking
          // the notices first, it would hold them while the erasure deletes them (40P01).
          purge = (
            scheduler as unknown as {
              purgeReel(row: unknown, report: unknown): Promise<boolean>;
            }
          ).purgeReel({ id: reel, authorId: 'author', images: [], comments: [] }, report);
          await queuedOnLock(1);
        }
      );
      expect(await purge).toBe(true);
      expect((await client.query(`SELECT 1 FROM posts WHERE id = $1`, [reel])).rowCount).toBe(0);
      expect(
        (await client.query(`SELECT 1 FROM post_notifications WHERE "postId" = $1`, [reel]))
          .rowCount
      ).toBe(0);
    });

    it('two erasures over the same posts queue one behind the other: no deadlock, both finish', async () => {
      const OTHER = 'erased-other';
      const first = EP('21');
      const second = EP('22');
      for (const id of [first, second]) {
        await client.query(
          `INSERT INTO posts (id, "authorId", markdown, reactions) VALUES ($1, 'author', '', $2)`,
          [id, JSON.stringify({ [ERASED]: 'like', [OTHER]: 'like' })]
        );
      }
      let second_erasure!: Promise<void>;
      await eraseWith(
        async () => undefined,
        async () => {
          // A second account's erasure over the same two posts starts while the first holds them.
          second_erasure = eraseWith(
            async () => undefined,
            async () => undefined,
            OTHER
          );
          await queuedOnLock(1);
        }
      );
      await second_erasure;
      // Both finished (the second queued on the first's lock, asserted above), and each removed its
      // own key: nothing of either account is left on the two posts.
      for (const id of [first, second]) {
        expect(
          (await client.query(`SELECT reactions FROM posts WHERE id = $1`, [id])).rows[0].reactions
        ).toEqual({});
      }
    });

    it('a foreign-key child insert in flight on an own post, and a writer queued behind it: the erasure waits its turn, no deadlock', async () => {
      // THE THREE TRANSACTIONS: T1 inserts a child of the account's own post (a KEY SHARE on it,
      // uncommitted), T2 is a writer queued behind T1 (FOR UPDATE), then the erasure arrives. With
      // FOR UPDATE on the post lock the erasure queues up front and its later DELETE needs no
      // upgrade; with a weaker lock it would proceed past T1 and queue its DELETE behind T2.
      const own = EP('30');
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${schema}.post_child (id serial PRIMARY KEY,
           "postId" uuid REFERENCES ${schema}.posts(id) ON DELETE CASCADE)`
      );
      await client.query(`INSERT INTO posts (id, "authorId", markdown) VALUES ($1, $2, 'mine')`, [
        own,
        ERASED,
      ]);
      const t1 = new Client({ connectionString: URL, application_name: schema });
      await t1.connect();
      try {
        await t1.query(`SET search_path TO ${schema}, public`);
        await t1.query('BEGIN');
        await t1.query(`INSERT INTO post_child ("postId") VALUES ($1)`, [own]);
        const writer = ds.query(`SELECT 1 FROM posts WHERE id = $1 FOR UPDATE`, [own]);
        await queuedOnLock(1);
        const erasure = eraseWith(async () => undefined);
        await queuedOnLock(2);
        await t1.query('COMMIT');
        await Promise.all([writer, erasure]);
      } finally {
        await t1.end();
      }
      // The erasure deleted the own post (and the child with it); nothing deadlocked.
      expect((await client.query(`SELECT 1 FROM posts WHERE id = $1`, [own])).rowCount).toBe(0);
    });

    it('every post the erasure will write is locked in id order BEFORE the first statement writes one', async () => {
      // Another person's posts the row statements would rewrite in scan order: a reaction, a
      // mention token, a mention column. All three are held at the point the lock read returns.
      const reacted = EP('10');
      const tokened = EP('11');
      const mentioned = EP('12');
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, reactions) VALUES ($1, 'author', '', $2)`,
        [reacted, JSON.stringify({ [ERASED]: 'like' })]
      );
      await client.query(`INSERT INTO posts (id, "authorId", markdown) VALUES ($1, 'author', $2)`, [
        tokened,
        `hi @[${ERASED}]`,
      ]);
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, mentions) VALUES ($1, 'author', '', $2)`,
        [mentioned, `other,${ERASED}`]
      );
      const contenders: Promise<unknown>[] = [];
      await eraseWith(
        async () => undefined,
        async () => {
          for (const id of [reacted, tokened, mentioned]) {
            contenders.push(
              ds.query(`UPDATE posts SET markdown = markdown || '.' WHERE id = $1`, [id])
            );
          }
          await queuedOnLock(3);
        }
      );
      // The contenders waited (queuedOnLock above), and ran once the erasure committed.
      await Promise.all(contenders);
      expect(contenders).toHaveLength(3);
      const markdownOf = async (id: string) =>
        (await client.query(`SELECT markdown FROM posts WHERE id = $1`, [id])).rows[0].markdown;
      // Each contender wrote exactly its one dot, on what the post held.
      expect(await markdownOf(reacted)).toBe('.');
      expect(await markdownOf(tokened)).toBe(`hi @[${ERASED}].`);
      expect(await markdownOf(mentioned)).toBe('.');
    });
  });

  describe('the boot backfill claims what an older server wrote', () => {
    it('claims an unclaimed comment once, and finds nothing the second time', async () => {
      const postId = '40000000-0000-4000-8000-000000000301';
      const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5f01';
      await seed(postId, [{ id, userId: 'u1', text: 'by an older server', parentId: null }]);
      expect(await claimOf(id)).toBeUndefined();
      expect(await claimUnclaimedComments(ds.manager)).toBeGreaterThanOrEqual(1);
      expect(await claimOf(id)).toMatchObject({ postId, userId: 'u1', deletedAt: null });
      expect(await claimUnclaimedComments(ds.manager)).toBe(0);
    });

    it('one id held by two posts is claimed once, for one of them', async () => {
      const a = '40000000-0000-4000-8000-000000000302';
      const b = '40000000-0000-4000-8000-000000000303';
      const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5f02';
      await seed(a, [{ id, userId: 'u1', text: 'first', parentId: null }]);
      await seed(b, [{ id, userId: 'u2', text: 'copy', parentId: null }]);
      await claimUnclaimedComments(ds.manager);
      expect([a, b]).toContain((await claimOf(id))!.postId);
    });

    it('an erased writer comment is claimed with no writer, as the erasure leaves a claim', async () => {
      const postId = '40000000-0000-4000-8000-000000000305';
      const plain = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5f05';
      const rowForm = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5f06';
      const migrated = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5f07';
      await seed(postId, [
        { id: plain, userId: '[deleted]', text: 'gone', parentId: null },
        { id: rowForm, userId: '[deleted]:42', text: 'gone too', parentId: null },
      ]);
      await claimUnclaimedComments(ds.manager);
      expect((await claimOf(plain))?.userId ?? null).toBeNull();
      expect((await claimOf(rowForm))?.userId ?? null).toBeNull();
      expect(await claimOf(plain)).toMatchObject({ postId });
      // The migration's own backfill says the same.
      await seed('40000000-0000-4000-8000-000000000306', [
        { id: migrated, userId: '[deleted]', text: 'gone', parentId: null },
      ]);
      await client.query(MIGRATION_199);
      expect(await claimOf(migrated)).toMatchObject({ userId: null });
    });
  });

  describe('a withdrawal that commits first, through PostsService', () => {
    it('answers not landed and makes the PATCH of that id a 410 that applies nothing', async () => {
      const posts = new PostsService(
        ds.getRepository(Post),
        { setex: jest.fn(), get: jest.fn(), incr: jest.fn(), deleteByPattern: jest.fn() } as never,
        {} as never,
        {} as never,
        { resolveMentionedUserIds: () => [] } as never,
        {
          assertOwnMedia: jest.fn(() => Promise.resolve()),
          deleteWithdrawnMedia: jest.fn(() =>
            Promise.resolve({ deleted: 1, absent: 0, cited: 0, refused: 0, notTaken: [] })
          ),
        } as never
      );
      const postId = '40000000-0000-4000-8000-000000000304';
      const editId = '6b2f9c7e-4e8d-4a1b-8c23-7e8f90123b01';
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, comments) VALUES ($1, 'u1', 'before', '[]')`,
        [postId]
      );
      expect(await posts.withdrawEdit(postId, editId, 'u1', ['up-1'])).toEqual({
        ok: true,
        landed: false,
        post: null,
      });
      await expect(
        posts.updatePost(postId, 'u1', { markdown: 'after', editId })
      ).rejects.toBeInstanceOf(GoneException);
      expect(
        (await client.query(`SELECT markdown FROM posts WHERE id = $1`, [postId])).rows[0].markdown
      ).toBe('before');
    });
  });

  describe('the proofs of an edit and the lock', () => {
    const assertOwnMedia = jest.fn((_u: string, _ids: string[], _k: string) => Promise.resolve());
    const build = () =>
      new PostsService(
        ds.getRepository(Post),
        { setex: jest.fn(), get: jest.fn(), incr: jest.fn(), deleteByPattern: jest.fn() } as never,
        {} as never,
        {} as never,
        { resolveMentionedUserIds: () => [] } as never,
        {
          assertOwnMedia,
          deleteWithdrawnMedia: jest.fn(() =>
            Promise.resolve({ deleted: 1, absent: 0, cited: 0, refused: 0, notTaken: [] })
          ),
        } as never
      );
    const media = (mediaId: string) => ({ mediaId, kind: 'image' });

    it('a PATCH of a withdrawn edit is a 410 before the media proof, never an ownership refusal', async () => {
      const posts = build();
      const postId = '40000000-0000-4000-8000-000000000401';
      const editId = '6b2f9c7e-4e8d-4a1b-8c23-7e8f90123c01';
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, comments) VALUES ($1, 'u1', 'before', '[]')`,
        [postId]
      );
      await posts.withdrawEdit(postId, editId, 'u1', ['up-1']);
      assertOwnMedia.mockClear();
      // The withdrawal deleted the media: the ownership proof would now refuse.
      assertOwnMedia.mockRejectedValueOnce(new Error('media not yours or gone'));
      await expect(
        posts.updatePost(postId, 'u1', {
          markdown: 'after',
          media: [media('up-1')],
          editId,
        } as never)
      ).rejects.toBeInstanceOf(GoneException);
      expect(assertOwnMedia).not.toHaveBeenCalled();
      assertOwnMedia.mockReset();
      assertOwnMedia.mockImplementation(() => Promise.resolve());
    });

    it('a media the post lost before the lock is proven again, never skipped', async () => {
      const posts = build();
      const postId = '40000000-0000-4000-8000-000000000402';
      await client.query(
        `INSERT INTO posts (id, "authorId", markdown, images, comments) VALUES ($1, 'u1', 'now', '[]', '[]')`,
        [postId]
      );
      // The proofs ran against a post that still cited M; a concurrent edit removed it before the
      // lock. This edit re-adds M, which nothing proved for the editor.
      jest
        .spyOn(posts as unknown as { assertEditProofs(): Promise<Set<string>> }, 'assertEditProofs')
        .mockResolvedValueOnce(new Set<string>());
      await expect(
        posts.updatePost(postId, 'u1', { markdown: 'again', media: [media('m-1')] } as never)
      ).rejects.toMatchObject({ response: { code: 'POST_EDIT_STALE' } });
      takeLogged(
        'warn',
        /^\[EDIT-QUEUE\] post 40000000 changed between the proofs and the lock: 1 media not proven, edit refused$/
      );
      expect(
        (await client.query(`SELECT markdown FROM posts WHERE id = $1`, [postId])).rows[0].markdown
      ).toBe('now');
    });
  });
});
