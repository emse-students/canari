// @vitest-environment happy-dom
/**
 * THE ADMIN BADGES' ONE SOURCE (owner, 2026-11-18): the server's pending counts, read from
 * `GET /api/moderation/admin-queues` and nothing else. Pinned: only known keys with a whole count are
 * kept (a malformed answer draws no badge); the Administration entry is the SUM of what the reader
 * can act on; a call made while one is in flight sends ONE more after it (the first may have left
 * before the caller's change committed); an answer for an account that ended is dropped; no answer
 * or a refusal keeps the counts drawn (a wrong zero would hide waiting items). Told, never polled:
 * a frame or a socket reopen asks again - in every tab of the browser, never while hidden, never for
 * a reader with no badge - and no clock ever does.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TransportFailureError } from '$lib/utils/transportFailure';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://social.test' }));
const account = vi.hoisted(() => ({ id: 'adm' as string | null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => account.id }));
const shell = vi.hoisted(() => ({ native: false }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => shell.native }));
const ended = vi.hoisted(() => ({ listeners: [] as (() => void)[] }));
const link = vi.hoisted(() => ({ listeners: [] as (() => void)[] }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    onReconnect: (l: () => void) => {
      link.listeners.push(l);
      return () => link.listeners.splice(link.listeners.indexOf(l), 1);
    },
  },
}));
vi.mock('$lib/utils/users/peerNameDirectory', () => ({
  onPeerNamesEnded: (l: () => void) => ended.listeners.push(l),
}));

import {
  adminQueueCounts,
  adminQueuesChanged,
  followAdminQueueCounts,
  loadAdminQueueCounts,
  markQueueSeen,
  readAdminQueueCounts,
  readAdminQueueUnseen,
} from './adminQueueCounts.svelte';

const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

describe('adminQueueCounts', () => {
  beforeEach(async () => {
    account.id = 'adm';
    apiFetch.mockReset();
    apiFetch.mockResolvedValueOnce(answer(200, { counts: {} }));
    await loadAdminQueueCounts();
    apiFetch.mockReset();
  });

  it('keeps only the known queues holding a whole count', () => {
    expect(
      readAdminQueueCounts({
        counts: { agenda: 2, moderation: -1, 'profile-corrections': 1.5, other: 9 },
      })
    ).toEqual({ agenda: 2 });
    expect(readAdminQueueCounts(null)).toEqual({});
    expect(readAdminQueueCounts({ counts: 'x' })).toEqual({});
  });

  it('keeps the creation requests count, malformed ones dropped', () => {
    expect(readAdminQueueCounts({ counts: { 'association-requests': 3 } })).toEqual({
      'association-requests': 3,
    });
    expect(readAdminQueueCounts({ counts: { 'association-requests': -1 } })).toEqual({});
  });

  it('the creation requests light the navigation bar by their WHOLE count: no page marks them seen', async () => {
    apiFetch.mockResolvedValueOnce(
      answer(200, {
        counts: { agenda: 1, 'association-requests': 2 },
        unseen: { agenda: 0 },
      })
    );
    await loadAdminQueueCounts();
    expect(adminQueueCounts.total).toBe(3);
    expect(adminQueueCounts.news).toBe(2);
  });

  it('asks the one endpoint, and the Administration entry is the sum of the queues held', async () => {
    apiFetch.mockResolvedValueOnce(
      answer(200, {
        counts: { agenda: 1, moderation: 3, 'profile-corrections': 2, 'alumni-duplicates': 1 },
      })
    );
    await loadAdminQueueCounts();
    expect(apiFetch).toHaveBeenCalledWith('https://social.test/api/moderation/admin-queues');
    expect(adminQueueCounts.counts).toEqual({
      agenda: 1,
      moderation: 3,
      'profile-corrections': 2,
      'alumni-duplicates': 1,
    });
    expect(adminQueueCounts.total).toBe(7);
  });

  it('a BDE moderator is counted its reports only: the sum is that one queue', async () => {
    apiFetch.mockResolvedValueOnce(answer(200, { counts: { moderation: 4 } }));
    await loadAdminQueueCounts();
    expect(adminQueueCounts.total).toBe(4);
    expect(adminQueueCounts.counts['profile-corrections']).toBeUndefined();
  });

  it('calls made while one is in flight send ONE more after it, never answered by the stale one', async () => {
    let release!: (r: Response) => void;
    apiFetch.mockReturnValueOnce(new Promise<Response>((r) => (release = r)));
    apiFetch.mockResolvedValueOnce(answer(200, { counts: { agenda: 0 } }));
    const first = loadAdminQueueCounts();
    void loadAdminQueueCounts();
    void loadAdminQueueCounts();
    release(answer(200, { counts: { agenda: 1 } }));
    await first;
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(adminQueueCounts.total).toBe(0);
  });

  it('an answer that lands after the account ended draws nothing for the next one', async () => {
    let release!: (r: Response) => void;
    apiFetch.mockReturnValueOnce(new Promise<Response>((r) => (release = r)));
    const pending = loadAdminQueueCounts();
    for (const l of ended.listeners) l();
    account.id = 'member';
    release(answer(200, { counts: { moderation: 7 } }));
    await pending;
    expect(adminQueueCounts.total).toBe(0);
  });

  it('no answer, or a refusal, keeps the counts drawn', async () => {
    apiFetch.mockResolvedValueOnce(answer(200, { counts: { moderation: 2 } }));
    await loadAdminQueueCounts();
    apiFetch.mockRejectedValueOnce(new TransportFailureError(new Error('offline')));
    await loadAdminQueueCounts();
    expect(adminQueueCounts.total).toBe(2);
    apiFetch.mockResolvedValueOnce(answer(503));
    await loadAdminQueueCounts();
    expect(adminQueueCounts.total).toBe(2);
  });

  it('a follow asks at once, again on the link coming back, never on a bare focus - no timer', async () => {
    apiFetch.mockResolvedValue(answer(200, { counts: { agenda: 3 } }));
    const before = link.listeners.length;
    const stop = followAdminQueueCounts();
    expect(link.listeners).toHaveLength(before + 1);
    await vi.waitFor(() => expect(adminQueueCounts.total).toBe(3));
    expect(apiFetch).toHaveBeenCalledTimes(1);

    // A focus with no change behind it asks nothing (owner web log 1.8.3: 141 such asks).
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    link.listeners[link.listeners.length - 1]();
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));

    stop();
    expect(link.listeners).toHaveLength(before);
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('on a native shell the foreground edge asks nothing: the socket reopen asks, once', async () => {
    shell.native = true;
    try {
      apiFetch.mockResolvedValue(answer(200, { counts: { agenda: 3 } }));
      const stop = followAdminQueueCounts();
      await vi.waitFor(() => expect(adminQueueCounts.total).toBe(3));
      expect(apiFetch).toHaveBeenCalledTimes(1);

      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(apiFetch).toHaveBeenCalledTimes(1);

      adminQueuesChanged('socket-open');
      await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
      stop();
    } finally {
      shell.native = false;
    }
  });

  it('on a native shell whose socket SURVIVED the background the edge still asks nothing without a change', async () => {
    shell.native = true;
    try {
      apiFetch.mockResolvedValue(answer(200, { counts: { agenda: 3 } }));
      let held = true;
      const stop = followAdminQueueCounts(() => held);
      await vi.waitFor(() => expect(adminQueueCounts.total).toBe(3));
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // The socket survived and nothing was heard: the edge has nothing to ask.
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // The pause released the socket: the reopen asks, the edge does not.
      held = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(apiFetch).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      shell.native = false;
    }
  });

  it('no clock ever asks: an hour passes with nothing sent', async () => {
    vi.useFakeTimers();
    try {
      apiFetch.mockResolvedValue(answer(200, { counts: {} }));
      const stop = followAdminQueueCounts();
      await vi.advanceTimersByTimeAsync(0);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a frame or a socket reopen asks again, and tells the other tabs; nothing without a follower', async () => {
    apiFetch.mockResolvedValue(answer(200, { counts: { moderation: 1 } }));
    adminQueuesChanged('socket-open');
    await Promise.resolve();
    expect(apiFetch).not.toHaveBeenCalled();

    const otherTab = new BroadcastChannel('canari-admin-queues');
    const heard = vi.fn();
    otherTab.onmessage = heard;
    const stop = followAdminQueueCounts();
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    adminQueuesChanged('frame');
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    adminQueuesChanged('socket-open');
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));

    // A follower tab: another tab's word is enough to ask.
    otherTab.postMessage('recount');
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(4));
    stop();
    otherTab.close();
  });

  it('a frame heard while hidden asks nothing - the return to the foreground does', async () => {
    apiFetch.mockResolvedValue(answer(200, { counts: {} }));
    const stop = followAdminQueueCounts();
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      adminQueuesChanged('frame');
      await Promise.resolve();
      expect(apiFetch).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    } finally {
      visibility.mockRestore();
      stop();
    }
  });
  describe('what the navigation bar counts as new (owner, 2026-12-01)', () => {
    it('keeps only whole unseen counts of the two seen queues', () => {
      expect(
        readAdminQueueUnseen({ unseen: { agenda: 1, moderation: -1, 'profile-corrections': 4 } })
      ).toEqual({ agenda: 1 });
      expect(readAdminQueueUnseen({})).toEqual({});
      expect(readAdminQueueUnseen(null)).toEqual({});
    });

    it('the dot counts the unseen agenda and reports, and every other queue whole', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, {
          counts: { agenda: 2, moderation: 3, 'profile-corrections': 1, 'alumni-duplicates': 2 },
          unseen: { agenda: 0, moderation: 1 },
        })
      );
      await loadAdminQueueCounts();
      // The queue (the dashboard's rows) is untouched; only the dot's number changes.
      expect(adminQueueCounts.total).toBe(8);
      expect(adminQueueCounts.news).toBe(0 + 1 + 1 + 2);
    });

    it('everything seen lights nothing for a moderator, a new item lights it again', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { agenda: 1, moderation: 1 }, unseen: { agenda: 0, moderation: 0 } })
      );
      await loadAdminQueueCounts();
      expect(adminQueueCounts.news).toBe(0);
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { agenda: 2, moderation: 1 }, unseen: { agenda: 1, moderation: 0 } })
      );
      await loadAdminQueueCounts();
      expect(adminQueueCounts.news).toBe(1);
    });

    it('a seen queue with no unseen lights nothing, the other queues still count whole', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { agenda: 2, moderation: 3, 'profile-corrections': 4 } })
      );
      await loadAdminQueueCounts();
      expect(adminQueueCounts.news).toBe(4);
    });

    it('marks the listed ids seen and draws the status the server answers, with no second request', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { moderation: 2 }, unseen: { moderation: 2 } })
      );
      await loadAdminQueueCounts();
      apiFetch.mockResolvedValueOnce(
        answer(200, {
          marked: 2,
          counts: { moderation: 2 },
          unseen: { moderation: 0 },
        })
      );
      await markQueueSeen('moderation', ['r1', 'r2']);
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(apiFetch).toHaveBeenNthCalledWith(
        2,
        'https://social.test/api/moderation/admin-queues/moderation/seen',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['r1', 'r2'] }) })
      );
      expect(adminQueueCounts.news).toBe(0);
    });

    it('caps a seen mark at 500 ids, the newest first, and says so', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { moderation: 2 }, unseen: { moderation: 2 } })
      );
      await loadAdminQueueCounts();
      apiFetch.mockResolvedValueOnce(
        answer(200, { marked: 500, counts: { moderation: 2 }, unseen: { moderation: 0 } })
      );
      const listed = Array.from({ length: 600 }, (_, i) => `r${i}`);
      await markQueueSeen('moderation', listed);
      const sent = JSON.parse(String(apiFetch.mock.calls[1][1].body)) as { ids: string[] };
      expect(sent.ids).toEqual(listed.slice(0, 500));
      expect(warn.mock.calls.some((c) => String(c.join(' ')).includes('capped'))).toBe(true);
      warn.mockRestore();
    });

    it('asks nothing for a queue the reader cannot act on (no unseen, so no 403 at every load)', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { moderation: 1 }, unseen: { moderation: 1 } })
      );
      await loadAdminQueueCounts();
      apiFetch.mockClear();
      await markQueueSeen('agenda', ['e1']);
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('before any answer was drawn, awaits the counts and then decides', async () => {
      // A fresh account: nothing was answered yet.
      ended.listeners.forEach((l) => l());
      apiFetch.mockResolvedValueOnce(answer(200, { counts: { agenda: 1 }, unseen: { agenda: 1 } }));
      apiFetch.mockResolvedValueOnce(
        answer(200, { marked: 1, counts: { agenda: 1 }, unseen: { agenda: 0 } })
      );
      await markQueueSeen('agenda', ['e1']);
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(adminQueueCounts.news).toBe(0);
    });

    it('a marking answer older than a load already drawn does not roll the dot back', async () => {
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { moderation: 2 }, unseen: { moderation: 2 } })
      );
      await loadAdminQueueCounts();
      apiFetch.mockClear();
      // The marking leaves first and its answer is held; a newer load answers first.
      let releaseMarking!: (r: Response) => void;
      apiFetch.mockImplementationOnce(
        () => new Promise<Response>((resolve) => (releaseMarking = resolve))
      );
      const marking = markQueueSeen('moderation', ['r1']);
      await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
      apiFetch.mockResolvedValueOnce(
        answer(200, { counts: { moderation: 2 }, unseen: { moderation: 0 } })
      );
      await loadAdminQueueCounts();
      expect(adminQueueCounts.news).toBe(0);
      // The marking's own answer carries the state from BEFORE the load: it must not be drawn.
      releaseMarking(
        answer(200, { marked: 1, counts: { moderation: 2 }, unseen: { moderation: 2 } })
      );
      await marking;
      expect(adminQueueCounts.news).toBe(0);
    });

    it('sends nothing for an empty page, nor when the server already counts none unseen', async () => {
      apiFetch.mockResolvedValueOnce(answer(200, { counts: { agenda: 1 }, unseen: { agenda: 0 } }));
      await loadAdminQueueCounts();
      apiFetch.mockClear();
      await markQueueSeen('agenda', ['e1']);
      await markQueueSeen('moderation', []);
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('a refusal or a lost answer keeps the dot lit', async () => {
      apiFetch.mockResolvedValueOnce(answer(200, { counts: { agenda: 1 }, unseen: { agenda: 1 } }));
      await loadAdminQueueCounts();
      apiFetch.mockResolvedValueOnce(answer(500));
      await markQueueSeen('agenda', ['e1']);
      apiFetch.mockRejectedValueOnce(new TransportFailureError('offline'));
      await markQueueSeen('agenda', ['e1']);
      expect(adminQueueCounts.news).toBe(1);
    });
  });
});
