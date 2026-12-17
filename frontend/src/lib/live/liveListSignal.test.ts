// @vitest-environment happy-dom
/**
 * The live card's signal: a frame or a socket reopen reaches the readers here and the other tabs of the
 * browser; with no reader nothing is asked and nothing throws.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followLiveListChanges, liveListChanged } from './liveListSignal';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
  vi.restoreAllMocks();
});

describe('liveListSignal', () => {
  it('tells every reader, with the reason', () => {
    const a = vi.fn();
    const b = vi.fn();
    stops.push(followLiveListChanges(a), followLiveListChanges(b));
    liveListChanged('frame');
    liveListChanged('socket-open');
    expect(a.mock.calls).toEqual([['frame'], ['socket-open']]);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('a removed reader hears nothing; with none, a change asks nothing and does not throw', () => {
    const a = vi.fn();
    const stop = followLiveListChanges(a);
    stop();
    expect(() => liveListChanged('frame')).not.toThrow();
    expect(a).not.toHaveBeenCalled();
  });

  it('a reader that throws does not stop the others', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const good = vi.fn();
    stops.push(
      followLiveListChanges(() => {
        throw new Error('boom');
      }),
      followLiveListChanges(good)
    );
    liveListChanged('frame');
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('the leader tells the follower tabs, even with no card of its own', async () => {
    const follower = new BroadcastChannel('canari-live-list');
    const heard = vi.fn();
    follower.onmessage = heard;
    liveListChanged('frame');
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    follower.close();
  });

  it("a follower tab's reader is told by the leader's word", async () => {
    const reader = vi.fn();
    stops.push(followLiveListChanges(reader));
    const leader = new BroadcastChannel('canari-live-list');
    leader.postMessage('changed');
    await vi.waitFor(() => expect(reader).toHaveBeenCalledWith('another-tab'));
    leader.close();
  });
});
