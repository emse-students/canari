// @vitest-environment happy-dom
/**
 * THE APP-WIDE RESEND (owner, 2026-11-30): a won ranked game still owed to the server is sent when the
 * session comes up, when the link returns and on the app's foreground - not only from the game page.
 * Pinned: each trigger sends what is owed, a stopped resend sends nothing, and an accepted resend is
 * told to the player.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitMinesweeperChallenge } from './api';
import { keepPendingSubmit, pendingSubmits } from './pendingSubmits';
import { startMinesweeperResend } from './pendingResend';

vi.mock('$lib/stores/sessionAnswer.svelte', () => ({ sessionAnsweredFor: () => 'alice' }));
vi.mock('./api', () => ({
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn(),
  formatDurationMs: (ms: number) => `${ms}ms`,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: toast }));

const reconnect = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    onReconnect: (l: () => void) => {
      reconnect.listeners.add(l);
      return () => reconnect.listeners.delete(l);
    },
  },
}));

const answer = { accepted: true, durationMs: 61_000 };
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(submitMinesweeperChallenge).mockReset();
  toast.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

describe('startMinesweeperResend', () => {
  it('sends what is owed at once, and tells the player', async () => {
    keepPendingSubmit('alice', { challengeId: 'c1', moves: [], claimedDurationMs: 9_000 });
    vi.mocked(submitMinesweeperChallenge).mockResolvedValue(answer as never);
    const stop = startMinesweeperResend('alice');
    await flush();
    expect(submitMinesweeperChallenge).toHaveBeenCalledTimes(1);
    expect(pendingSubmits('alice')).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('61000ms'), 'info');
    stop();
  });

  it('tries again when the link returns, and never once stopped', async () => {
    keepPendingSubmit('alice', { challengeId: 'c1', moves: [], claimedDurationMs: 9_000 });
    vi.mocked(submitMinesweeperChallenge)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(answer as never);
    const stop = startMinesweeperResend('alice');
    await flush();
    expect(pendingSubmits('alice')).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(pendingSubmits('alice')).toEqual([]);

    stop();
    keepPendingSubmit('alice', { challengeId: 'c2', moves: [], claimedDurationMs: 9_000 });
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(submitMinesweeperChallenge).toHaveBeenCalledTimes(2);
  });

  it('tries again on a return to the foreground', async () => {
    vi.mocked(submitMinesweeperChallenge).mockResolvedValue(answer as never);
    const stop = startMinesweeperResend('alice');
    keepPendingSubmit('alice', { challengeId: 'c1', moves: [], claimedDurationMs: 9_000 });
    window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground: true } }));
    await flush();
    expect(submitMinesweeperChallenge).toHaveBeenCalledTimes(1);
    stop();
  });

  it('tries again on the reachability edge after an online event that got no answer', async () => {
    keepPendingSubmit('alice', { challengeId: 'c1', moves: [], claimedDurationMs: 9_000 });
    vi.mocked(submitMinesweeperChallenge)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(answer as never);
    const stop = startMinesweeperResend('alice');
    await flush();
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(pendingSubmits('alice')).toHaveLength(1);
    for (const l of reconnect.listeners) l();
    await flush();
    expect(pendingSubmits('alice')).toEqual([]);
    stop();
    expect(reconnect.listeners.size).toBe(0);
  });
});
