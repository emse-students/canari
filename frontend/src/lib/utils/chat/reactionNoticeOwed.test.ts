// @vitest-environment happy-dom
/**
 * THE PUSH TO A REACTION'S AUTHOR IS OWED (offline audit row 7): a reaction made with no network no
 * longer loses it. Kept on the device, sent ONCE at the reconnect, dropped on a verdict, forgotten when
 * the reaction is taken back before it went.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: h.apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://delivery.example.test' }));
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: vi.fn(),
}));

import { TransportFailureError } from '$lib/utils/transportFailure';
import { flushOwedWrites, listOwedWrites, resetOwedWritesForTest } from './owedWrites';
import { registerOwedWriteHandlers } from './owedWriteHandlers';
import { forgetPushToAuthor, owePushToAuthor } from './reactionNoticeOwed';

const ME = 'Member-1';
const notice = { groupId: 'g1', targetSenderId: 'u2', emoji: 'x', messageId: 'm1', at: 5 };
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const answered = (status: number) => Promise.resolve(new Response('{}', { status }));

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  h.apiFetch.mockReset();
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a server older than frameRings (rollback window)', () => {
  const stated = { ...notice, frameRings: true };
  const bodies = () =>
    h.apiFetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);

  it('sends the notice again without frameRings when the strict body refuses it, so the author is rung', async () => {
    h.apiFetch
      .mockImplementationOnce(() => answered(400))
      .mockImplementationOnce(() => answered(201));
    expect(await owePushToAuthor(ME, stated)).toBe('sent');
    expect(bodies()[0].frameRings).toBe(true);
    expect('frameRings' in bodies()[1]).toBe(false);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('does not retry a refusal of a notice that never stated it, nor loop on a second refusal', async () => {
    h.apiFetch.mockImplementation(() => answered(400));
    await owePushToAuthor(ME, notice);
    expect(h.apiFetch).toHaveBeenCalledTimes(1);
    h.apiFetch.mockReset().mockImplementation(() => answered(400));
    await owePushToAuthor(ME, { ...stated, messageId: 'm2' });
    expect(h.apiFetch).toHaveBeenCalledTimes(2);
  });
});

describe('the push to the author of a reacted message', () => {
  it('goes at once online', async () => {
    h.apiFetch.mockImplementation(() => answered(201));
    expect(await owePushToAuthor(ME, notice)).toBe('sent');
    expect(h.apiFetch).toHaveBeenCalledTimes(1);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('keeps the emoji to key the owed write and never puts it on the wire', async () => {
    h.apiFetch.mockImplementation(() => answered(201));
    await owePushToAuthor(ME, { ...notice, emoji: '\u{1f525}' });
    const sent = String(h.apiFetch.mock.calls[0][1]?.body);
    expect(sent).not.toContain('\u{1f525}');
    expect(sent).not.toContain('emoji');
  });

  it('is kept with no network and sent ONCE after a kill', async () => {
    h.apiFetch.mockImplementationOnce(unreachable);
    expect(await owePushToAuthor(ME, notice)).toBe('pending');
    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.apiFetch.mockReset().mockImplementation(() => answered(201));
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    expect(h.apiFetch).toHaveBeenCalledTimes(1);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('a verdict (403) drops it; a server error (503) keeps it', async () => {
    h.apiFetch.mockImplementationOnce(() => answered(403));
    expect(await owePushToAuthor(ME, notice)).toBe('dropped');
    h.apiFetch.mockImplementationOnce(() => answered(503));
    expect(await owePushToAuthor(ME, notice)).toBe('pending');
  });

  it('is forgotten when the reaction is taken back before it went', async () => {
    h.apiFetch.mockImplementationOnce(unreachable);
    await owePushToAuthor(ME, notice);
    forgetPushToAuthor(ME, 'g1', 'm1', 'x');
    expect(listOwedWrites(ME)).toEqual([]);
  });
});
