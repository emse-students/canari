// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushSync } from 'svelte';

const listeners = new Set<() => void>();
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    onReconnect: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  },
}));

import { retryMediaOnReconnect } from './useMediaReconnectRetry.svelte';
import type { MediaFailureCause } from '$lib/utils/mediaErrors';

const fire = () => [...listeners].forEach((l) => l());

describe('retryMediaOnReconnect', () => {
  beforeEach(() => listeners.clear());

  it('offline -> failure -> reconnect draws again; other causes never retry', () => {
    let cause = $state<MediaFailureCause | null>(null);
    const retry = vi.fn();
    const stop = $effect.root(() => retryMediaOnReconnect(() => cause, retry));
    flushSync();
    fire();
    expect(retry).not.toHaveBeenCalled(); // no failure yet

    cause = 'corrupt';
    flushSync();
    expect(listeners.size).toBe(0);
    fire();
    expect(retry).not.toHaveBeenCalled();

    cause = 'unreachable';
    flushSync();
    expect(listeners.size).toBe(1);
    fire();
    expect(retry).toHaveBeenCalledTimes(1);

    cause = null; // the retry succeeded: no more listening
    flushSync();
    expect(listeners.size).toBe(0);
    stop();
  });

  it('many waiting surfaces share one subscription and all retry', () => {
    const a = vi.fn();
    const b = vi.fn();
    const stop = $effect.root(() => {
      retryMediaOnReconnect(() => 'unreachable', a);
      retryMediaOnReconnect(() => 'unreachable', b);
    });
    flushSync();
    expect(listeners.size).toBe(1);
    fire();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.size).toBe(0);
  });
});
