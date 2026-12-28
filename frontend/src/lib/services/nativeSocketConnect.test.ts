import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTransportFailure } from '../utils/transportFailure';
import { connectNativeSocket, startNativeFrames } from './nativeSocketConnect';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

/**
 * CALL-WS-V6: the plugin's connect cannot be cancelled, so a socket that completes after the
 * deadline must be closed by this side, never left open and listened to by nobody. Fake timers
 * only - no wall clock.
 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const socket = () => ({ disconnect: vi.fn().mockResolvedValue(undefined) });

describe('connectNativeSocket', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves with a socket that connects in time and leaves it open', async () => {
    const d = deferred<ReturnType<typeof socket>>();
    const s = socket();
    const result = connectNativeSocket(d.promise, 15_000);
    d.resolve(s);
    await expect(result).resolves.toBe(s);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it('rejects at the deadline, then closes the socket that completes late', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deferred<ReturnType<typeof socket>>();
    const s = socket();
    const result = connectNativeSocket(d.promise, 15_000);
    const settled = expect(result).rejects.toThrow('WebSocket connection timeout after 15s');
    await vi.advanceTimersByTimeAsync(15_000);
    await settled;
    expect(s.disconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    d.resolve(s);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.disconnect).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('past the 15000 ms deadline'));
    warn.mockRestore();
  });

  it('types the plugin connect-phase failure as a transport failure, by its field', async () => {
    const d = deferred<ReturnType<typeof socket>>();
    const result = connectNativeSocket(d.promise, 15_000);
    const settled = expect(result).rejects.toSatisfy(isTransportFailure);
    d.reject({ kind: 'connect', message: 'no address to connect to' });
    await settled;
  });

  it('leaves a handshake a server refused (a plain string) as it is', async () => {
    const d = deferred<ReturnType<typeof socket>>();
    const result = connectNativeSocket(d.promise, 15_000);
    const settled = expect(result).rejects.toBe('HTTP error: 403 Forbidden');
    d.reject('HTTP error: 403 Forbidden');
    await settled;
  });

  it('passes a failure inside the deadline through', async () => {
    const d = deferred<ReturnType<typeof socket>>();
    const result = connectNativeSocket(d.promise, 15_000);
    const settled = expect(result).rejects.toThrow('refused');
    d.reject(new Error('refused'));
    await settled;
  });

  it('logs a failure that arrives after the deadline instead of leaving it unhandled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deferred<ReturnType<typeof socket>>();
    const result = connectNativeSocket(d.promise, 15_000);
    const settled = expect(result).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(15_000);
    await settled;
    d.reject(new Error('refused late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledWith(
      '[WS] abandoned native connect failed afterwards:',
      expect.any(Error)
    );
    warn.mockRestore();
  });
});

describe('startNativeFrames', () => {
  beforeEach(() => {
    invoke.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('releases the frames the plugin held for exactly this socket', async () => {
    invoke.mockResolvedValue(undefined);
    await startNativeFrames({ id: 42 });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('plugin:websocket|listening', { id: 42 });
  });

  it('rejects, and says so at error level, when the plugin refuses: the socket can never deliver', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockRejectedValue('connection not found for the given id: 42');
    await expect(startNativeFrames({ id: 42 })).rejects.toBe(
      'connection not found for the given id: 42'
    );
    expect(error).toHaveBeenCalled();
  });
});
