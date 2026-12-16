import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { Log } from '$lib/utils/Log';
import { onGameSignal, publishGameSignal } from './gameSignal';

describe('game signals', () => {
  it('reaches every listener and stops after unsubscribe', () => {
    const a = vi.fn();
    const stop = onGameSignal(a);
    publishGameSignal({ gameId: 'g1', event: 'next', index: 2 });
    expect(a).toHaveBeenCalledWith({ gameId: 'g1', event: 'next', index: 2 });
    stop();
    publishGameSignal({ gameId: 'g1', event: 'next' });
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('drops a frame without a gameId, logged', () => {
    const a = vi.fn();
    const stop = onGameSignal(a);
    publishGameSignal({});
    expect(a).not.toHaveBeenCalled();
    expect(Log.w).toHaveBeenCalled();
    stop();
  });

  it('a throwing listener does not starve the next one', () => {
    const bad = onGameSignal(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    const stop = onGameSignal(good);
    publishGameSignal({ gameId: 'g1', event: 'x' });
    expect(good).toHaveBeenCalled();
    bad();
    stop();
  });
});
