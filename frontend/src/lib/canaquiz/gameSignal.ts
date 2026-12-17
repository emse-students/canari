import { receiveFromOtherTabs, relayToOtherTabs } from '$lib/mls-client/tabSignalRelay';
import { Log } from '$lib/utils/Log';

/** The signal-only frame the server publishes on a game's progress (`canaquiz-gateway-events.ts`). */
export const CANAQUIZ_GAME_FRAME = 'canaquiz.game';

interface GameSignal {
  gameId: string;
  event: string;
  index?: number;
}

type Listener = (signal: GameSignal) => void;

const listeners = new Set<Listener>();

/** Subscribes to game signals, this tab's socket or the leader tab's; returns the unsubscribe. */
export function onGameSignal(listener: Listener): () => void {
  listeners.add(listener);
  receiveFromOtherTabs('canaquiz-game', deliver);
  return () => listeners.delete(listener);
}

/**
 * Hands one `canaquiz.game` frame of this tab's socket to the open game screens, in this tab and in
 * the others (a host who projects from a second tab has no socket there).
 */
export function publishGameSignal(data: Record<string, unknown> | undefined): void {
  deliver(data);
  relayToOtherTabs('canaquiz-game', data);
}

/**
 * Hands one frame to this tab's screens. The frame carries no state: each
 * listener refetches its own scoped view. A listener that throws is logged and never starves the rest.
 */
function deliver(data: Record<string, unknown> | undefined): void {
  const gameId = typeof data?.gameId === 'string' ? data.gameId : '';
  if (!gameId) {
    Log.w('CANAQUIZ', 'game frame without a gameId, dropped');
    return;
  }
  const signal: GameSignal = {
    gameId,
    event: typeof data?.event === 'string' ? data.event : '',
    index: typeof data?.index === 'number' ? data.index : undefined,
  };
  Log.d('CANAQUIZ', `game frame ${signal.event} for ${gameId.slice(0, 8)}`);
  for (const listener of Array.from(listeners)) {
    try {
      listener(signal);
    } catch (err) {
      Log.w('CANAQUIZ', 'a game signal listener failed', err);
    }
  }
}
