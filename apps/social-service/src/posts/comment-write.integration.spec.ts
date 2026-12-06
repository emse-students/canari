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
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { ModerationService } from '../moderation/moderation.service';
import { Post } from './entities/post.entity';
import { PostInteractionsService } from './post-interactions.service';
import type { CommentViewer, StoredComment } from './comment-identity';
import { ACTIVITY_DUMP_SQL, untilWaiting } from '../common/lock-wait.it-fixture';
import { hiddenCommentTextWithheldSql } from './post-notifications.service';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { createNotificationPreferenceTable } from './post-notifications.it-schema';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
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
      CREATE TABLE ${schema}.post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
        "recipientId" varchar, type varchar NOT NULL DEFAULT '', "actorId" varchar,
        "actorName" varchar, meta jsonb, "commentId" varchar(255), text varchar NOT NULL);
    `);
    // A moderation delete journals itself in its transaction (migration 195).
    await createModerationJournal(ds);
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
      notifyPostActivity: jest.fn(() => Promise.resolve()),
    };
    interactions = new PostInteractionsService(
      ds.getRepository(Post),
      notifications as never,
      { notifyContent: jest.fn(() => Promise.resolve()) } as never,
      { release: jest.fn(() => Promise.resolve()) } as never,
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
});
