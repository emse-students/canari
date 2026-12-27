// @vitest-environment happy-dom
/**
 * A POST DELETE AND A POST EDIT AS OWED WRITES (offline audit rows 16, 17): kept on the device before
 * the first attempt, sent once however many triggers fire, replayed after a kill under the account that
 * owes them, a delete of a post already gone settled, a refusal told (an edit keeps the typed text) and
 * the overlay that shows an owed edit on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ deletePost: vi.fn(), updatePost: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  deletePost: h.deletePost,
  updatePost: h.updatePost,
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
  oweWrite,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { onPostEdited } from '$lib/posts/postEdit';
import type { PostEntity } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import {
  applyOwedEditToPost,
  isPostDeleteOwed,
  OWED_POST_EDIT,
  postEditOwed,
  tapPostDelete,
  tapPostEdit,
} from './postChangeWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const refusal = (status: number, code: string | null = null) =>
  Promise.reject(new ApiRefusalError(status, code, `refused ${status}`));
const base = { markdown: 'old', mediaIds: [] as string[] };

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a post edit replayed after the post is gone', () => {
  it('settles quietly on a 404, with no toast and nothing left owed', async () => {
    h.updatePost.mockImplementationOnce(unreachable);
    expect((await tapPostEdit(ME, 'p1', { markdown: 'x', base })).result).toBe('pending');
    h.updatePost.mockReset().mockImplementationOnce(() => refusal(404));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('a post delete tapped with no network', () => {
  it('goes at once online', async () => {
    h.deletePost.mockResolvedValue({ ok: true });
    expect((await tapPostDelete(ME, 'p1')).result).toBe('sent');
    expect(h.deletePost).toHaveBeenCalledWith('p1');
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is kept, survives a kill, and is sent ONCE at the reconnect', async () => {
    h.deletePost.mockImplementationOnce(unreachable);
    expect((await tapPostDelete(ME, 'p1')).result).toBe('pending');
    expect(isPostDeleteOwed(ME, 'p1')).toBe(true);

    resetOwedWritesForTest(); // the kill: the ledger stays on the device
    registerOwedWriteHandlers();
    h.deletePost.mockReset().mockResolvedValue({ ok: true });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'session start');
    expect(h.deletePost).toHaveBeenCalledTimes(1);
    expect(isPostDeleteOwed(ME, 'p1')).toBe(false);
  });

  it('is settled when the post is already gone (404): idempotent by id', async () => {
    h.deletePost.mockImplementationOnce(() => refusal(404));
    expect((await tapPostDelete(ME, 'p1')).result).toBe('sent');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is refused for good on a 403: told, dropped, and the refusal handed back', async () => {
    h.deletePost.mockImplementationOnce(() => refusal(403));
    const tap = await tapPostDelete(ME, 'p1');
    expect(tap.result).toBe('dropped');
    expect(tap.refusal).toBeInstanceOf(ApiRefusalError);
    expect(h.showToast).toHaveBeenCalledWith(m.post_unable_to_delete_post(), 'error');
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('stays owed on a 503: a down server is not a verdict', async () => {
    h.deletePost.mockImplementationOnce(() => refusal(503));
    expect((await tapPostDelete(ME, 'p1')).result).toBe('pending');
    expect(isPostDeleteOwed(ME, 'p1')).toBe(true);
  });

  it('forgets the edit and the reaction owed for the same post', async () => {
    h.updatePost.mockImplementation(unreachable);
    h.deletePost.mockImplementation(unreachable);
    await tapPostEdit(ME, 'p1', { markdown: 'x', base });
    oweWrite(ME, {
      kind: 'post-reaction',
      target: 'p1',
      payload: { postId: 'p1', reactionType: 'like' },
    });
    await tapPostDelete(ME, 'p1');
    expect(listOwedWrites(ME).map((e) => e.kind)).toEqual(['post-delete']);
  });

  it('is never sent under another account', async () => {
    h.deletePost.mockImplementationOnce(unreachable);
    await tapPostDelete(ME, 'p1');
    setCurrentUserId('someone-else');
    h.deletePost.mockReset().mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.deletePost).not.toHaveBeenCalled();
    expect(isPostDeleteOwed(ME, 'p1')).toBe(true);
  });
});

describe('a post edit tapped with no network', () => {
  const heard: PostEntity[] = [];
  let stop = () => {};
  beforeEach(() => {
    heard.length = 0;
    stop = onPostEdited('p1', (u) => heard.push(u));
  });
  afterEach(() => stop());

  it('is sent online, and the cards hear the served post', async () => {
    h.updatePost.mockResolvedValue({ id: 'p1', markdown: 'new' });
    expect((await tapPostEdit(ME, 'p1', { markdown: 'new', base })).result).toBe('sent');
    expect(h.updatePost).toHaveBeenCalledWith('p1', { markdown: 'new', base });
    expect(heard).toEqual([{ id: 'p1', markdown: 'new' }]);
  });

  it('is kept, latest wins, and goes ONCE after a kill', async () => {
    h.updatePost.mockImplementation(unreachable);
    await tapPostEdit(ME, 'p1', { markdown: 'first', base });
    expect((await tapPostEdit(ME, 'p1', { markdown: 'second', base })).result).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.updatePost.mockReset().mockResolvedValue({ id: 'p1', markdown: 'second' });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    expect(h.updatePost).toHaveBeenCalledTimes(1);
    expect(h.updatePost).toHaveBeenCalledWith('p1', { markdown: 'second', base });
    expect(heard).toHaveLength(1);
  });

  it('a stale edit (409) is dropped: a live form gets the refusal, no toast', async () => {
    h.updatePost.mockImplementationOnce(() => refusal(409, 'POST_EDIT_STALE'));
    const tap = await tapPostEdit(ME, 'p1', { markdown: 'mine', base });
    expect(tap.result).toBe('dropped');
    expect((tap.refusal as ApiRefusalError).code).toBe('POST_EDIT_STALE');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('a refusal at a REPLAY is told with the typed text kept', async () => {
    h.updatePost.mockImplementationOnce(unreachable);
    await tapPostEdit(ME, 'p1', { markdown: 'my words', base });
    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.updatePost.mockReset().mockImplementation(() => refusal(409, 'POST_EDIT_STALE'));
    await flushOwedWrites(ME, 'session start');
    expect(h.showToast).toHaveBeenCalledWith(
      m.post_edit_not_applied({ text: 'my words' }),
      'error'
    );
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('lays the owed text and kept media over the served post, and nothing else', () => {
    const served = { id: 'p1', markdown: 'old', media: [], likes: 3 } as unknown as PostEntity;
    const media = [{ mediaId: 'm1' }];
    const e = oweWrite(ME, {
      kind: OWED_POST_EDIT,
      target: 'p1',
      payload: { postId: 'p1', update: { markdown: 'new', media, base } },
    });
    const shown = applyOwedEditToPost(served, postEditOwed(ME, 'p1'));
    expect(e.key).toBe('post-edit:p1');
    expect(shown).toMatchObject({ markdown: 'new', media, likes: 3 });
    expect(applyOwedEditToPost(served, [])).toBe(served);
  });
});
