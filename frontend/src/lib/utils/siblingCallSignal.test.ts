// @vitest-environment happy-dom
/**
 * The "another device is in a call" check is told, never re-asked on a bare focus (owner web log
 * 1.8.3: 118 asks in two days): a frame or a socket reopen runs it, a change heard while hidden is owed
 * to the return, and the other tabs of the browser are told.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followSiblingCallChanges, siblingCallChanged } from './siblingCallSignal';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
  vi.restoreAllMocks();
});

const visibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('siblingCallSignal', () => {
  it('runs the check on a frame (naming the reporter) and on a socket reopen', () => {
    const ask = vi.fn();
    stops.push(followSiblingCallChanges(ask));
    siblingCallChanged('frame', 'device-a');
    siblingCallChanged('socket-open');
    expect(ask.mock.calls).toEqual([[{ fromDeviceId: 'device-a' }], [{}]]);
  });

  it('a bare focus asks nothing', () => {
    const ask = vi.fn();
    stops.push(followSiblingCallChanges(ask));
    visibility('hidden');
    visibility('visible');
    expect(ask).not.toHaveBeenCalled();
  });

  it('a change heard while hidden is asked once, on the return to the foreground', () => {
    const ask = vi.fn();
    stops.push(followSiblingCallChanges(ask));
    visibility('hidden');
    siblingCallChanged('frame', 'device-a');
    expect(ask).not.toHaveBeenCalled();
    visibility('visible');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith({ fromDeviceId: 'device-a' });
    visibility('hidden');
    visibility('visible');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('with no follower a change asks nothing and does not throw', () => {
    expect(() => siblingCallChanged('frame', 'device-a')).not.toThrow();
  });

  it('the leader tells the other tabs, and a follower tab runs its own check', async () => {
    const other = new BroadcastChannel('canari-sibling-call');
    const heard = vi.fn();
    other.onmessage = (e) => heard(e.data);
    siblingCallChanged('frame', 'device-a');
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith({ fromDeviceId: 'device-a' }));

    const ask = vi.fn();
    stops.push(followSiblingCallChanges(ask));
    other.postMessage({ fromDeviceId: 'device-z' });
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith({ fromDeviceId: 'device-z' }));
    other.close();
  });
});
