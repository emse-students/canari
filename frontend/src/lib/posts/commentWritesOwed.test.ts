// @vitest-environment happy-dom
/**
 * THE COMMENT LIKE, EDIT AND DELETE AS OWED WRITES (offline audit rows 21, 41): kept on the device
 * before the first attempt, sent once however many times a trigger fires, replayed after a kill under
 * the account that owes them and no other, a refusal told with the typed text kept, and a delete that
 * met replies its writer never saw refused rather than sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({
  likeComment: vi.fn(),
  editComment: vi.fn(),
  deleteComment: vi.fn(),
  getPost: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  likeComment: h.likeComment,
  editComment: h.editComment,
  deleteComment: h.deleteComment,
  getPost: h.getPost,
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: vi.fn(),
}));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  listOwedWrites,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { onPostComments } from '$lib/posts/commentBus';
import type { CommentChange } from '$lib/posts/commentChange';
import type { PostComment, PostEntity } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import {
  applyOwedCommentsToPost,
  commentWritesOwed,
  tapCommentDelete,
  tapCommentEdit,
  tapCommentLike,
} from './commentWritesOwed';

const ME = 'Member-1';
const row = (id: string, over: Partial<PostComment> = {}): PostComment => ({
  id,
  userId: 'someone',
  text: id,
  parentId: null,
  likes: [],
  createdAt: '2026-12-01T00:00:00Z',
  ...over,
});
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));

let heard: CommentChange[] = [];
let stopListening = () => {};

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  h.getPost.mockResolvedValue({ id: 'p1', comments: [row('c1')] });
  heard = [];
  stopListening = onPostComments('p1', (change) => heard.push(change));
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  stopListening();
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a comment like', () => {
  it('goes at once online, as the STATE wanted, and the served row reaches the tap', async () => {
    h.likeComment.mockResolvedValue({ ok: true, comment: row('c1', { likes: [ME] }) });
    const served = vi.fn();
    expect(await tapCommentLike(ME, 'p1', 'c1', true, served)).toBe('sent');
    expect(h.likeComment).toHaveBeenCalledWith('p1', 'c1', true);
    expect(served).toHaveBeenCalledWith(row('c1', { likes: [ME] }));
    expect(listOwedWrites(ME)).toEqual([]);
    expect(heard).toEqual([]); // the tap applies it itself: announcing too would apply it twice
  });

  it('offline stays owed, survives a kill, and goes once at the reconnect', async () => {
    h.likeComment.mockImplementationOnce(unreachable);
    expect(await tapCommentLike(ME, 'p1', 'c1', true, vi.fn())).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    resetOwedWritesForTest(); // the kill: every page-life fact gone, the ledger stays on the device
    registerOwedWriteHandlers();
    h.likeComment.mockResolvedValue({ ok: true, comment: row('c1', { likes: [ME] }) });
    await flushOwedWrites(ME, 'session start');
    expect(h.likeComment).toHaveBeenCalledTimes(2);
    expect(h.likeComment).toHaveBeenLastCalledWith('p1', 'c1', true);
    expect(listOwedWrites(ME)).toEqual([]);
    // Nobody waited for this delivery: the channel carries the served row to every surface.
    expect(heard).toEqual([{ kind: 'upsert', comment: row('c1', { likes: [ME] }) }]);
  });

  it('a double delivery (two triggers at once, then a third) sends ONE request', async () => {
    h.likeComment.mockImplementationOnce(unreachable);
    await tapCommentLike(ME, 'p1', 'c1', true, vi.fn());
    h.likeComment.mockReset().mockImplementation(async () => {
      await Promise.resolve();
      return { ok: true, comment: row('c1', { likes: [ME] }) };
    });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'reconnect again');
    expect(h.likeComment).toHaveBeenCalledTimes(1);
  });

  it('a later tap on the same comment replaces the owed state: the last one is the only one sent', async () => {
    h.likeComment.mockImplementation(unreachable);
    await tapCommentLike(ME, 'p1', 'c1', true, vi.fn());
    await tapCommentLike(ME, 'p1', 'c1', false, vi.fn());
    expect(listOwedWrites(ME)).toHaveLength(1);
    h.likeComment.mockReset().mockResolvedValue({ ok: true, comment: row('c1') });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.likeComment).toHaveBeenCalledTimes(1);
    expect(h.likeComment).toHaveBeenCalledWith('p1', 'c1', false);
  });

  it('a refusal is told, the entry dropped, and the server copy of the comment shown', async () => {
    h.likeComment.mockRejectedValue(new ApiRefusalError(403, null, 'no'));
    expect(await tapCommentLike(ME, 'p1', 'c1', true, vi.fn())).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(m.post_comment_like_not_applied(), 'error');
    expect(listOwedWrites(ME)).toEqual([]);
    await vi.waitFor(() => expect(heard).toEqual([{ kind: 'upsert', comment: row('c1') }]));
  });

  it('a 401 is not a verdict: the entry stays for the next session, nothing is told', async () => {
    h.likeComment.mockRejectedValue(new ApiRefusalError(401, null, 'expired'));
    expect(await tapCommentLike(ME, 'p1', 'c1', true, vi.fn())).toBe('pending');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });
});

describe('another account', () => {
  it('never sends or shows the writes of the account that owes them', async () => {
    h.likeComment.mockImplementationOnce(unreachable);
    await tapCommentLike(ME, 'p1', 'c1', true, vi.fn());
    h.likeComment.mockReset();

    setCurrentUserId('Member-2'); // an account switch
    await flushOwedWrites(ME, 'session start');
    expect(h.likeComment).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
    expect(commentWritesOwed('Member-2', 'p1')).toEqual([]);

    setCurrentUserId(null); // a sign-out
    await flushOwedWrites(ME, 'foreground');
    expect(h.likeComment).not.toHaveBeenCalled();
  });

  it('lays the writes over the owner`s copy only', () => {
    const post = { id: 'p1', comments: [row('c1')] } as unknown as PostEntity;
    const owed = [
      {
        key: 'comment-like:p1:c1',
        kind: 'comment-like',
        target: 'p1:c1',
        clientId: 'x',
        payload: { postId: 'p1', commentId: 'c1', liked: true },
      },
    ];
    expect(applyOwedCommentsToPost(post, ME, owed).comments?.[0].likes).toEqual([ME]);
    expect(commentWritesOwed('Member-2', 'p1')).toEqual([]);
  });
});

describe('a comment edit', () => {
  it('is sent once with the whole new text, latest wins, and kept across a kill', async () => {
    h.editComment.mockImplementation(unreachable);
    await tapCommentEdit(ME, 'p1', 'c1', 'first', vi.fn());
    await tapCommentEdit(ME, 'p1', 'c1', 'second', vi.fn());
    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.editComment
      .mockReset()
      .mockResolvedValue({ ok: true, comment: row('c1', { text: 'second' }) });
    await flushOwedWrites(ME, 'session start');
    await flushOwedWrites(ME, 'reconnect');
    expect(h.editComment).toHaveBeenCalledTimes(1);
    expect(h.editComment).toHaveBeenCalledWith('p1', 'c1', 'second');
  });

  it('a refusal is told WITH the typed text, which is never lost', async () => {
    h.editComment.mockRejectedValue(new ApiRefusalError(403, null, 'not yours'));
    expect(await tapCommentEdit(ME, 'p1', 'c1', 'my careful text', vi.fn())).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(
      m.post_comment_edit_not_applied({ text: 'my careful text' }),
      'error'
    );
    expect(m.post_comment_edit_not_applied({ text: 'my careful text' })).toContain(
      'my careful text'
    );
  });
});

const held = { seenReplyIds: ['r1'], rowIds: ['c1', 'r1'], counted: 2 };

describe('a comment delete', () => {
  it('a LIVE delete sends no precondition: it behaves as it always did', async () => {
    h.deleteComment.mockResolvedValue({ ok: true, removedIds: ['c1', 'r1'], countedOut: 2 });
    const served = vi.fn();
    expect(await tapCommentDelete(ME, 'p1', 'c1', held, served)).toBe('sent');
    expect(h.deleteComment).toHaveBeenCalledWith('p1', 'c1', {});
    expect(served).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([]);
  });

  it('a REPLAYED delete carries the replies its writer saw', async () => {
    h.deleteComment.mockImplementationOnce(unreachable);
    expect(await tapCommentDelete(ME, 'p1', 'c1', held, vi.fn())).toBe('pending');
    h.deleteComment
      .mockReset()
      .mockResolvedValue({ ok: true, removedIds: ['c1', 'r1'], countedOut: 2 });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.deleteComment).toHaveBeenCalledWith('p1', 'c1', { seenReplyIds: ['r1'] });
  });

  it('a comment already gone (404) is settled, and the count this device knew is applied', async () => {
    h.deleteComment.mockImplementationOnce(unreachable);
    await tapCommentDelete(ME, 'p1', 'c1', held, vi.fn());
    h.deleteComment.mockReset().mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
    expect(heard).toEqual([{ kind: 'remove', ids: ['c1', 'r1'], count: 2 }]);
  });

  it('a live 404 hands the tap the same count', async () => {
    h.deleteComment.mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    const served = vi.fn();
    expect(await tapCommentDelete(ME, 'p1', 'c1', held, served)).toBe('sent');
    expect(served).toHaveBeenCalledWith({ ok: true, removedIds: ['c1', 'r1'], countedOut: 2 });
  });

  it('a replay that meets replies its writer never saw is NOT sent through: told, dropped, server copy shown', async () => {
    h.deleteComment.mockImplementationOnce(unreachable);
    await tapCommentDelete(ME, 'p1', 'c1', held, vi.fn());
    h.deleteComment
      .mockReset()
      .mockRejectedValue(new ApiRefusalError(409, 'COMMENT_CHANGED', 'changed'));
    await flushOwedWrites(ME, 'reconnect');
    expect(h.showToast).toHaveBeenCalledWith(m.post_comment_delete_changed(), 'error');
    expect(listOwedWrites(ME)).toEqual([]);
    await vi.waitFor(() => expect(heard).toEqual([{ kind: 'upsert', comment: row('c1') }]));
  });

  it('offline it is kept, replays after a kill, and announces the server`s own answer', async () => {
    h.deleteComment.mockImplementationOnce(unreachable);
    expect(await tapCommentDelete(ME, 'p1', 'c1', held, vi.fn())).toBe('pending');
    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.deleteComment.mockResolvedValue({ ok: true, removedIds: ['c1', 'c2'], countedOut: 2 });
    await flushOwedWrites(ME, 'session start');
    await flushOwedWrites(ME, 'reconnect');
    expect(h.deleteComment).toHaveBeenCalledTimes(2);
    expect(heard).toEqual([{ kind: 'remove', ids: ['c1', 'c2'], count: 2 }]);
  });

  it('forgets the edit and the heart owed for the comment: they could only be refused', async () => {
    h.editComment.mockImplementation(unreachable);
    h.likeComment.mockImplementation(unreachable);
    h.deleteComment.mockImplementation(unreachable);
    await tapCommentEdit(ME, 'p1', 'c1', 'x', vi.fn());
    await tapCommentLike(ME, 'p1', 'c1', true, vi.fn());
    await tapCommentDelete(ME, 'p1', 'c1', held, vi.fn());
    expect(listOwedWrites(ME).map((e) => e.kind)).toEqual(['comment-delete']);
  });

  it('is laid over the copy: the comment and its replies are gone from the screen', () => {
    const post = {
      id: 'p1',
      comments: [row('c1'), row('c2', { parentId: 'c1' }), row('c3')],
    } as unknown as PostEntity;
    const out = applyOwedCommentsToPost(post, ME, [
      {
        key: 'comment-delete:p1:c1',
        kind: 'comment-delete',
        target: 'p1:c1',
        clientId: 'y',
        payload: { postId: 'p1', commentId: 'c1', ...held },
      },
    ]);
    expect(out.comments?.map((c) => c.id)).toEqual(['c3']);
  });
});
