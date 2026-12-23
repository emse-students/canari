// @vitest-environment happy-dom
// Break the app-wide import cycle the way `keyPackagesLowFrame.test.ts` does.
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('$lib/services/WebMlsService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));

import { TauriMlsService } from './TauriMlsService';
import { WebMlsService } from './WebMlsService';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * `call_ring` (delivery service): a group call rings in a group this device was just admitted to.
 * It reaches the session through BOTH dispatchers and the ONE shared reader
 * (`BaseMlsService.routeCallRing`); a dispatcher missing the branch would answer it with
 * `reached no handler`, and the member would never ring.
 */
type Routing = {
  routeFrame(frame: Record<string, unknown>, type: string): Promise<void>;
  onCallRing(cb: (ring: Record<string, unknown>) => void): void;
};

const dispatchers: [string, () => Routing][] = [
  ['web', () => new WebMlsService(testServiceEnvironment()) as unknown as Routing],
  ['native', () => new TauriMlsService(testServiceEnvironment()) as unknown as Routing],
];

const frame = {
  type: 'call_ring',
  groupId: 'g1',
  callId: 'c1',
  callerId: 'u1',
  hasVideo: true,
  ringTimeoutMs: 30_000,
};

describe.each(dispatchers)('the %s dispatcher routes call_ring', (_name, make) => {
  afterEach(() => vi.restoreAllMocks());

  it('hands the ids and the window to the registered callback', async () => {
    const svc = make();
    const cb = vi.fn();
    svc.onCallRing(cb);

    await svc.routeFrame(frame, 'call_ring');

    expect(cb).toHaveBeenCalledWith({
      groupId: 'g1',
      callId: 'c1',
      callerId: 'u1',
      hasVideo: true,
      ringTimeoutMs: 30_000,
    });
  });

  it('drops a frame missing a field, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const svc = make();
    const cb = vi.fn();
    svc.onCallRing(cb);

    await svc.routeFrame({ ...frame, callId: undefined }, 'call_ring');
    await svc.routeFrame({ ...frame, ringTimeoutMs: '30000' }, 'call_ring');

    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('call_ring dropped'));
  });

  it('says so when no handler is registered, and never reaches the unknown-type line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await make().routeFrame(frame, 'call_ring');

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('call_ring arrived before the session registered its handler')
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('reached no handler'));
  });
});

describe.each(dispatchers)('the %s dispatcher routes call_ring_end', (_name, make) => {
  afterEach(() => vi.restoreAllMocks());

  it('hands the call and the reason to the same callback as the ring', async () => {
    const svc = make();
    const cb = vi.fn();
    svc.onCallRing(cb);

    await svc.routeFrame(
      { type: 'call_ring_end', callId: 'c1', reason: 'room-empty' },
      'call_ring_end'
    );

    expect(cb).toHaveBeenCalledWith({ ended: true, callId: 'c1', reason: 'room-empty' });
  });

  it('drops a frame with no call or an unknown reason, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const svc = make();
    const cb = vi.fn();
    svc.onCallRing(cb);

    await svc.routeFrame({ type: 'call_ring_end', reason: 'room-empty' }, 'call_ring_end');
    await svc.routeFrame(
      { type: 'call_ring_end', callId: 'c1', reason: 'cancelled' },
      'call_ring_end'
    );

    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('call_ring_end dropped'));
  });
});
