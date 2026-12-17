// @vitest-environment happy-dom
/**
 * The comment writes of one surface, and the PAGING of its thread (`postCommentThread.svelte.ts`):
 * older threads are ADDED page by page from `GET /posts/:id/comments`, a held row is never replaced
 * by a page's copy, and a failure is said rather than swallowed.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { PostComment, PostEntity } from '$lib/posts/api';
import {
  addComment,
  deleteComment,
  fetchComments,
  editComment,
  hideComment,
  likeComment,
  restoreComment,
} from '$lib/posts/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { m } from '$lib/paraglide/messages';
import { PostCommentThread } from './postCommentThread.svelte';
import { queueComment } from '$lib/posts/publishQueue/queueWrites';
import { uploadCommentPicture } from '$lib/posts/commentPicture';
import { connectivity } from '$lib/stores/connectivity.svelte';
import {
  flushOwedWrites,
  registerOwedHandler,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import {
  deliverCommentDelete,
  deliverCommentEdit,
  deliverCommentLike,
  OWED_COMMENT_DELETE,
  OWED_COMMENT_EDIT,
  OWED_COMMENT_LIKE,
} from '$lib/posts/commentWritesOwed';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => toast);

vi.mock('$lib/moderation/muteCheck', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/moderation/muteCheck')>()),
  assertNotMuted: vi.fn().mockResolvedValue(undefined),
  cachedMuteStatus: () => null,
}));

vi.mock('$lib/posts/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/posts/api')>()),
  fetchComments: vi.fn(),
  addComment: vi.fn(),
  deleteComment: vi.fn(),
  likeComment: vi.fn(),
  editComment: vi.fn(),
  getPost: vi.fn().mockRejectedValue(new Error('not asked in this test')),
  hideComment: vi.fn(),
  restoreComment: vi.fn(),
}));

vi.mock('$lib/posts/publishQueue/queueWrites', () => ({ queueComment: vi.fn() }));

/** What `/api/version` says about the edit and comment routes: `true`, `false` or not known yet. */
const estate = vi.hoisted(() => ({ queuedWrites: true as boolean | null }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverQueuedWrites: () => estate.queuedWrites,
}));
vi.mock('$lib/posts/commentPicture', () => ({ uploadCommentPicture: vi.fn() }));

// The comment writes are OWED writes: the same three kinds the app registers at session start.
beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedHandler(OWED_COMMENT_LIKE, deliverCommentLike);
  registerOwedHandler(OWED_COMMENT_EDIT, deliverCommentEdit);
  registerOwedHandler(OWED_COMMENT_DELETE, deliverCommentDelete);
  toast.showToast.mockReset();
});
afterEach(() => resetOwedWritesForTest({ handlers: true }));

const c = (n: number): PostComment => ({
  id: `c${n}`,
  userId: 'bob',
  text: `${n}`,
  parentId: null,
  likes: [],
  createdAt: '2026-10-19T00:00:00Z',
});

/** A thread over a post held in a variable, with the rows the host sees written down. */
function threadOn(post: PostEntity) {
  const state = { held: post, rows: [] as PostComment[][], failures: [] as string[] };
  const thread = new PostCommentThread({
    userId: () => 'alice',
    read: () => state.held,
    write: (next) => {
      state.held = next;
      state.rows.push(next.comments ?? []);
    },
    begin: () => {},
    end: () => {},
    answered: () => {},
    fail: (message) => state.failures.push(message),
  });
  return { thread, state };
}

const served = (over: Partial<PostComment>): PostComment => ({ ...c(1), id: 'real', ...over });

it('an anonymous comment is drawn without the writer account, and sent as anonymous', async () => {
  vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({ anonymous: true }) });
  const { thread, state } = threadOn({
    id: 'p',
    comments: [],
    commentCount: 0,
  } as unknown as PostEntity);

  await thread.add('hello', undefined, () => {}, { kind: 'anonymous' });

  const pendingRow = state.rows[0][0];
  expect(pendingRow.anonymous).toBe(true);
  expect(pendingRow.userId).toBeUndefined();
  expect(addComment).toHaveBeenLastCalledWith('p', {
    id: expect.any(String),
    text: 'hello',
    parentId: undefined,
    media: undefined,
    anonymous: true,
  });
});

it('an association comment carries its card on the row and its id in the request', async () => {
  const association = { id: 'a1', name: 'BDE', slug: 'bde', logoUrl: null };
  vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({ association }) });
  const { thread, state } = threadOn({
    id: 'p',
    comments: [],
    commentCount: 0,
  } as unknown as PostEntity);

  await thread.add('hello', 'parent', () => {}, { kind: 'association', association });

  expect(state.rows[0][0].association).toEqual(association);
  expect(state.rows[0][0].userId).toBeUndefined();
  expect(addComment).toHaveBeenLastCalledWith('p', {
    id: expect.any(String),
    text: 'hello',
    parentId: 'parent',
    media: undefined,
    associationId: 'a1',
  });
});

it('a personal comment (the default) is drawn under the reader and sends no identity field', async () => {
  vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({ userId: 'alice' }) });
  const { thread, state } = threadOn({
    id: 'p',
    comments: [],
    commentCount: 0,
  } as unknown as PostEntity);

  await thread.add('hello', undefined, () => {});

  expect(state.rows[0][0].userId).toBe('alice');
  expect(state.rows[0][0].anonymous).toBeUndefined();
  expect(addComment).toHaveBeenLastCalledWith('p', {
    id: expect.any(String),
    text: 'hello',
    parentId: undefined,
    media: undefined,
  });
});

it("a delete applies the server's answer: the rows it took go, a tombstone replaces its row", async () => {
  // c1 answered by c2 (an institution's, kept) and c3 (taken), c3 answered by c4 (taken too): the
  // server decided it level by level; the thread does not guess from the rows it holds.
  const tombstone: PostComment = {
    id: 'c1',
    parentId: null,
    text: '',
    likes: [],
    createdAt: '2026-10-19T00:00:00Z',
    removedByModeration: true,
    canEdit: false,
    canDelete: false,
  };
  vi.mocked(deleteComment).mockResolvedValue({
    ok: true,
    removedIds: ['c3', 'c4'],
    tombstones: [tombstone],
    // c3 and c4 removed, c1 turned into a tombstone: three comments leave the count.
    countedOut: 3,
  });
  const rows = [
    c(1),
    { ...c(2), parentId: 'c1' },
    { ...c(3), parentId: 'c1' },
    { ...c(4), parentId: 'c3' },
  ];
  const { thread, state } = threadOn({
    id: 'p',
    comments: rows,
    commentCount: 4,
  } as unknown as PostEntity);

  await thread.remove('c1');

  expect(state.held.comments?.map((x) => x.id)).toEqual(['c1', 'c2']);
  expect(state.held.comments?.[0]).toEqual(tombstone);
  // c2 alone is still a comment; the tombstone is a row, never a count.
  expect(state.held.commentCount).toBe(1);
  expect(state.failures).toEqual([]);
});

it('a server older than the tombstone ({ ok: true } alone): the subtree goes, and the skew is warned', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(deleteComment).mockResolvedValue({ ok: true });
  const rows = [
    c(1),
    { ...c(2), parentId: 'c1' },
    { ...c(3), parentId: 'c2' },
    { ...c(4), parentId: null },
  ];
  const { thread, state } = threadOn({
    id: 'p',
    comments: rows,
    commentCount: 4,
  } as unknown as PostEntity);

  await thread.remove('c1');

  expect(state.held.comments?.map((x) => x.id)).toEqual(['c4']);
  expect(state.held.commentCount).toBe(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[VERSION-SKEW]'));
  warn.mockRestore();
});

describe('a comment moderation removed meanwhile (409 COMMENT_REMOVED_BY_MODERATION)', () => {
  const refusal = () =>
    new ApiRefusalError(
      409,
      'COMMENT_REMOVED_BY_MODERATION',
      'This comment was removed by moderation'
    );

  it('a reply to it is rolled back and said in its own words', async () => {
    vi.mocked(addComment).mockRejectedValueOnce(refusal());
    const { thread, state } = threadOn({
      id: 'p',
      comments: [c(1)],
      commentCount: 1,
    } as PostEntity);
    const outcome = await thread.add('hi', 'c1', () => {});
    expect(outcome).toBe('failed');
    expect(state.held.comments?.map((x) => x.id)).toEqual(['c1']);
    expect(state.held.commentCount).toBe(1);
    expect(state.failures).toEqual([m.post_comment_removed_by_moderation_refusal()]);
  });

  it('a heart on it is rolled back and said in its own words; a heart with no answer is KEPT', async () => {
    const { thread, state } = threadOn({
      id: 'p',
      comments: [c(1)],
      commentCount: 1,
    } as PostEntity);
    // No answer at all: the heart stays on screen and is owed, never rolled back and thrown away.
    vi.mocked(likeComment).mockRejectedValueOnce(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    await thread.like('c1');
    expect(state.held.comments?.[0].likes).toEqual(['alice']);
    expect(state.failures).toEqual([]);
    expect(toast.showToast).toHaveBeenCalledWith(m.post_comment_owed(), 'info');

    // The server's verdict: rolled back, told once (by the owed write, which also reaches a replay).
    toast.showToast.mockReset();
    vi.mocked(likeComment).mockRejectedValueOnce(refusal());
    await thread.like('c1'); // the second tap replaces the owed heart with its opposite, then is refused
    expect(state.held.comments?.[0].likes).toEqual(['alice']);
    expect(toast.showToast).toHaveBeenCalledWith(
      m.post_comment_removed_by_moderation_refusal(),
      'error'
    );
  });
});

describe('paging', () => {
  const withRows = (n: number, extra: Partial<PostComment> = {}) =>
    ({
      id: 'p',
      comments: Array.from({ length: n }, (_, i) => ({ ...c(i), ...extra })),
      commentCount: 50,
    }) as unknown as PostEntity;
  const page = (from: number, to: number, nextCursor: number | null, hasMore: boolean) => ({
    comments: Array.from({ length: to - from }, (_, i) => c(from + i)),
    nextCursor,
    hasMore,
  });

  it('adds the older threads of a page and goes on from where it ended', async () => {
    vi.mocked(fetchComments)
      .mockResolvedValueOnce(page(20, 25, 7, true))
      .mockResolvedValueOnce(page(25, 27, null, false));
    const { thread, state } = threadOn(withRows(20));

    await thread.loadMore();
    expect(state.held.comments).toHaveLength(25);
    expect(thread.hasMore).toBe(true);
    expect(fetchComments).toHaveBeenLastCalledWith('p', {
      cursor: undefined,
      limit: 20,
      order: 'recent',
    });

    await thread.loadMore();
    expect(state.held.comments).toHaveLength(27);
    expect(thread.hasMore).toBe(false);
    expect(fetchComments).toHaveBeenLastCalledWith('p', { cursor: 7, limit: 20, order: 'recent' });
  });

  it("never replaces a row it already holds with the page's copy", async () => {
    // A heart tapped on c0 is newer than the page that was already in flight for it.
    const held = withRows(2);
    held.comments![0] = { ...c(0), likes: ['alice'] };
    vi.mocked(fetchComments).mockResolvedValue({
      comments: [c(0), c(1), c(2)],
      nextCursor: null,
      hasMore: false,
    });
    const { thread, state } = threadOn(held);

    await thread.loadMore();

    expect(state.held.comments).toHaveLength(3);
    expect(state.held.comments![0].likes).toEqual(['alice']);
  });

  it('asks nothing more once the server said there is no more, or while a page is on its way', async () => {
    vi.mocked(fetchComments).mockClear();
    vi.mocked(fetchComments).mockResolvedValue(page(20, 21, null, false));
    const { thread } = threadOn(withRows(20));

    await Promise.all([thread.loadMore(), thread.loadMore()]);
    expect(fetchComments).toHaveBeenCalledTimes(1);

    await thread.loadMore();
    expect(fetchComments).toHaveBeenCalledTimes(1);
  });

  it('says a failure, keeps what is shown, and can be asked again', async () => {
    vi.mocked(fetchComments).mockRejectedValueOnce(new Error('offline'));
    const { thread, state } = threadOn(withRows(20));

    await thread.loadMore();

    expect(state.held.comments).toHaveLength(20);
    expect(state.failures).toHaveLength(1);
    expect(thread.loadingMore).toBe(false);
    expect(thread.hasMore).toBeUndefined();
  });

  it('does not bring back a comment removed while the page was in flight', async () => {
    let release!: (p: Awaited<ReturnType<typeof fetchComments>>) => void;
    vi.mocked(fetchComments).mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const { thread, state } = threadOn(withRows(20));

    const loading = thread.loadMore();
    // The deletion answers (here or on another surface) while the page, read before it, is out.
    thread.noteRemoved(['c25']);
    release({ comments: [c(24), c(25), c(26)], nextCursor: null, hasMore: false });
    await loading;

    const ids = (state.held.comments ?? []).map((row) => row.id);
    expect(ids).toContain('c24');
    expect(ids).toContain('c26');
    expect(ids).not.toContain('c25');
  });

  it('keeps the older rows it read when a fresher feed row replaces the newest few', async () => {
    vi.mocked(fetchComments).mockResolvedValueOnce(page(20, 25, null, false));
    const { thread, state } = threadOn(withRows(20));
    await thread.loadMore();
    expect(thread.hasPages).toBe(true);

    // The feed row: the newest three threads, one of them with a new heart.
    const adopted = withRows(3);
    adopted.comments![0] = { ...c(0), likes: ['zoe'] };
    const kept = thread.keepHeld(state.held, adopted);

    expect(kept.comments).toHaveLength(25);
    expect(kept.comments![0].likes).toEqual(['zoe']);
  });

  it('does not keep an older row that was removed meanwhile', async () => {
    vi.mocked(fetchComments).mockResolvedValueOnce(page(20, 25, null, false));
    const { thread, state } = threadOn(withRows(20));
    await thread.loadMore();
    thread.noteRemoved(['c22']);

    const kept = thread.keepHeld(state.held, withRows(3));

    expect((kept.comments ?? []).map((row) => row.id)).not.toContain('c22');
  });
});

it("a hide replaces the row with the server's answer and never moves the count; a restore does the same", async () => {
  const hiddenRow = served({ id: 'c1', hidden: true, hiddenBy: 'author', canRestore: true });
  vi.mocked(hideComment).mockResolvedValue({ ok: true, comment: hiddenRow });
  const { thread, state } = threadOn({
    id: 'p',
    comments: [{ ...c(1), canHide: true }, c(2)],
    commentCount: 2,
  } as unknown as PostEntity);

  await thread.setHidden('c1', true);

  expect(hideComment).toHaveBeenLastCalledWith('p', 'c1');
  expect(state.held.comments?.[0]).toEqual(hiddenRow);
  expect(state.held.comments?.[1]).toEqual(c(2));
  expect(state.held.commentCount).toBe(2);

  const shown = { ...c(1), canHide: true };
  vi.mocked(restoreComment).mockResolvedValue({ ok: true, comment: shown });
  await thread.setHidden('c1', false);
  expect(restoreComment).toHaveBeenLastCalledWith('p', 'c1');
  expect(state.held.comments?.[0]).toEqual(shown);
  expect(state.failures).toEqual([]);
});

it('a refused hide is said, and the row is left as it was', async () => {
  vi.mocked(hideComment).mockRejectedValue(new Error('boom'));
  const row = { ...c(1), canHide: true };
  const { thread, state } = threadOn({
    id: 'p',
    comments: [row],
    commentCount: 1,
  } as unknown as PostEntity);

  await thread.setHidden('c1', true);

  expect(state.failures).toEqual([m.post_unable_to_hide_comment()]);
  expect(state.held.comments?.[0]).toEqual(row);
});

describe('a comment with a picture goes through the publish queue', () => {
  const picture = {
    file: new File([new Uint8Array([1])], 'c.webp', { type: 'image/webp' }),
    dims: { width: 40, height: 30 },
  };

  it('is queued with its post, its text, its identity and its prepared picture - and draws no row', async () => {
    vi.mocked(queueComment).mockResolvedValue('comment-id');
    const { thread, state } = threadOn({
      id: 'p',
      comments: [],
      commentCount: 0,
    } as unknown as PostEntity);
    const clear = vi.fn();
    const outcome = await thread.send('nice', 'parent', picture, clear, { kind: 'anonymous' });
    expect(outcome).toBe('queued');
    expect(queueComment).toHaveBeenCalledWith('alice', {
      postId: 'p',
      payload: { text: 'nice', parentId: 'parent', anonymous: true },
      picture: picture.file,
      dims: picture.dims,
    });
    expect(clear).toHaveBeenCalledOnce();
    // The comment arrives when the queue lands it: nothing is drawn, nothing is sent here.
    expect(state.rows).toEqual([]);
    expect(addComment).not.toHaveBeenCalled();
  });

  it('a comment with no picture is still shown and sent as before', async () => {
    vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({}) });
    const { thread } = threadOn({
      id: 'p',
      comments: [],
      commentCount: 0,
    } as unknown as PostEntity);
    expect(await thread.send('hi', undefined, undefined, () => {})).toBe('sent');
    expect(queueComment).not.toHaveBeenCalled();
  });

  it('keeps the box and says why when the device could not hold it', async () => {
    vi.mocked(queueComment).mockRejectedValue(new Error('disk'));
    const { thread, state } = threadOn({
      id: 'p',
      comments: [],
      commentCount: 0,
    } as unknown as PostEntity);
    const clear = vi.fn();
    expect(await thread.send('nice', undefined, picture, clear)).toBe('failed');
    expect(clear).not.toHaveBeenCalled();
    expect(state.failures).toEqual([m.publish_queue_enqueue_error()]);
  });
});

describe('S2: a comment with a picture while the estate does not serve queuedWrites', () => {
  const picture = {
    file: new File([new Uint8Array([1])], 'c.webp', { type: 'image/webp' }),
    dims: { width: 40, height: 30 },
  };
  const ref = { type: 'image', mediaId: 'm1', key: 'k', iv: 'i', mimeType: 'image/webp', size: 1 };
  const post = () => ({ id: 'p', comments: [], commentCount: 0 }) as unknown as PostEntity;

  for (const known of [false, null] as const) {
    it(`uploads the picture itself and sends the comment with it (queuedWrites ${String(known)})`, async () => {
      estate.queuedWrites = known;
      vi.mocked(queueComment).mockClear();
      vi.mocked(uploadCommentPicture).mockResolvedValue(ref as never);
      vi.mocked(addComment).mockResolvedValue({
        ok: true,
        comment: served({ media: ref as never }),
      });
      const { thread } = threadOn(post());
      expect(await thread.send('nice', undefined, picture, () => {})).toBe('sent');
      expect(uploadCommentPicture).toHaveBeenCalledWith(picture);
      expect(vi.mocked(addComment).mock.calls.at(-1)![1]).toMatchObject({
        text: 'nice',
        media: ref,
      });
      // Never the queue, and never a send of the capability the estate has not advertised.
      expect(queueComment).not.toHaveBeenCalled();
    });
  }

  it('says why and sends nothing when the picture could not go up', async () => {
    estate.queuedWrites = false;
    vi.mocked(addComment).mockClear();
    vi.mocked(uploadCommentPicture).mockRejectedValue(new Error('offline'));
    const { thread, state } = threadOn(post());
    const clear = vi.fn();
    expect(await thread.send('nice', undefined, picture, clear)).toBe('failed');
    expect(clear).not.toHaveBeenCalled();
    expect(addComment).not.toHaveBeenCalled();
    expect(state.failures).toEqual([m.post_comment_media_error()]);
    estate.queuedWrites = true;
  });
});

it('a reply to a reply carries the comment answered, on the row and in the request', async () => {
  vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({ userId: 'alice' }) });
  const { thread, state } = threadOn({
    id: 'p',
    comments: [],
    commentCount: 0,
  } as unknown as PostEntity);

  await thread.add('hi', 'root', () => {}, undefined, undefined, 'reply-1');

  expect(state.rows[0][0].replyToId).toBe('reply-1');
  expect(addComment).toHaveBeenLastCalledWith('p', {
    id: expect.any(String),
    text: 'hi',
    parentId: 'root',
    replyToId: 'reply-1',
    media: undefined,
  });
});

describe('a comment of text tapped offline, or that got no answer, is owed - never handed back', () => {
  const post = () => ({ id: 'p', comments: [], commentCount: 0 }) as unknown as PostEntity;

  it('is sent under a client id the queue would reuse', async () => {
    estate.queuedWrites = true;
    vi.mocked(addComment).mockResolvedValue({ ok: true, comment: served({}) });
    const { thread } = threadOn(post());
    await thread.add('hi', undefined, () => {});
    expect(vi.mocked(addComment).mock.calls.at(-1)![1].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('known offline: nothing is asked of the network, it is queued with the same shape and draws no row', async () => {
    estate.queuedWrites = true;
    vi.mocked(addComment).mockClear();
    vi.mocked(queueComment).mockReset().mockResolvedValue('id');
    const offline = vi.spyOn(connectivity, 'isOffline', 'get').mockReturnValue(true);
    const { thread, state } = threadOn(post());
    const clear = vi.fn();
    expect(await thread.add('hi', 'parent', clear, { kind: 'anonymous' }, undefined, 'r1')).toBe(
      'queued'
    );
    offline.mockRestore();
    expect(addComment).not.toHaveBeenCalled();
    expect(queueComment).toHaveBeenCalledWith('alice', {
      postId: 'p',
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      payload: { text: 'hi', parentId: 'parent', replyToId: 'r1', anonymous: true },
    });
    expect(clear).toHaveBeenCalledOnce();
    expect(state.held.comments).toEqual([]);
    expect(state.held.commentCount).toBe(0);
    expect(state.failures).toEqual([]);
  });

  it('known offline: the box is emptied only AFTER the queue holds the record, and kept if it cannot', async () => {
    estate.queuedWrites = true;
    const offline = vi.spyOn(connectivity, 'isOffline', 'get').mockReturnValue(true);
    const order: string[] = [];
    vi.mocked(queueComment)
      .mockReset()
      .mockImplementation(async () => {
        order.push('queued');
        return 'id';
      });
    const { thread } = threadOn(post());
    await thread.add('hi', undefined, () => order.push('cleared'));
    expect(order).toEqual(['queued', 'cleared']);
    vi.mocked(queueComment).mockReset().mockRejectedValue(new Error('disk'));
    const clear = vi.fn();
    expect(await threadOn(post()).thread.add('hi', undefined, clear)).toBe('failed');
    offline.mockRestore();
    expect(clear).not.toHaveBeenCalled();
  });

  it('no answer (a transport failure): queued under the SAME id the request carried', async () => {
    estate.queuedWrites = true;
    vi.mocked(queueComment).mockReset().mockResolvedValue('id');
    vi.mocked(addComment).mockRejectedValue(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    const { thread, state } = threadOn(post());
    expect(await thread.add('hi', undefined, () => {})).toBe('queued');
    const sent = vi.mocked(addComment).mock.calls.at(-1)![1].id;
    expect(vi.mocked(queueComment).mock.calls.at(-1)![1].id).toBe(sent);
    expect(state.held.comments).toEqual([]);
    expect(state.failures).toEqual([]);
  });

  it('a refusal (an answer) is still rolled back and said, never queued', async () => {
    estate.queuedWrites = true;
    vi.mocked(queueComment).mockReset();
    vi.mocked(addComment).mockRejectedValue(new ApiRefusalError(403, 'FORBIDDEN', 'no'));
    const { thread, state } = threadOn(post());
    expect(await thread.add('hi', undefined, () => {})).toBe('failed');
    expect(queueComment).not.toHaveBeenCalled();
    expect(state.failures).toHaveLength(1);
  });

  it('a device that cannot hold it hands the text back and says why', async () => {
    estate.queuedWrites = true;
    vi.mocked(queueComment).mockReset().mockRejectedValue(new Error('disk'));
    vi.mocked(addComment).mockRejectedValue(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    const { thread, state } = threadOn(post());
    expect(await thread.add('hi', undefined, () => {})).toBe('failed');
    expect(state.held.comments).toEqual([]);
    expect(state.failures).toEqual([m.publish_queue_enqueue_error()]);
  });

  it('an estate that does not serve queuedWrites keeps the old behaviour: no id, rolled back and said', async () => {
    estate.queuedWrites = false;
    vi.mocked(queueComment).mockReset();
    vi.mocked(addComment).mockRejectedValue(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    const { thread, state } = threadOn(post());
    expect(await thread.add('hi', undefined, () => {})).toBe('failed');
    expect(vi.mocked(addComment).mock.calls.at(-1)![1]).not.toHaveProperty('id');
    expect(queueComment).not.toHaveBeenCalled();
    expect(state.failures).toHaveLength(1);
    estate.queuedWrites = true;
  });
});

describe('an edit and a delete are owed writes', () => {
  const noAnswer = () => new TransportFailureError(new TypeError('Failed to fetch'));
  const post = () =>
    ({
      id: 'p',
      comments: [c(1), { ...c(2), parentId: 'c1' }],
      commentCount: 2,
    }) as unknown as PostEntity;

  it('an edit with no answer shows the new text and is kept; a refused one puts the old text back', async () => {
    const { thread, state } = threadOn(post());
    vi.mocked(editComment).mockRejectedValueOnce(noAnswer());
    await thread.edit('c1', 'new');
    expect(state.held.comments?.[0].text).toBe('new');
    expect(state.failures).toEqual([]);
    expect(toast.showToast).toHaveBeenCalledWith(m.post_comment_owed(), 'info');

    vi.mocked(editComment).mockRejectedValueOnce(new ApiRefusalError(403, null, 'no'));
    await thread.edit('c1', 'refused text');
    expect(state.held.comments?.[0].text).toBe('new');
    // The typed text is in the sentence the reader is told.
    expect(toast.showToast).toHaveBeenCalledWith(
      m.post_comment_edit_not_applied({ text: 'refused text' }),
      'error'
    );
  });

  it('a delete with no answer takes the rows off the screen and leaves the count to the answer', async () => {
    const { thread, state } = threadOn(post());
    vi.mocked(deleteComment).mockRejectedValueOnce(noAnswer());
    await thread.remove('c1');
    expect(state.held.comments).toEqual([]);
    expect(state.held.commentCount).toBe(2);
    // A live delete sends no precondition; the replay at the reconnect carries what this device held.
    expect(deleteComment).toHaveBeenLastCalledWith('p', 'c1', {});
    vi.mocked(deleteComment).mockResolvedValue({
      ok: true,
      removedIds: ['c1', 'c2'],
      countedOut: 2,
    });
    await flushOwedWrites('alice', 'reconnect');
    expect(deleteComment).toHaveBeenLastCalledWith('p', 'c1', { seenReplyIds: ['c2'] });
  });

  it('a delete the server refuses brings the rows back and says why', async () => {
    const { thread, state } = threadOn(post());
    vi.mocked(deleteComment).mockRejectedValueOnce(
      new ApiRefusalError(409, 'COMMENT_CHANGED', 'changed')
    );
    await thread.remove('c1');
    expect(state.held.comments?.map((x) => x.id)).toEqual(['c1', 'c2']);
    expect(toast.showToast).toHaveBeenCalledWith(m.post_comment_delete_changed(), 'error');
  });
});
