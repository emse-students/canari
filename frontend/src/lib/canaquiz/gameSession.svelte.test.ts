import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { GameSession, guestReconnectDelay } from './gameSession.svelte';
import { publishGameSignal } from './gameSignal';
import { publishGatewayOpen } from '$lib/mls-client/gatewayLink';
import type { GameClient } from './gameApi';
import type { GameState } from './gameTypes';

function base(partial: Partial<GameState> = {}): GameState {
  return {
    gameId: 'g1',
    status: 'lobby',
    mode: 'projector',
    isHost: false,
    index: 0,
    questionCount: 1,
    serverNow: 1000,
    openedAt: null,
    closesAt: null,
    question: null,
    reveal: null,
    ranking: null,
    access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
    characters: {},
    me: null,
    ...partial,
  };
}

const sockets: {
  onclose: ((event?: { code?: number }) => void) | null;
  onopen: (() => void) | null;
  closed: boolean;
}[] = [];

/** A WebSocket stand-in that records every socket the session opens. */
class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage = null;
  onerror = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  constructor() {
    sockets.push(this);
  }
  closed = false;
  close() {
    this.closed = true;
  }
}

describe('GameSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connectivity.reset();
    connectivity.setReachabilityProbe(null);
  });
  afterEach(() => vi.useRealTimers());

  it('folds a refresh asked while one flies into exactly one more', async () => {
    let release: (s: GameState) => void = () => {};
    const state = vi.fn(
      () =>
        new Promise<GameState>((resolve) => {
          release = resolve;
        })
    );
    const client: GameClient = { state, answer: vi.fn() };
    const session = new GameSession('g1', client);
    const first = session.refresh('a');
    void session.refresh('b');
    void session.refresh('c');
    expect(state).toHaveBeenCalledTimes(1);
    release(base());
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
    release(base());
    session.close();
  });

  it('asks again just after closesAt, read on the server clock', async () => {
    const state = vi
      .fn()
      .mockResolvedValueOnce(base({ status: 'question', serverNow: 1000, closesAt: 6000 }))
      .mockResolvedValue(base({ status: 'reveal' }));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    expect(state).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(state).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(state).toHaveBeenCalledTimes(2);
    expect(session.state?.status).toBe('reveal');
    session.close();
  });

  it('refetches on a frame for its game only', async () => {
    const state = vi.fn().mockResolvedValue(base());
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    publishGameSignal({ gameId: 'other', event: 'next' });
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(1);
    publishGameSignal({ gameId: 'g1', event: 'next' });
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
    session.close();
  });

  it('a member refetches when the gateway socket opens (a frame sent before it was open is lost)', async () => {
    const state = vi
      .fn()
      .mockResolvedValueOnce(base({ status: 'lobby' }))
      .mockResolvedValue(base({ status: 'question' }));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    expect(session.state?.status).toBe('lobby');
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
    expect(session.state?.status).toBe('question');
    session.close();
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
  });

  it('a member stops listening to the socket link once the game is finished or the player removed', async () => {
    const state = vi
      .fn()
      .mockResolvedValueOnce(base({ status: 'question' }))
      .mockResolvedValue(base({ status: 'finished' }));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(2);
    session.close();
  });

  it('a guest has its own socket and ignores the member link', async () => {
    const state = vi.fn().mockResolvedValue(base());
    const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
    await session.open();
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledTimes(1);
    session.close();
  });

  describe('the guest socket', () => {
    beforeEach(() => {
      sockets.length = 0;
      vi.stubGlobal('WebSocket', FakeSocket);
      vi.stubGlobal('location', { origin: 'http://localhost' });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('reconnects after a drop while the game is live', async () => {
      const state = vi.fn().mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      expect(sockets).toHaveLength(1);
      sockets[0].onclose?.();
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(2);
      session.close();
    });

    it('closes its own socket once the game is finished, so the gateway pool is freed', async () => {
      const state = vi
        .fn()
        .mockResolvedValueOnce(base({ status: 'question' }))
        .mockResolvedValue(base({ status: 'finished' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      expect(sockets[0].closed).toBe(false);
      await session.refresh('frame');
      expect(sockets[0].closed).toBe(true);
      session.close();
    });

    it('a normal close (1000) from the gateway reads the state once and never reconnects a finished game', async () => {
      const state = vi
        .fn()
        .mockResolvedValueOnce(base({ status: 'question' }))
        .mockResolvedValue(base({ status: 'finished' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.({ code: 1000 });
      await vi.advanceTimersByTimeAsync(10000);
      expect(state).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(1);
      session.close();
    });

    it('a 1000 close on a game that is NOT over still reconnects', async () => {
      const state = vi.fn().mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.({ code: 1000 });
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(2);
      session.close();
    });

    it('closes its socket when the pass is refused', async () => {
      const state = vi.fn().mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      expect(sockets[0].closed).toBe(true);
      session.close();
    });

    it('close() cancels a pending reconnect, so close-then-open never doubles a socket', async () => {
      const state = vi.fn().mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.();
      session.close();
      await session.open();
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(sockets).toHaveLength(2);
      session.close();
    });

    it('a refused pass is not a lost connection, a transport failure is', async () => {
      const refused = new GameSession(
        'g1',
        {
          state: vi.fn().mockRejectedValue(new ApiRefusalError(404, null, 'gone')),
          answer: vi.fn(),
        },
        'tok'
      );
      await refused.open();
      expect(refused.failed).toBe(true);
      expect(refused.offline).toBe(false);
      refused.close();
      const silent = new GameSession(
        'g1',
        {
          state: vi.fn().mockRejectedValue(new TransportFailureError(new TypeError('x'))),
          answer: vi.fn(),
        },
        'tok'
      );
      await silent.open();
      expect(silent.offline).toBe(true);
      silent.close();
    });

    it('waits longer after each failed reconnect and starts over after an open', async () => {
      expect([0, 1, 2, 3, 4, 5, 9].map(guestReconnectDelay)).toEqual([
        2000, 4000, 8000, 16000, 30000, 30000, 30000,
      ]);
      const state = vi.fn().mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.();
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(2);
      sockets[1].onclose?.();
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(sockets).toHaveLength(3);
      sockets[2].onopen?.();
      sockets[2].onclose?.();
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(4);
      session.close();
    });

    it.each([
      ['finished', base({ status: 'finished' })],
      [
        'removed',
        base({ me: { playerId: 'p', name: 'Z', answered: false, removed: true, result: null } }),
      ],
    ])('does not reconnect once the player is %s', async (_name, last) => {
      const state = vi.fn().mockResolvedValue(last);
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets).toHaveLength(1);
      session.close();
    });

    it('does not reconnect once the server refused the pass', async () => {
      const state = vi.fn().mockRejectedValue(new ApiRefusalError(401, null, 'refused'));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      sockets[0].onclose?.();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets).toHaveLength(1);
      session.close();
    });

    it('reconnects again once a later read succeeds after a refusal', async () => {
      const state = vi
        .fn()
        .mockRejectedValueOnce(new ApiRefusalError(404, null, 'gone'))
        .mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() }, 'tok');
      await session.open();
      await session.refresh('again');
      sockets[0].onclose?.();
      await vi.advanceTimersByTimeAsync(2100);
      expect(sockets).toHaveLength(2);
      session.close();
    });
  });

  describe('reachability returning', () => {
    /** One unreachable-then-reachable episode: the connectivity layer's proof a reconnect fires on. */
    const episode = () => {
      connectivity.notifyServerUnreachable('test');
      connectivity.notifyServerReachable();
    };

    it('re-reads once when the last read died on the transport and the server answers again', async () => {
      const state = vi
        .fn()
        .mockResolvedValueOnce(base({ status: 'lobby' }))
        .mockRejectedValueOnce(new TransportFailureError(new TypeError('x')))
        .mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() });
      await session.open();
      await session.refresh('frame');
      expect(session.failed).toBe(true);
      episode();
      await vi.advanceTimersByTimeAsync(0);
      expect(state).toHaveBeenCalledTimes(3);
      expect(session.state?.status).toBe('question');
      expect(session.failed).toBe(false);
      // The read healed the flag: a second return owes nothing.
      episode();
      await vi.advanceTimersByTimeAsync(0);
      expect(state).toHaveBeenCalledTimes(3);
      session.close();
    });

    it('does not re-read when the last read was answered with a status (an answer is not silence)', async () => {
      const state = vi
        .fn()
        .mockResolvedValueOnce(base())
        .mockRejectedValueOnce(new ApiRefusalError(500, null, 'boom'));
      const session = new GameSession('g1', { state, answer: vi.fn() });
      await session.open();
      await session.refresh('frame');
      episode();
      await vi.advanceTimersByTimeAsync(0);
      expect(state).toHaveBeenCalledTimes(2);
      session.close();
    });

    it('folds the re-read into the one in flight, and stops listening on close', async () => {
      const state = vi
        .fn()
        .mockResolvedValueOnce(base())
        .mockRejectedValueOnce(new TransportFailureError(new TypeError('x')))
        .mockResolvedValue(base({ status: 'question' }));
      const session = new GameSession('g1', { state, answer: vi.fn() });
      await session.open();
      await session.refresh('frame');
      session.close();
      episode();
      await vi.advanceTimersByTimeAsync(0);
      expect(state).toHaveBeenCalledTimes(2);
    });
  });

  it('a socket that reopens after a failed read resyncs the screen (the reopen the browser cannot be driven to)', async () => {
    const state = vi
      .fn()
      .mockResolvedValueOnce(base({ status: 'lobby' }))
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('x')))
      .mockResolvedValue(base({ status: 'question' }));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    await session.refresh('frame');
    expect(session.failed).toBe(true);
    publishGatewayOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.state?.status).toBe('question');
    expect(session.failed).toBe(false);
    session.close();
  });

  it('keeps the last state and flags the failure when a refresh fails', async () => {
    const state = vi.fn().mockResolvedValueOnce(base()).mockRejectedValueOnce(new Error('down'));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    await session.refresh('again');
    expect(session.state).not.toBeNull();
    expect(session.failed).toBe(true);
    session.close();
  });
});
