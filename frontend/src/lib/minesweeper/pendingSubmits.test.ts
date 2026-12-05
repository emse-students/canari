// @vitest-environment happy-dom
/**
 * A WON RANKED GAME IS DURABLE UNTIL THE SERVER ANSWERS (2026-11-30): a transport failure on the
 * winning submit used to lose the win for good.
 *
 * Pinned: the entry is written BEFORE the send; an accepted submit and a terminal 4xx clear it (by the
 * status the throw carries, never its message); a transport failure, a 5xx, a 401/408/429 and an edge
 * page keep it; a live submit and a resend of the same challenge send once; the record is per account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { MinesweeperSubmitResponse } from './api';
import {
  deliverPendingSubmit,
  flushPendingSubmits,
  isTerminalRefusal,
  keepPendingStarted,
  keepPendingSubmit,
  reportStarted,
  pendingSubmits,
  type PendingSubmit,
} from './pendingSubmits';

vi.mock('./api', () => ({
  submitMinesweeperChallenge: vi.fn(),
  reportMinesweeperChallengeStarted: vi.fn(),
}));

const entry = (challengeId = 'c1'): PendingSubmit => ({
  challengeId,
  moves: [{ type: 'reveal', x: 1, y: 1, t: 0 }],
  claimedDurationMs: 0,
});

const answer = { accepted: true, durationMs: 61_000 } as MinesweeperSubmitResponse;
const refusal = (status: number, origin: 'gateway' | 'edge' = 'gateway') =>
  new ApiRefusalError(status, null, `refused (${status})`, { origin });

beforeEach(() => localStorage.clear());

describe('isTerminalRefusal', () => {
  it.each([400, 404, 409, 410, 422])('a %i from the app is the final word', (status) => {
    expect(isTerminalRefusal(refusal(status))).toBe(true);
  });

  it.each([401, 403, 408, 425, 429, 500, 502, 503])('a %i is no verdict: asked again', (status) => {
    expect(isTerminalRefusal(refusal(status))).toBe(false);
  });

  it('a 4xx page of the edge is no answer of the app', () => {
    expect(isTerminalRefusal(refusal(404, 'edge'))).toBe(false);
  });

  it('a transport failure carries no status and is no answer', () => {
    expect(isTerminalRefusal(new TypeError('Failed to fetch'))).toBe(false);
  });

  it('is decided by the type, whatever the message says', () => {
    expect(isTerminalRefusal(new Error('Challenge is submitted (400)'))).toBe(false);
  });
});

describe('the first dig, owed to the server', () => {
  it('is kept offline, reported when the link returns, and cleared once answered', async () => {
    const sendStarted = vi.fn().mockRejectedValueOnce(new TypeError('offline'));
    const first = await reportStarted('alice', 'c1', sendStarted);
    expect(first?.kind).toBe('unanswered');
    expect(pendingSubmits('alice')).toEqual([{ kind: 'started', challengeId: 'c1' }]);
    sendStarted.mockResolvedValue(undefined);
    const done = await flushPendingSubmits('alice', { sendStarted });
    expect(done).toEqual([{ challengeId: 'c1', outcome: { kind: 'started' } }]);
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it('a 409 (a void challenge) ends the owed report without a refusal to tell', async () => {
    keepPendingStarted('alice', 'c1');
    const done = await flushPendingSubmits('alice', {
      sendStarted: async () => {
        throw refusal(409);
      },
    });
    expect(done[0].outcome).toEqual({ kind: 'started' });
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it('a slow report settling AFTER the win was kept never takes the win with it', async () => {
    let settle!: () => void;
    const slow = vi.fn(() => new Promise<void>((r) => (settle = r)));
    keepPendingStarted('alice', 'c1');
    const report = deliverPendingSubmit('alice', 'c1', { sendStarted: slow });
    // The win is kept (it replaces the report) and delivered while the report is still in flight.
    keepPendingSubmit('alice', entry('c1'));
    const send = vi.fn(async () => answer);
    const win = await deliverPendingSubmit('alice', 'c1', { send });
    expect(win?.kind).toBe('accepted');
    expect(send).toHaveBeenCalledTimes(1);
    // The report settles last: the (already delivered) win is not resurrected or doubled.
    settle();
    await report;
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it('a win still owed survives a report settling meanwhile', async () => {
    let settle!: () => void;
    keepPendingStarted('alice', 'c1');
    const report = deliverPendingSubmit('alice', 'c1', {
      sendStarted: () => new Promise<void>((r) => (settle = r)),
    });
    keepPendingSubmit('alice', entry('c1'));
    settle();
    await report;
    expect(pendingSubmits('alice').map((e) => e.kind ?? 'submit')).toEqual(['submit']);
  });

  it('is replaced by the win of the same challenge, and never doubles an entry', () => {
    keepPendingStarted('alice', 'c1');
    keepPendingStarted('alice', 'c1');
    expect(pendingSubmits('alice')).toHaveLength(1);
    keepPendingSubmit('alice', entry('c1'));
    expect(pendingSubmits('alice').map((e) => e.kind ?? 'submit')).toEqual(['submit']);
    keepPendingStarted('alice', 'c1');
    expect(pendingSubmits('alice')).toHaveLength(1);
  });
});

describe('a resend pass', () => {
  it('ends when the session stops being the account, leaving the rest owed', async () => {
    keepPendingSubmit('alice', entry('c1'));
    keepPendingSubmit('alice', entry('c2'));
    const send = vi.fn(async () => answer);
    let calls = 0;
    const done = await flushPendingSubmits('alice', {
      send,
      stillSignedIn: () => ++calls <= 1,
    });
    expect(done).toHaveLength(1);
    expect(pendingSubmits('alice')).toHaveLength(1);
  });

  it('keeps a win refused with a 403 (a ban may be lifted)', async () => {
    keepPendingSubmit('alice', entry('c1'));
    const outcome = await deliverPendingSubmit('alice', 'c1', {
      send: async () => {
        throw refusal(403);
      },
    });
    expect(outcome?.kind).toBe('unanswered');
    expect(pendingSubmits('alice')).toHaveLength(1);
  });
});

describe('a kept win', () => {
  it('is stored before it is sent, and cleared by an accepted answer', async () => {
    keepPendingSubmit('alice', entry());
    expect(pendingSubmits('alice')).toHaveLength(1);
    const send = vi.fn().mockImplementation(async () => {
      expect(pendingSubmits('alice')).toHaveLength(1);
      return answer;
    });
    const outcome = await deliverPendingSubmit('alice', 'c1', { send });
    expect(outcome).toEqual({ kind: 'accepted', result: answer });
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it('is cleared by a terminal refusal', async () => {
    keepPendingSubmit('alice', entry());
    const outcome = await deliverPendingSubmit('alice', 'c1', {
      send: async () => {
        throw refusal(400);
      },
    });
    expect(outcome).toMatchObject({ kind: 'refused', status: 400 });
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it.each([
    ['a transport failure', () => new TypeError('Failed to fetch')],
    ['a 503', () => refusal(503)],
    ['a 429', () => refusal(429)],
  ])('survives %s and is sent again by the next pass', async (_n, fail) => {
    keepPendingSubmit('alice', entry());
    const first = await deliverPendingSubmit('alice', 'c1', {
      send: async () => {
        throw fail();
      },
    });
    expect(first?.kind).toBe('unanswered');
    expect(pendingSubmits('alice')).toHaveLength(1);
    const done = await flushPendingSubmits('alice', { send: async () => answer });
    expect(done).toEqual([{ challengeId: 'c1', outcome: { kind: 'accepted', result: answer } }]);
    expect(pendingSubmits('alice')).toEqual([]);
  });

  it('is sent once when a live submit and a resend meet', async () => {
    keepPendingSubmit('alice', entry());
    const send = vi.fn(async () => answer);
    const [a, b] = await Promise.all([
      deliverPendingSubmit('alice', 'c1', { send }),
      deliverPendingSubmit('alice', 'c1', { send }),
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('is one entry per challenge, and one account never reads the other', () => {
    keepPendingSubmit('alice', entry('c1'));
    keepPendingSubmit('alice', entry('c1'));
    keepPendingSubmit('bob', entry('c2'));
    expect(pendingSubmits('alice').map((e) => e.challengeId)).toEqual(['c1']);
    expect(pendingSubmits('bob').map((e) => e.challengeId)).toEqual(['c2']);
  });

  it('answers null for a challenge nothing is owed on', async () => {
    const send = vi.fn();
    expect(await deliverPendingSubmit('alice', 'gone', { send })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('a corrupt record reads as nothing owed, loudly', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    localStorage.setItem('canari_minesweeper_pending_submits:v1:alice', '{nope');
    expect(pendingSubmits('alice')).toEqual([]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
