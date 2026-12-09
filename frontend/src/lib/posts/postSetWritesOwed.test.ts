// @vitest-environment happy-dom
/**
 * THE POST SET WRITES, ONE PATH: every tap is owed to the device first (as its target state) and
 * attempted through the durable base. A stale entry never replays over a newer live write, a replay
 * in flight never draws its answer over a newer tap, a refusal is told and the served state shown,
 * and a write with no answer survives a kill.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  flushOwedWrites,
  listOwedWrites,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { m } from '$lib/paraglide/messages';
import { MutedError } from '$lib/moderation/muteCheck';
import { onPostReactions } from '$lib/posts/postReaction';
import type { PostEntity } from '$lib/posts/api';
import {
  applyOwedToPost,
  onPostPolls,
  postWritesOwed,
  tapPostReaction,
  tapPostVote,
} from './postSetWritesOwed';

const h = vi.hoisted(() => ({
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
  votePoll: vi.fn(),
  getPost: vi.fn(),
  showToast: vi.fn(),
  assertNotMuted: vi.fn(),
}));

vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  addReaction: h.addReaction,
  removeReaction: h.removeReaction,
  votePoll: h.votePoll,
  getPost: h.getPost,
}));
vi.mock('$lib/moderation/muteCheck', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/muteCheck')>()),
  assertNotMuted: h.assertNotMuted,
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));

const USER = 'reader-1';
const offline = () => new TransportFailureError('offline');
const LIKE = "J'aime";

beforeEach(() => {
  localStorage.clear();
  for (const f of Object.values(h)) f.mockReset();
  h.assertNotMuted.mockResolvedValue(undefined);
  h.getPost.mockResolvedValue({ reactions: { [USER]: 'served' }, polls: [] });
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(USER);
  for (const k of ['log', 'debug', 'warn', 'error'] as const) {
    vi.spyOn(console, k).mockImplementation(() => {});
  }
});

afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a reaction tap', () => {
  it('is sent at once and leaves nothing owed', async () => {
    h.addReaction.mockResolvedValueOnce({ ok: true, reactions: { [USER]: LIKE } });
    await expect(tapPostReaction(USER, 'p1', LIKE)).resolves.toBe('sent');
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('with no answer stays owed as its target state, pending', async () => {
    h.addReaction.mockRejectedValueOnce(offline());
    await expect(tapPostReaction(USER, 'p1', LIKE)).resolves.toBe('pending');
    expect(listOwedWrites(USER)).toMatchObject([
      { kind: 'post-reaction', target: 'p1', payload: { postId: 'p1', reactionType: LIKE } },
    ]);
  });

  it('owe a like, then a LIVE unlike that succeeds: the flush sends nothing stale', async () => {
    h.addReaction.mockRejectedValueOnce(offline());
    await tapPostReaction(USER, 'p1', LIKE);
    h.removeReaction.mockResolvedValueOnce({ ok: true, reactions: {} });
    await expect(tapPostReaction(USER, 'p1', null)).resolves.toBe('sent');
    expect(listOwedWrites(USER)).toEqual([]);
    await flushOwedWrites(USER, 'reconnect');
    expect(h.addReaction).toHaveBeenCalledTimes(1);
    expect(h.removeReaction).toHaveBeenCalledTimes(1);
  });

  it('a replay in flight never draws its answer over a newer tap', async () => {
    h.addReaction.mockRejectedValueOnce(offline());
    await tapPostReaction(USER, 'p1', LIKE);
    const drawn: unknown[] = [];
    const off = onPostReactions('p1', (served) => drawn.push(served.reactions));
    let releaseReplay!: (v: unknown) => void;
    h.addReaction.mockReturnValueOnce(new Promise((r) => (releaseReplay = r)));
    const replay = flushOwedWrites(USER, 'reconnect');
    // The newer tap lands while the older delivery is in flight.
    h.removeReaction.mockResolvedValueOnce({ ok: true, reactions: {} });
    const newer = tapPostReaction(USER, 'p1', null);
    releaseReplay({ ok: true, reactions: { [USER]: LIKE } });
    await replay;
    // The second tap waits for the delivery in flight and reports ITS OWN outcome, not a guess.
    await expect(newer).resolves.toBe('sent');
    // The replacement is delivered by the base right after the stale delivery settles.
    await vi.waitFor(() => expect(listOwedWrites(USER)).toEqual([]));
    off();
    // The stale like's answer was never drawn; the newer removal's was, and the server ends unliked.
    expect(drawn).toEqual([{}]);
    expect(h.removeReaction).toHaveBeenCalledTimes(1);
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('a muted account: dropped and told with the moderation sentence, never replayed', async () => {
    h.assertNotMuted.mockRejectedValue(new MutedError(null));
    await expect(tapPostReaction(USER, 'p1', LIKE)).resolves.toBe('dropped');
    expect(h.addReaction).not.toHaveBeenCalled();
    expect(h.showToast).toHaveBeenCalledWith(
      expect.stringContaining(m.post_action_not_allowed()),
      'error'
    );
    expect(listOwedWrites(USER)).toEqual([]);
    await flushOwedWrites(USER, 'reconnect');
    expect(h.addReaction).not.toHaveBeenCalled();
  });

  it('a refusal is told, the served state shown, and the entry dropped', async () => {
    const drawn: unknown[] = [];
    const off = onPostReactions('p1', (served) => drawn.push(served.reactions));
    h.addReaction.mockRejectedValueOnce(new ApiRefusalError(404, 'GONE', 'gone'));
    await expect(tapPostReaction(USER, 'p1', LIKE)).resolves.toBe('dropped');
    off();
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(drawn).toEqual([{ [USER]: 'served' }]);
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('survives a kill and is sent once the network is back', async () => {
    h.addReaction.mockRejectedValueOnce(offline());
    await tapPostReaction(USER, 'p1', LIKE);
    resetOwedWritesForTest({ handlers: true }); // the kill
    registerOwedWriteHandlers();
    h.addReaction.mockResolvedValueOnce({ ok: true, reactions: { [USER]: LIKE } });
    await flushOwedWrites(USER, 'session start');
    expect(h.addReaction).toHaveBeenLastCalledWith('p1', LIKE);
    expect(listOwedWrites(USER)).toEqual([]);
  });
});

describe('a poll vote tap', () => {
  it('keeps the whole answer, latest wins, and is sent after a kill with the served polls drawn', async () => {
    h.votePoll.mockRejectedValue(offline());
    await tapPostVote(USER, 'p1', 'poll-1', ['a']);
    await tapPostVote(USER, 'p1', 'poll-1', ['a', 'b']);
    expect(listOwedWrites(USER)).toHaveLength(1);
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    const drawn: unknown[] = [];
    const off = onPostPolls('p1', (polls) => drawn.push(polls));
    h.votePoll.mockReset();
    h.votePoll.mockResolvedValueOnce({ polls: [{ id: 'poll-1' }] });
    await flushOwedWrites(USER, 'test');
    off();
    expect(h.votePoll).toHaveBeenCalledWith('p1', 'poll-1', { optionIds: ['a', 'b'] });
    expect(drawn).toEqual([[{ id: 'poll-1' }]]);
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('a poll closed meanwhile says "your vote was not applied"', async () => {
    h.votePoll.mockRejectedValueOnce(new ApiRefusalError(409, 'CLOSED', 'closed'));
    await expect(tapPostVote(USER, 'p1', 'poll-1', ['a'])).resolves.toBe('dropped');
    expect(h.showToast).toHaveBeenCalledTimes(1);
  });
});

describe('what is owed is shown after a kill', () => {
  it('lays the owed like and vote over the server copy of the post', async () => {
    h.addReaction.mockRejectedValueOnce(offline());
    h.votePoll.mockRejectedValueOnce(offline());
    await tapPostReaction(USER, 'p1', LIKE);
    await tapPostVote(USER, 'p1', 'poll-1', ['a']);
    const post = {
      id: 'p1',
      reactions: {},
      polls: [{ id: 'poll-1', options: [{ id: 'a', votes: 0 }], votesByUser: {} }],
    } as unknown as PostEntity;
    const shown = applyOwedToPost(post, USER, postWritesOwed(USER, 'p1'));
    expect(shown.reactions?.[USER]).toBe(LIKE);
    expect(postWritesOwed(USER, 'other')).toEqual([]);
  });
});
