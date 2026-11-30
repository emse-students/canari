// @vitest-environment happy-dom
/**
 * A REPORT THAT GOT NO ANSWER IS OWED, NOT LOST: the reporter's chosen reason is kept on the device
 * under the content it names, said to be sent when the network is back, and delivered by the durable
 * base - once, because the server answers a repeat from the same reporter with ALREADY_REPORTED.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModerationApiError } from '$lib/moderation/api';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  listOwedWrites,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { m } from '$lib/paraglide/messages';
import type { PostComment } from '$lib/posts/api';
import { reportComment, reportPost } from './reportComment';

const h = vi.hoisted(() => ({ createReport: vi.fn() }));

vi.mock('$lib/moderation/api', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/api')>()),
  createReport: h.createReport,
}));

const USER = 'reporter-1';
const COMMENT = { id: 'c1234567-0000', userId: 'writer' } as PostComment;
const POST = { id: 'p1234567-0000' };

beforeEach(() => {
  localStorage.clear();
  h.createReport.mockReset();
  resetOwedWritesForTest({ handlers: true });
  setCurrentUserId(USER);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a report with no answer', () => {
  it('is kept with its reason and said to be sent when the network is back', async () => {
    h.createReport.mockRejectedValueOnce(new TransportFailureError('offline'));
    await expect(reportPost(POST, 'harassment')).resolves.toEqual({
      ok: true,
      message: m.post_report_owed(),
    });
    expect(listOwedWrites(USER)).toMatchObject([
      {
        kind: 'report',
        target: `post:${POST.id}`,
        payload: { contentType: 'post', contentId: POST.id, reason: 'harassment' },
      },
    ]);
  });

  it('survives a kill and is delivered once the network is back, with the reporter`s reason', async () => {
    h.createReport.mockRejectedValueOnce(new TransportFailureError('offline'));
    await reportComment(COMMENT, 'spam');
    // THE KILL, then the next page life's session start.
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    h.createReport.mockResolvedValueOnce({});

    await flushOwedWrites(USER, 'session start');

    expect(h.createReport).toHaveBeenLastCalledWith('comment', COMMENT.id, 'spam');
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('is settled, not retried for ever, when the server says it is already on file', async () => {
    h.createReport.mockRejectedValueOnce(new TransportFailureError('offline'));
    await reportPost(POST, 'spam');
    registerOwedWriteHandlers();
    h.createReport.mockRejectedValueOnce(new ModerationApiError(409, 'ALREADY_REPORTED', 'dup'));
    await flushOwedWrites(USER, 'reconnect');
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('stays owed while the network still does not answer', async () => {
    h.createReport.mockRejectedValueOnce(new TransportFailureError('offline'));
    await reportPost(POST, 'spam');
    registerOwedWriteHandlers();
    h.createReport.mockRejectedValueOnce(new TransportFailureError('still offline'));
    await flushOwedWrites(USER, 'reconnect');
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('a refusal is still a failure shown as one, never owed', async () => {
    h.createReport.mockRejectedValueOnce(new ModerationApiError(500, null, 'boom'));
    await expect(reportPost(POST, 'spam')).resolves.toEqual({
      ok: false,
      message: m.post_unable_to_report(),
    });
    expect(listOwedWrites(USER)).toEqual([]);
  });
});
