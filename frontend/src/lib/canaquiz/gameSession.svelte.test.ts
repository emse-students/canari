import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { GameSession } from './gameSession.svelte';
import { publishGameSignal } from './gameSignal';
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

describe('GameSession', () => {
  beforeEach(() => vi.useFakeTimers());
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

  it('keeps the last state and records the error when a refresh fails', async () => {
    const state = vi.fn().mockResolvedValueOnce(base()).mockRejectedValueOnce(new Error('down'));
    const session = new GameSession('g1', { state, answer: vi.fn() });
    await session.open();
    await session.refresh('again');
    expect(session.state).not.toBeNull();
    expect(session.error).toBe('down');
    session.close();
  });
});
