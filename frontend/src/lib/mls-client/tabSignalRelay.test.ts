import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { onGameSignal, publishGameSignal } from '$lib/canaquiz/gameSignal';
import { onGatewayOpen, publishGatewayOpen } from './gatewayLink';

/** The other tab: the same channel, opened by another document. */
const other = new BroadcastChannel('canari-tab-signals');
const heard: unknown[] = [];
other.onmessage = (e: MessageEvent) => heard.push(e.data);
afterEach(() => (heard.length = 0));

describe('signals between tabs', () => {
  it('a follower tab hears the game frames and the socket opens of the leader tab', async () => {
    const game = vi.fn();
    const open = vi.fn();
    const stops = [onGameSignal(game), onGatewayOpen(open)];
    other.postMessage({ kind: 'canaquiz-game', data: { gameId: 'g1', event: 'player.joined' } });
    other.postMessage({ kind: 'gateway-open' });
    await vi.waitFor(() => {
      expect(game).toHaveBeenCalledWith({ gameId: 'g1', event: 'player.joined', index: undefined });
      expect(open).toHaveBeenCalledTimes(1);
    });
    // Delivered here and never sent back: two tabs would answer each other for ever.
    expect(heard).toEqual([]);
    stops.forEach((stop) => stop());
  });

  it("the leader tab repeats its socket's signals once, and hears them itself", async () => {
    const game = vi.fn();
    const stop = onGameSignal(game);
    publishGameSignal({ gameId: 'g1', event: 'question.opened', index: 1 });
    publishGatewayOpen();
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    expect(heard).toEqual([
      { kind: 'canaquiz-game', data: { gameId: 'g1', event: 'question.opened', index: 1 } },
      { kind: 'gateway-open', data: undefined },
    ]);
    expect(game).toHaveBeenCalledTimes(1);
    stop();
  });
});
