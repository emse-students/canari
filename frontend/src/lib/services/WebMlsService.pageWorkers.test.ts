/**
 * THE PAGE WORKERS A WebMlsService STARTS ARE INJECTED BY THE BROWSER-WIDE MLS WORKER, AND NOWHERE
 * ELSE. With none injected, the service starts a dedicated worker exactly as before (the switch-off
 * proof: no behaviour change); with factories, each of the three uses its own and the dedicated
 * class is never built.
 */
const dedicatedKeyPackageWorkers = vi.hoisted(() => ({ built: 0 }));
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({
  default: class {
    constructor() {
      dedicatedKeyPackageWorkers.built += 1;
    }
  },
}));
const sealWebMlsState = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/mlsEncryptWorkerSession', () => ({ sealWebMlsState }));
const createMlsCryptoWorkerSession = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/mlsCryptoWorkerSession', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createMlsCryptoWorkerSession,
}));

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebMlsService } from './WebMlsService';
import type { MlsPageWorkers } from '$lib/mls-client/mlsInlineWorkers';

const fake = (tag: string): Worker => ({ tag }) as unknown as Worker;

describe('WebMlsService page workers', () => {
  beforeEach(() => {
    dedicatedKeyPackageWorkers.built = 0;
    sealWebMlsState.mockReset().mockResolvedValue(new Uint8Array());
  });

  it('starts the dedicated key-package worker when no factories are injected', () => {
    const service = new WebMlsService() as unknown as { getOrCreateKeyPackageWorker(): Worker };
    service.getOrCreateKeyPackageWorker();
    expect(dedicatedKeyPackageWorkers.built).toBe(1);
  });

  it('uses the injected key-package factory once, and never the dedicated class', () => {
    const keyPackage = vi.fn(() => fake('kp'));
    const pageWorkers = { keyPackage } as unknown as MlsPageWorkers;
    const service = new WebMlsService(pageWorkers) as unknown as {
      getOrCreateKeyPackageWorker(): Worker;
    };
    expect(service.getOrCreateKeyPackageWorker()).toEqual(fake('kp'));
    service.getOrCreateKeyPackageWorker();
    expect(keyPackage).toHaveBeenCalledTimes(1);
    expect(dedicatedKeyPackageWorkers.built).toBe(0);
  });

  it('passes the injected encrypt factory to the seal, and none when not injected', async () => {
    const encrypt = vi.fn(() => fake('enc'));
    const seal = (s: WebMlsService) =>
      (s as unknown as { encryptState(p: Uint8Array, k: string): Promise<unknown> }).encryptState(
        new Uint8Array([1]),
        'key'
      );
    await seal(new WebMlsService({ encrypt } as unknown as MlsPageWorkers));
    expect(sealWebMlsState.mock.calls[0][2].workerFactory).toBe(encrypt);
    await seal(new WebMlsService());
    expect(sealWebMlsState.mock.calls[1][2].workerFactory).toBeUndefined();
  });
});
