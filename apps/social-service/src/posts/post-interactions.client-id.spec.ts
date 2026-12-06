import { ConflictException, GoneException } from '@nestjs/common';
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
 * A QUEUED COMMENT SENT TWICE IS ONE COMMENT (`comment-client-id.ts`), A DELETED ONE STAYS DELETED,
 * and the queue's withdrawal and discard touch only the caller's own. Over an in-memory post and a
 * tombstone set, behind the same locked-comments stand-in the other write specs use.
 */
const ID = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c6d';
const OTHER_ID = '1c7b4d2f-9a3e-4b6c-8d8e-2f3a4b5c6d7e';

function make(comments: Array<Record<string, unknown>> = [], tombstones: string[] = []) {
  const post: Record<string, unknown> = {
    id: 'p1',
    authorId: 'author',
    associationId: null,
    comments,
  };
  const dead = new Set(tombstones);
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
    if (sql.startsWith('SELECT 1 FROM deleted_comment_ids')) {
      return Promise.resolve(dead.has(String(params?.[0])) ? [{ '?column?': 1 }] : []);
    }
    if (sql.startsWith('INSERT INTO deleted_comment_ids')) {
      for (const id of (params?.[0] ?? []) as string[]) dead.add(id);
      return Promise.resolve([]);
    }
    if (sql.startsWith('DELETE FROM deleted_comment_ids')) {
      dead.delete(String(params?.[0]));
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
    manager: lockedCommentsManager(post as { comments?: unknown[] }, query),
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
  return { service, post, dead, notifications, retention };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('addComment with a client id', () => {
  it('stores the comment under the client id', async () => {
    const { service, post } = make();
    const out = await service.addComment('p1', { userId: 'w', text: 'hi', id: ID });
    expect(out.comment.id).toBe(ID);
    expect((post.comments as Array<{ id: string }>).map((c) => c.id)).toEqual([ID]);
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

  it("refuses (409) an id that is another writer's comment", async () => {
    const { service } = make([{ id: ID, userId: 'bob', text: 'x', likes: [] }]);
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      ConflictException
    );
  });

  it('refuses (410) the id of a deleted comment and appends nothing', async () => {
    const { service, post } = make([], [ID]);
    await expect(service.addComment('p1', { userId: 'w', text: 'hi', id: ID })).rejects.toThrow(
      GoneException
    );
    expect(post.comments as unknown[]).toHaveLength(0);
  });

  it('mints its own id when the client sent none', async () => {
    const { service } = make();
    const out = await service.addComment('p1', { userId: 'w', text: 'hi' });
    expect(out.comment.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('deleteComment retires the ids it removes', () => {
  it("writes the comment's and its reply's ids to the tombstone table", async () => {
    const { service, dead } = make([
      { id: ID, userId: 'w', text: 'a', likes: [] },
      { id: OTHER_ID, userId: 'x', text: 'b', likes: [], parentId: ID },
    ]);
    await service.deleteComment('p1', ID, 'w');
    expect([...dead].sort()).toEqual([ID, OTHER_ID].sort());
  });
});

describe('withdrawComment', () => {
  it('retires an id that never landed, deletes its media, and says there was no row', async () => {
    const { service, dead, retention } = make();
    const out = await service.withdrawComment('p1', ID, 'w', ['m1']);
    expect(out).toEqual({ ok: true, deleted: false });
    expect(dead.has(ID)).toBe(true);
    expect(retention.deleteWithdrawnMedia).toHaveBeenCalledWith('w', ['m1']);
  });

  it("deletes the writer's landed comment and keeps the id retired", async () => {
    const { service, post, dead } = make([{ id: ID, userId: 'w', text: 'a', likes: [] }]);
    const out = await service.withdrawComment('p1', ID, 'w');
    expect(out).toEqual({ ok: true, deleted: true });
    expect(post.comments as unknown[]).toHaveLength(0);
    expect(dead.has(ID)).toBe(true);
  });

  it('is idempotent: asked again, it still answers and deletes nothing more', async () => {
    const { service } = make();
    await service.withdrawComment('p1', ID, 'w');
    await expect(service.withdrawComment('p1', ID, 'w')).resolves.toEqual({
      ok: true,
      deleted: false,
    });
  });

  it("refuses (409) another writer's comment, leaves it and writes no tombstone", async () => {
    const { service, post, dead, retention } = make([
      { id: ID, userId: 'bob', text: 'a', likes: [] },
    ]);
    await expect(service.withdrawComment('p1', ID, 'w', ['m1'])).rejects.toThrow(ConflictException);
    expect(post.comments as unknown[]).toHaveLength(1);
    expect(dead.size).toBe(0);
    expect(retention.deleteWithdrawnMedia).not.toHaveBeenCalled();
  });
});

describe('discardMedia', () => {
  it("deletes the caller's uncited media and touches no post", async () => {
    const { service, post, retention } = make([{ id: ID, userId: 'w', text: 'a', likes: [] }]);
    const out = await service.discardMedia('w', ['m1', 'm2', 'm3']);
    expect(out).toEqual({ ok: true, deleted: 2 });
    expect(retention.deleteWithdrawnMedia).toHaveBeenCalledWith('w', ['m1', 'm2', 'm3']);
    expect(post.comments as unknown[]).toHaveLength(1);
  });
});
