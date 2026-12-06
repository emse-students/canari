import {
  BadRequestException,
  ConflictException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import type { Repository } from 'typeorm';
import { lockedCommentsManager } from './locked-comments.it-fixture';
import { PostInteractionsService } from './post-interactions.service';
import type { Post } from './entities/post.entity';
import type { PostNotificationsService } from './post-notifications.service';
import type { PostMediaRetentionService } from './post-media-retention.service';
import type { PushService } from '../push/push.service';
import { CommentIdentityService } from './comment-identity';
import type { AssociationsService } from '../associations/associations.service';

/**
 * A QUEUED COMMENT SENT TWICE IS ONE COMMENT (`comment-client-id.ts`), AN ID IS UNIQUE ACROSS EVERY
 * POST, A REMOVED COMMENT STAYS REMOVED, and the queue's withdrawal touches only the caller's own.
 * Over an in-memory post and an in-memory claim table, behind the same locked-comments stand-in the
 * other write specs use. The real locking and the real SQL are proven against PostgreSQL in
 * `comment-client-id.integration.spec.ts`.
 */
const ID = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c6d';
const OTHER_ID = '1c7b4d2f-9a3e-4b6c-8d8e-2f3a4b5c6d7e';

interface Claim {
  postId: string;
  userId: string | null;
  deletedAt: Date | null;
}

/** The claim table as a Map. */
function make(
  comments: Array<Record<string, unknown>> = [],
  opts: { claims?: Record<string, Claim> } = {}
) {
  const post: Record<string, unknown> = {
    id: 'p1',
    authorId: 'author',
    associationId: null,
    comments,
  };
  const claims = new Map<string, Claim>(Object.entries(opts.claims ?? {}));
  const notifications = {
    createNotification: jest.fn(() => Promise.resolve()),
    renderMentionsForPush: jest.fn((t: string) => Promise.resolve(t)),
    resolveActorName: jest.fn(() => Promise.resolve('Real Name')),
    resolveMentionedUserIds: jest.fn(() => [] as string[]),
    mentionRecipientsOf: jest.fn((_p: unknown, _w: string, ids: string[]) => Promise.resolve(ids)),
    withinPushBudget: jest.fn((_t: string, ids: string[]) => Promise.resolve(ids)),
    postAuthorIsTold: jest.fn(() => Promise.resolve(true)),
    notifyPostActivity: jest.fn(() => Promise.resolve({ alert: false, others: 0 })),
  };
  const query = jest.fn((sql: string, params?: unknown[]) => {
    if (sql.startsWith('INSERT INTO comment_client_ids (id, "postId", "userId") VALUES')) {
      const [id, postId, userId] = params as [string, string, string];
      if (claims.has(id)) return Promise.resolve([]);
      claims.set(id, { postId, userId, deletedAt: null });
      return Promise.resolve([{ id }]);
    }
    if (sql.startsWith('SELECT "postId", "userId", "deletedAt" FROM comment_client_ids')) {
      const claim = claims.get(String(params?.[0]));
      return Promise.resolve(claim ? [claim] : []);
    }
    if (sql.startsWith('INSERT INTO comment_client_ids (id, "postId", "userId", "deletedAt")')) {
      const [ids, postId, users] = params as [string[], string, Array<string | null>];
      ids.forEach((id, i) => {
        const held = claims.get(id);
        if (!held) claims.set(id, { postId, userId: users[i], deletedAt: new Date() });
        else if (held.postId === postId) held.deletedAt ??= new Date();
      });
      return Promise.resolve([]);
    }
    if (sql.startsWith('SELECT comments FROM posts WHERE id = $1')) {
      return Promise.resolve([{ comments: post.comments }]);
    }
    return Promise.resolve([]);
  });
  const postRepo = {
    // A copy, as the real `findOne` hands one: `addComment` assigns its list, the lock writes the stored one.
    findOne: jest.fn(() => Promise.resolve({ ...post })),
    save: jest.fn((p: unknown) => Promise.resolve(p)),
    manager: lockedCommentsManager(post as { comments?: unknown[] }, query, { ownClaims: false }),
  };
  const associations = {
    isContentModerator: jest.fn(() => Promise.resolve(false)),
    moderatedPostIds: () => Promise.resolve(new Set<string>()),
    mayModeratePost: jest.fn(() => Promise.resolve(false)),
    mayActOnAny: jest.fn((_u: string, ids: string[]) => Promise.resolve(new Set(ids))),
    commentStandings: jest.fn(() =>
      Promise.resolve({ postAs: new Set<string>(), moderatedInstitutions: new Set<string>() })
    ),
    listFlagHolders: jest.fn(() => Promise.resolve([])),
  };
  const retention = {
    assertOwnMedia: jest.fn(() => Promise.resolve()),
    release: jest.fn(() => Promise.resolve()),
    deleteWithdrawnMedia: jest.fn(() =>
      Promise.resolve({ deleted: 2, absent: 0, cited: 1, refused: 0, notTaken: [] })
    ),
  };
  const service = new PostInteractionsService(
    postRepo as unknown as Repository<Post>,
    notifications as unknown as PostNotificationsService,
    { notifyContent: jest.fn(() => Promise.resolve()) } as unknown as PushService,
    retention as unknown as PostMediaRetentionService,
    new CommentIdentityService(
      associations as unknown as AssociationsService,
      postRepo as unknown as Repository<Post>
    )
  );
  return { service, post, claims, notifications, retention };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
const live = (postId = 'p1', userId: string | null = 'w'): Claim => ({
  postId,
  userId,
  deletedAt: null,
});

describe('addComment with a client id', () => {
  it('stores the comment under the client id and claims it for its post and writer', async () => {
    const { service, post, claims } = make();
    const out = await service.addComment('p1', { userId: 'w', text: 'hi', id: ID });
    expect(out.comment.id).toBe(ID);
    expect((post.comments as Array<{ id: string }>).map((c) => c.id)).toEqual([ID]);
    expect(claims.get(ID)).toMatchObject({ postId: 'p1', userId: 'w', deletedAt: null });
  });

  it('answers a resend from the row: nothing appended, nobody notified again', async () => {
    const { service, post, notifications } = make();
    await service.addComment('p1', { userId: 'w', text: 'hi', id: ID });
    await flush();
    const first = notifications.notifyPostActivity.mock.calls.length;
    const again = await service.addComment('p1', { userId: 'w', text: 'hi', id: ID });
    await flush();
    expect(again.comment.id).toBe(ID);
    expect(post.comments as unknown[]).toHaveLength(1);
    expect(notifications.notifyPostActivity.mock.calls.length).toBe(first);
  });

  it("refuses (409) an id that is another writer's comment on this post", async () => {
    const { service } = make([{ id: ID, userId: 'bob', text: 'x', likes: [] }]);
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      ConflictException
    );
  });

  it('M1: the same id on a SECOND post is a 409, for its own writer and for anybody', async () => {
    const { service, post } = make([], { claims: { [ID]: live('other-post') } });
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      ConflictException
    );
    await expect(
      service.addComment('p1', { userId: 'mallory', text: 'hi', id: ID })
    ).rejects.toThrow(ConflictException);
    expect(post.comments as unknown[]).toHaveLength(0);
  });

  it('refuses (410) the id of a deleted comment and appends nothing', async () => {
    const { service, post } = make([], {
      claims: { [ID]: { ...live(), deletedAt: new Date() } },
    });
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      GoneException
    );
    expect(post.comments as unknown[]).toHaveLength(0);
  });

  it('S3: a replay of a comment moderation turned into a tombstone is a 410, not a 409', async () => {
    const { service } = make(
      [{ id: ID, parentId: null, text: '', likes: [], removedByModeration: true }],
      { claims: { [ID]: live() } }
    );
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      GoneException
    );
  });

  it('mints its own id when the client sent none, and claims it like any other', async () => {
    const { service, claims } = make();
    const out = await service.addComment('p1', { userId: 'w', text: 'hi' });
    expect(out.comment.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(claims.size).toBe(1);
  });
});

describe('deleteComment retires the ids it removes', () => {
  it("retires the comment's and its reply's ids, so a resend of either is a 410", async () => {
    const { service, claims } = make([
      { id: ID, userId: 'w', text: 'a', likes: [] },
      { id: OTHER_ID, userId: 'x', text: 'b', likes: [], parentId: ID },
    ]);
    await service.deleteComment('p1', ID, 'w');
    expect(claims.get(ID)?.deletedAt).toBeInstanceOf(Date);
    expect(claims.get(OTHER_ID)?.deletedAt).toBeInstanceOf(Date);
    await expect(service.addComment('p1', { userId: 'w', text: 'again', id: ID })).rejects.toThrow(
      GoneException
    );
  });
});

describe('withdrawComment', () => {
  it('retires an id that never landed, deletes its media, and says there was no row', async () => {
    const { service, claims, retention } = make();
    const out = await service.withdrawComment('p1', ID, 'w', ['m1']);
    expect(out).toEqual({ ok: true, deleted: false });
    expect(claims.get(ID)?.deletedAt).toBeInstanceOf(Date);
    expect(retention.deleteWithdrawnMedia).toHaveBeenCalledWith('w', ['m1']);
  });

  it('a comment (or its post) gone between the lock and the delete is an ANSWER, never a 404 the client reads as a missing route', async () => {
    const { service, claims } = make([{ id: ID, userId: 'w', text: 'a', likes: [] }], {
      claims: { [ID]: live() },
    });
    jest
      .spyOn(service, 'deleteComment')
      .mockRejectedValue(new NotFoundException('Comment not found'));
    await expect(service.withdrawComment('p1', ID, 'w')).resolves.toEqual({
      ok: true,
      deleted: true,
    });
    expect(claims.get(ID)?.deletedAt).toBeInstanceOf(Date);
  });

  it("deletes the writer's landed comment and keeps the id retired", async () => {
    const { service, post, claims } = make([{ id: ID, userId: 'w', text: 'a', likes: [] }], {
      claims: { [ID]: live() },
    });
    const out = await service.withdrawComment('p1', ID, 'w');
    expect(out).toEqual({ ok: true, deleted: true });
    expect(post.comments as unknown[]).toHaveLength(0);
    expect(claims.get(ID)?.deletedAt).toBeInstanceOf(Date);
  });

  it('refuses (400) an id that cannot be a queued comment id, before touching a table', async () => {
    const { service, claims } = make();
    await expect(service.withdrawComment('p1', 'not-a-uuid', 'w')).rejects.toThrow(
      BadRequestException
    );
    expect(claims.size).toBe(0);
  });

  it('is idempotent: asked again, it still answers and deletes nothing more', async () => {
    const { service } = make();
    await service.withdrawComment('p1', ID, 'w');
    await expect(service.withdrawComment('p1', ID, 'w')).resolves.toEqual({
      ok: true,
      deleted: false,
    });
  });

  it("refuses (409) another writer's comment, leaves it and retires nothing", async () => {
    const { service, post, claims, retention } = make(
      [{ id: ID, userId: 'bob', text: 'a', likes: [] }],
      { claims: { [ID]: live('p1', 'bob') } }
    );
    await expect(service.withdrawComment('p1', ID, 'w', ['m1'])).rejects.toThrow(ConflictException);
    expect(post.comments as unknown[]).toHaveLength(1);
    expect(claims.get(ID)?.deletedAt).toBeNull();
    expect(retention.deleteWithdrawnMedia).not.toHaveBeenCalled();
  });

  it('refuses (409) an id claimed on another post, and retires nothing there', async () => {
    const { service, claims } = make([], { claims: { [ID]: live('other-post') } });
    await expect(service.withdrawComment('p1', ID, 'w')).rejects.toThrow(ConflictException);
    expect(claims.get(ID)?.deletedAt).toBeNull();
  });

  it('S3: a comment moderation removed answers 410 (nothing to take back), never 409', async () => {
    const { service, retention } = make(
      [{ id: ID, parentId: null, text: '', likes: [], removedByModeration: true }],
      { claims: { [ID]: live() } }
    );
    await expect(service.withdrawComment('p1', ID, 'w', ['m1'])).rejects.toThrow(GoneException);
    expect(retention.deleteWithdrawnMedia).not.toHaveBeenCalled();
  });
});
