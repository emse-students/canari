/**
 * THE REASON OF A HIDE, A DELETE AND A COMMENT DELETE REACHES THE JOURNAL ROW AND THE NOTICE
 * (decision 14), through the SHIPPED services against a REAL PostgreSQL.
 *
 * The controller specs mock the service and `bde-moderation.integration.spec.ts` calls
 * `journalModerationAct` directly, so neither would notice a service that stopped passing the reason
 * on. Each case here goes through `PostsService.hidePostByModeration`, `PostsService.deletePost` and
 * `ModerationService.deleteCommentById`, then reads `moderation_journal.reason` and the notice.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`; everything happens in a throwaway schema, dropped at the end.
 */
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { UserModeration } from '../moderation/entities/user-moderation.entity';
import { ModerationService } from '../moderation/moderation.service';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { Post } from './entities/post.entity';
import { PostsService } from './posts.service';
import { createNotificationPreferenceTable } from './post-notifications.it-schema';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
/** A platform admin: which place acted is proven elsewhere, this spec is about the reason. */
const ADMIN = { userId: 'admin', isGlobalAdmin: true };

maybe('a moderation act carries its reason from the route to the notice', () => {
  const schema = `modreason_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  let ds: DataSource;
  let posts: PostsService;
  let moderation: ModerationService;

  const seed = async (id: string, author: string, comments: unknown[] = []) => {
    await client.query(
      `INSERT INTO posts (id, "authorId", markdown, comments) VALUES ($1, $2, '', $3)`,
      [id, author, JSON.stringify(comments)]
    );
  };
  /** The reason column by target, for one act. */
  const reasonsOf = async (act: string) => {
    const rows = (
      await client.query(`SELECT "targetId", reason FROM moderation_journal WHERE act = $1`, [act])
    ).rows as { targetId: string; reason: string | null }[];
    return Object.fromEntries(rows.map((r) => [r.targetId, r.reason]));
  };
  const noticeFor = async (recipient: string) =>
    (
      await client.query(
        `SELECT text, meta FROM post_notifications
          WHERE type = 'moderation_notice' AND "recipientId" = $1 ORDER BY id DESC`,
        [recipient]
      )
    ).rows as { text: string; meta: { reason: string | null; note: string | null } }[];

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Post, ContentReport, UserModeration],
      synchronize: true,
      extra: { options: `-c search_path=${schema},public`, application_name: schema, max: 4 },
    });
    await ds.initialize();
    await client.query(`
      CREATE TABLE ${schema}.users (id varchar PRIMARY KEY, "displayName" varchar,
        "firstName" varchar, "lastName" varchar);
      CREATE TABLE ${schema}.lives (id uuid PRIMARY KEY, "broadcasterId" varchar);
      CREATE TABLE ${schema}.post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
        "recipientId" varchar, type varchar NOT NULL DEFAULT '', "actorId" varchar,
        "actorName" varchar, meta jsonb, "commentId" varchar(255), text varchar NOT NULL);
      CREATE TABLE ${schema}.post_republications (id serial PRIMARY KEY, "postId" varchar);
      CREATE TABLE ${schema}.proposals (id serial PRIMARY KEY, kind varchar, "subjectId" varchar,
        status varchar);
      CREATE TABLE ${schema}.member_reposts (id serial PRIMARY KEY, "postId" varchar,
        "reposterId" varchar);
    `);
    await createModerationJournal(ds);
    await createNotificationPreferenceTable((sql) => ds.query(sql));
    posts = new PostsService(
      ds.getRepository(Post),
      { setex: jest.fn(), get: jest.fn(), incr: jest.fn(), deleteByPattern: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      { release: jest.fn(() => Promise.resolve()) } as never
    );
    moderation = new ModerationService(
      ds.getRepository(ContentReport),
      ds.getRepository(UserModeration),
      {} as never
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('a hide journals the reason it was given and the author is told it; an absent one leaves both empty', async () => {
    const given = '50000000-0000-4000-8000-000000000001';
    const none = '50000000-0000-4000-8000-000000000002';
    await seed(given, 'hidden-author');
    await seed(none, 'unreasoned-author');
    await posts.hidePostByModeration(given, ADMIN, 'harassment: said more');
    await posts.hidePostByModeration(none, ADMIN);
    expect(await reasonsOf('post_hidden')).toEqual({
      [given]: 'harassment: said more',
      [none]: null,
    });
    const [withReason] = await noticeFor('hidden-author');
    expect([withReason.text, withReason.meta.reason, withReason.meta.note]).toEqual([
      'harassment',
      'harassment',
      'said more',
    ]);
    const [withoutReason] = await noticeFor('unreasoned-author');
    expect([withoutReason.text, withoutReason.meta.reason, withoutReason.meta.note]).toEqual([
      '',
      null,
      null,
    ]);
  });

  it('a moderator delete journals the reason and tells the author; a publisher own delete journals nothing', async () => {
    const moderated = '50000000-0000-4000-8000-000000000011';
    const own = '50000000-0000-4000-8000-000000000012';
    await seed(moderated, 'deleted-author');
    await seed(own, 'self-author');
    await posts.deletePost(moderated, ADMIN.userId, true, { reason: 'spam' });
    const [told] = await noticeFor('deleted-author');
    expect([told.text, told.meta.reason, told.meta.note]).toEqual(['spam', 'spam', null]);
    // The publisher's delete is no moderation: even a reason sent with it is dropped.
    await posts.deletePost(own, 'self-author', false, { reason: 'spam: sneaked in' });
    expect(await reasonsOf('post_deleted')).toEqual({ [moderated]: 'spam' });
    expect(await noticeFor('self-author')).toEqual([]);
  });

  it('a comment delete journals the reason and tells the writer', async () => {
    const postId = '50000000-0000-4000-8000-000000000021';
    await seed(postId, 'p-author', [
      { id: 'c1', userId: 'writer', text: 'bad', parentId: null },
      { id: 'c2', userId: 'writer2', text: 'fine', parentId: null },
    ]);
    await moderation.deleteCommentById('c1', () => true, ADMIN, 'inappropriate: not here');
    await moderation.deleteCommentById('c2', () => true, ADMIN);
    expect(await reasonsOf('comment_removed')).toEqual({
      c1: 'inappropriate: not here',
      c2: null,
    });
    const [withReason] = await noticeFor('writer');
    expect([withReason.meta.reason, withReason.meta.note]).toEqual(['inappropriate', 'not here']);
    const [without] = await noticeFor('writer2');
    expect([without.meta.reason, without.meta.note]).toEqual([null, null]);
  });

  it('a mute keeps its free-text message as the muted person reads it and journals the code beside it', async () => {
    await moderation.muteUser('muted-1', 'admin', 'please calm down', true, 'harassment');
    await moderation.muteUser('muted-2', 'admin', 'old client text', true);
    // Free text typed like a code stays byte for byte what the client sent.
    await moderation.muteUser('muted-3', 'admin', 'spam', true);
    const rows = (
      await client.query(
        `SELECT "targetId", reason FROM moderation_journal WHERE act = 'user_muted'`
      )
    ).rows as { targetId: string; reason: string | null }[];
    expect(Object.fromEntries(rows.map((r) => [r.targetId, r.reason]))).toEqual({
      'muted-1': 'harassment: please calm down',
      'muted-2': 'old client text',
      'muted-3': 'spam',
    });
    // What the muted person reads is the free text alone, as before.
    expect((await moderation.getUserMuteStatus('muted-1')).mutedReason).toBe('please calm down');
    const [told] = await noticeFor('muted-1');
    expect([told.meta.reason, told.meta.note]).toEqual(['harassment', 'please calm down']);
    const [oldClient] = await noticeFor('muted-2');
    expect([oldClient.meta.reason, oldClient.meta.note]).toEqual([null, 'old client text']);
  });
});
