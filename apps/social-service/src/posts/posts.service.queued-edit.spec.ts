/**
 * A QUEUED EDIT AND ITS DELETION CANNOT CROSS (`queued-edit.ts`, review of #4484). The edit is sent
 * under its own id; deleting it answers whether it LANDED, and discards its media only when it did
 * not. Both orders are decided by the claim row, here over an in-memory table that reproduces what
 * the row lock decides (the lock itself is proven against PostgreSQL in
 * `comment-write.integration.spec.ts`), through the shipped `PostsService`.
 */
import { ConflictException, GoneException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { PostsService } from './posts.service';
import type { Post } from './entities/post.entity';
import type { RedisService } from '../common/redis/redis.service';
import type { FollowsService } from '../follows/follows.service';
import type { AssociationsService } from '../associations/associations.service';
import type { PostNotificationsService } from './post-notifications.service';
import type { PostMediaRetentionService } from './post-media-retention.service';

const EDIT = '2d8b5e3a-0a4f-4c7d-8e9f-3a4b5c6d7e8f';
const POST = '3e9c6f4b-1b5a-4d8e-9fa0-4b5c6d7e8f90';
const kept = {
  type: 'image',
  mediaId: 'kept-1',
  key: 'k',
  iv: 'i',
  mimeType: 'image/webp',
  size: 5,
};
const added = {
  type: 'image',
  mediaId: 'new-1',
  key: 'k',
  iv: 'i',
  mimeType: 'image/webp',
  size: 5,
};

interface Row {
  postId: string;
  userId: string | null;
  appliedAt: Date | null;
  retiredAt: Date | null;
}

function make() {
  const rows = new Map<string, Row>();
  const stored = {
    id: POST,
    authorId: 'a',
    markdown: 'saved text',
    media: [kept],
    createdAt: new Date(),
    publishedAt: new Date(),
  };
  const saved: Array<Record<string, unknown>> = [];
  const query = (sql: string, p: unknown[] = []) => {
    const id = String(p[0]);
    if (sql.includes('INSERT INTO queued_edit_ids')) {
      if (rows.has(id)) return Promise.resolve([]);
      const retired = sql.includes('"retiredAt") VALUES');
      rows.set(id, {
        postId: String(p[1]),
        userId: String(p[2]),
        appliedAt: null,
        retiredAt: retired ? new Date() : null,
      });
      return Promise.resolve([{ id }]);
    }
    if (sql.includes('FROM queued_edit_ids')) {
      const row = rows.get(id);
      return Promise.resolve(row ? [row] : []);
    }
    if (sql.includes('SET "appliedAt"')) {
      rows.get(id)!.appliedAt = new Date();
      return Promise.resolve([]);
    }
    if (sql.includes('SET "retiredAt"')) {
      rows.get(id)!.retiredAt ??= new Date();
      return Promise.resolve([]);
    }
    // The post's row lock (`SELECT 1 FROM posts ... FOR KEY SHARE`): the post exists.
    if (sql.startsWith('SELECT 1 FROM posts WHERE id = $1 FOR KEY SHARE')) {
      return Promise.resolve([{ '?column?': 1 }]);
    }
    return Promise.resolve(sql.includes('AS visible') ? [{ visible: true }] : []);
  };
  const postRepo = {
    create: jest.fn((data: Record<string, unknown>) => ({ ...data })),
    save: jest.fn((post: Record<string, unknown>) => {
      saved.push({ ...post });
      Object.assign(stored, post);
      return Promise.resolve({ ...post });
    }),
    findOne: jest.fn(() => Promise.resolve({ ...stored })),
    manager: {
      query: jest.fn(query),
      // A transaction that ends in a throw leaves nothing behind, as PostgreSQL does.
      transaction: jest.fn(async <T>(work: (m: unknown) => Promise<T>) => {
        const before = new Map([...rows].map(([k, v]) => [k, { ...v }]));
        try {
          return await work({ query, getRepository: () => postRepo });
        } catch (e) {
          rows.clear();
          before.forEach((v, k) => rows.set(k, v));
          throw e;
        }
      }),
    },
  };
  const retention = {
    release: jest.fn(),
    assertOwnMedia: jest.fn(),
    deleteWithdrawnMedia: jest.fn(() =>
      Promise.resolve({ deleted: 1, absent: 0, cited: 0, refused: 0, notTaken: [] })
    ),
  };
  const service = new PostsService(
    postRepo as unknown as Repository<Post>,
    {
      setex: jest.fn(),
      get: jest.fn(),
      deleteByPattern: jest.fn(() => Promise.resolve(0)),
      incr: jest.fn(() => Promise.resolve(1)),
    } as unknown as RedisService,
    {} as FollowsService,
    {
      isContentModerator: () => Promise.resolve(true),
      moderatedPostIds: (_u: string, ids: string[]) => Promise.resolve(new Set(ids)),
      mayModeratePost: () => Promise.resolve(true),
      mayActOnAny: () => Promise.resolve(new Set()),
    } as unknown as AssociationsService,
    { resolveMentionedUserIds: () => [] } as unknown as PostNotificationsService,
    retention as unknown as PostMediaRetentionService
  );
  return { service, rows, saved, retention };
}

const edit = { markdown: 'edited', media: [kept, added], editId: EDIT };

describe('PATCH of a queued edit', () => {
  it('applies once and marks its claim applied', async () => {
    const { service, rows, saved } = make();
    await service.updatePost(POST, 'a', edit);
    expect(saved).toHaveLength(1);
    expect(rows.get(EDIT)?.appliedAt).toBeInstanceOf(Date);
    expect(rows.get(EDIT)?.retiredAt).toBeNull();
  });

  it('answers a resend of an applied edit from the post, applying nothing twice', async () => {
    const { service, saved } = make();
    await service.updatePost(POST, 'a', edit);
    await service.updatePost(POST, 'a', { ...edit, markdown: 'a different body, same id' });
    expect(saved).toHaveLength(1);
  });

  it('M3 (order 1): a PATCH of a WITHDRAWN edit is a 410 and saves nothing', async () => {
    const { service, saved } = make();
    await service.withdrawEdit(POST, EDIT, 'a', ['new-1']);
    await expect(service.updatePost(POST, 'a', edit)).rejects.toThrow(GoneException);
    expect(saved).toHaveLength(0);
  });

  it("refuses (409) another writer's edit id and saves nothing", async () => {
    const { service, saved } = make();
    await service.withdrawEdit(POST, EDIT, 'someone-else', []);
    await expect(service.updatePost(POST, 'a', edit)).rejects.toThrow(ConflictException);
    expect(saved).toHaveLength(0);
  });

  it('a PATCH that fails leaves no claim behind, so the queue may send it again', async () => {
    const { service, rows } = make();
    const stale = { ...edit, base: { markdown: 'what it was written from', mediaIds: ['kept-1'] } };
    await expect(service.updatePost(POST, 'a', stale)).rejects.toThrow(ConflictException);
    expect(rows.size).toBe(0);
  });
});

describe('S1: a stale queued edit never overwrites a newer one', () => {
  it('refuses (409 POST_EDIT_STALE) when the text changed since, and saves nothing', async () => {
    const { service, saved } = make();
    const e = await service
      .updatePost(POST, 'a', {
        markdown: 'edited',
        editId: EDIT,
        base: { markdown: 'an older text', mediaIds: ['kept-1'] },
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toMatchObject({ code: 'POST_EDIT_STALE' });
    expect(saved).toHaveLength(0);
  });

  it('refuses when the media changed since', async () => {
    const { service } = make();
    await expect(
      service.updatePost(POST, 'a', {
        markdown: 'edited',
        editId: EDIT,
        base: { markdown: 'saved text', mediaIds: ['kept-1', 'another'] },
      })
    ).rejects.toThrow(ConflictException);
  });

  it('accepts an edit written from what the post still is', async () => {
    const { service, saved } = make();
    await service.updatePost(POST, 'a', {
      markdown: 'edited',
      editId: EDIT,
      base: { markdown: 'saved text', mediaIds: ['kept-1'] },
    });
    expect(saved).toHaveLength(1);
  });
});

describe('withdrawEdit', () => {
  it('M3 (order 2): an edit that LANDED answers landed, discards nothing, returns the post', async () => {
    const { service, retention } = make();
    await service.updatePost(POST, 'a', edit);
    const out = await service.withdrawEdit(POST, EDIT, 'a', ['new-1']);
    expect(out.landed).toBe(true);
    expect(out.post).toMatchObject({ id: POST, markdown: 'edited' });
    expect(retention.deleteWithdrawnMedia).not.toHaveBeenCalled();
  });

  it('an edit that never landed answers not landed and discards its media', async () => {
    const { service, retention, saved } = make();
    const out = await service.withdrawEdit(POST, EDIT, 'a', ['new-1']);
    expect(out).toMatchObject({ ok: true, landed: false, post: null });
    expect(retention.deleteWithdrawnMedia).toHaveBeenCalledWith('a', ['new-1']);
    expect(saved).toHaveLength(0);
  });

  it('is idempotent: asked again it answers not landed and still touches no post', async () => {
    const { service, saved } = make();
    await service.withdrawEdit(POST, EDIT, 'a', []);
    await expect(service.withdrawEdit(POST, EDIT, 'a', [])).resolves.toMatchObject({
      landed: false,
    });
    expect(saved).toHaveLength(0);
  });

  it("refuses (409) another writer's edit id", async () => {
    const { service } = make();
    await service.updatePost(POST, 'a', edit);
    await expect(service.withdrawEdit(POST, EDIT, 'mallory', [])).rejects.toThrow(
      ConflictException
    );
  });

  it('refuses (409) an id claimed for another post', async () => {
    const { service } = make();
    await service.updatePost(POST, 'a', edit);
    await expect(
      service.withdrawEdit('4f0d7a5c-2c6b-4e9f-8a01-5c6d7e8f9012', EDIT, 'a', [])
    ).rejects.toThrow(ConflictException);
  });
});
