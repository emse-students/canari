import type { GameState } from './gameTypes';
import { Log } from '$lib/utils/Log';

/** The state as the server serialises it: instants are ISO strings, an absent count is null. */
type RawState = Omit<GameState, 'serverNow' | 'openedAt' | 'closesAt' | 'playerCount'> & {
  serverNow: string | number;
  openedAt: string | number | null;
  closesAt: string | number | null;
  playerCount?: number | null;
};

function toMs(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === 'number') return value;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    Log.w('CANAQUIZ', `unreadable instant in a game state: ${value}`);
    return null;
  }
  return ms;
}

/**
 * Turns a raw `games/:id/state` body into the client's {@link GameState}: the clock fields become
 * epoch milliseconds (the countdown does arithmetic on them) and a null count becomes absent.
 */
export function parseGameState(raw: unknown): GameState {
  const r = raw as RawState;
  const serverNow = toMs(r.serverNow);
  if (serverNow == null) throw new Error('Game state without a server clock');
  const { playerCount, ...rest } = r;
  return {
    ...rest,
    serverNow,
    openedAt: toMs(r.openedAt),
    closesAt: toMs(r.closesAt),
    ...(playerCount == null ? {} : { playerCount }),
  } as GameState;
}
