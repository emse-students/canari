// @vitest-environment happy-dom
// Break the app-wide import cycle the way `deviceIdPrefix.test.ts` does.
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
 * `key_packages_low` (delivery service, 2026-12-03) reaches the session through BOTH dispatchers -
 * the browser's `msg.type` and the native `msgType` - and through the ONE shared reader
 * (`BaseMlsService.routeKeyPackagesLow`). A dispatcher missing the branch would answer the frame with
 * `reached no handler` at WARN, and the pool would wait for the next connection again.
 */
type Routing = {
  routeFrame(frame: Record<string, unknown>, type: string): Promise<void>;
  onKeyPackagesLow(cb: (usable: number | null) => void): void;
};

const dispatchers: [string, () => Routing][] = [
  ['web', () => new WebMlsService(testServiceEnvironment()) as unknown as Routing],
  ['native', () => new TauriMlsService(testServiceEnvironment()) as unknown as Routing],
];

describe.each(dispatchers)('the %s dispatcher routes key_packages_low', (_name, make) => {
  afterEach(() => vi.restoreAllMocks());

  it('hands the usable count to the registered callback', async () => {
    const svc = make();
    const cb = vi.fn();
    svc.onKeyPackagesLow(cb);

    await svc.routeFrame({ type: 'key_packages_low', usable: 7 }, 'key_packages_low');

    expect(cb).toHaveBeenCalledWith(7);
  });

  it('reads a count that is not a number as unknown (null)', async () => {
    const svc = make();
    const cb = vi.fn();
    svc.onKeyPackagesLow(cb);

    await svc.routeFrame({ type: 'key_packages_low', usable: '7' }, 'key_packages_low');
    await svc.routeFrame({ type: 'key_packages_low' }, 'key_packages_low');

    expect(cb).toHaveBeenNthCalledWith(1, null);
    expect(cb).toHaveBeenNthCalledWith(2, null);
  });

  it('says so when no handler is registered, and never reaches the unknown-type line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const svc = make();

    await svc.routeFrame({ type: 'key_packages_low', usable: 3 }, 'key_packages_low');

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('key_packages_low arrived before the session registered its handler')
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('reached no handler'));
  });
});
