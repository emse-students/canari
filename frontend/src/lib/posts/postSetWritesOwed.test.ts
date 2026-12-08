// @vitest-environment happy-dom
/**
 * A REACTION OR A POLL VOTE THAT MET NO ANSWER IS OWED, NOT THROWN AWAY: kept on the device as its
 * target state (latest wins), delivered once the network is back - also after a kill - and told when
 * the server refuses it on replay. An ANSWER (a refusal) is not owed.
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
import { oweReactionOnNoAnswer, oweVoteOnNoAnswer } from './postSetWritesOwed';

const h = vi.hoisted(() => ({
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
  votePoll: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  addReaction: h.addReaction,
  removeReaction: h.removeReaction,
  votePoll: h.votePoll,
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));

const USER = 'reader-1';
const offline = () => new TransportFailureError('offline');

beforeEach(() => {
  localStorage.clear();
  for (const f of Object.values(h)) f.mockReset();
  resetOwedWritesForTest({ handlers: true });
  setCurrentUserId(USER);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a reaction with no answer', () => {
  it('is owed as its target state, and a later tap on the same post replaces it', () => {
    expect(oweReactionOnNoAnswer(offline(), 'post-1', "J'aime")).toBe(true);
    expect(oweReactionOnNoAnswer(offline(), 'post-1', null)).toBe(true);
    expect(listOwedWrites(USER)).toMatchObject([
      {
        kind: 'post-reaction',
        target: 'post-1',
        payload: { postId: 'post-1', reactionType: null },
      },
    ]);
  });

  it('is NOT owed when the server answered (a refusal rolls back)', () => {
    expect(
      oweReactionOnNoAnswer(new ApiRefusalError(403, 'REFUSED', 'no'), 'post-1', "J'aime")
    ).toBe(false);
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('survives a kill and is sent once the network is back', async () => {
    oweReactionOnNoAnswer(offline(), 'post-1', "J'aime");
    resetOwedWritesForTest({ handlers: true }); // the kill
    registerOwedWriteHandlers();
    h.addReaction.mockResolvedValueOnce({ ok: true, reactions: { [USER]: "J'aime" } });
    await flushOwedWrites(USER, 'test');
    expect(h.addReaction).toHaveBeenCalledWith('post-1', "J'aime");
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('a taken-back reaction is delivered as a removal', async () => {
    oweReactionOnNoAnswer(offline(), 'post-1', null);
    registerOwedWriteHandlers();
    h.removeReaction.mockResolvedValueOnce({ ok: true, reactions: {} });
    await flushOwedWrites(USER, 'test');
    expect(h.removeReaction).toHaveBeenCalledWith('post-1');
  });

  it('a replay the server refuses is dropped and TOLD, never silent', async () => {
    oweReactionOnNoAnswer(offline(), 'post-1', "J'aime");
    registerOwedWriteHandlers();
    h.addReaction.mockRejectedValueOnce(new ApiRefusalError(404, 'REFUSED', 'gone'));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toEqual([]);
    expect(h.showToast).toHaveBeenCalledTimes(1);
  });

  it('stays owed while the network is still down', async () => {
    oweReactionOnNoAnswer(offline(), 'post-1', "J'aime");
    registerOwedWriteHandlers();
    h.addReaction.mockRejectedValueOnce(offline());
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toHaveLength(1);
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('a poll vote with no answer', () => {
  it('keeps the whole answer, latest wins, and sends it after a kill', async () => {
    oweVoteOnNoAnswer(offline(), 'post-1', 'poll-1', ['a']);
    oweVoteOnNoAnswer(offline(), 'post-1', 'poll-1', ['a', 'b']);
    expect(listOwedWrites(USER)).toHaveLength(1);
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    h.votePoll.mockResolvedValueOnce({});
    await flushOwedWrites(USER, 'test');
    expect(h.votePoll).toHaveBeenCalledWith('post-1', 'poll-1', { optionIds: ['a', 'b'] });
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('a poll closed meanwhile says "your vote was not applied"', async () => {
    oweVoteOnNoAnswer(offline(), 'post-1', 'poll-1', ['a']);
    registerOwedWriteHandlers();
    h.votePoll.mockRejectedValueOnce(new ApiRefusalError(409, 'REFUSED', 'closed'));
    await flushOwedWrites(USER, 'test');
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(listOwedWrites(USER)).toEqual([]);
  });
});
