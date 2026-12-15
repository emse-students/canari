import { describe, expect, it } from 'vitest';
import { parseGameState } from './gameWire';

const base = { gameId: 'g', status: 'question', playerCount: null };

describe('parseGameState', () => {
  it('turns ISO instants into epoch milliseconds', () => {
    const s = parseGameState({
      ...base,
      serverNow: '2026-12-15T10:00:00.000Z',
      openedAt: '2026-12-15T10:00:03.000Z',
      closesAt: '2026-12-15T10:00:13.000Z',
    });
    expect(s.serverNow).toBe(Date.parse('2026-12-15T10:00:00.000Z'));
    expect(s.openedAt! - s.serverNow).toBe(3000);
    expect(s.closesAt! - s.openedAt!).toBe(10000);
  });

  it('keeps a missing instant null and drops a null count', () => {
    const s = parseGameState({ ...base, serverNow: 5, openedAt: null, closesAt: null });
    expect(s.openedAt).toBeNull();
    expect(s.closesAt).toBeNull();
    expect('playerCount' in s).toBe(false);
  });

  it('refuses a state without a clock', () => {
    expect(() => parseGameState({ ...base, serverNow: 'nope' })).toThrow();
  });
});
