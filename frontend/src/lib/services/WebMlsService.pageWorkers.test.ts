import { beforeEach, describe, expect, it, vi } from 'vitest';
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

import { WebMlsService } from './WebMlsService';
import type { MlsPageWorkers } from '$lib/mls-client/mlsInlineWorkers';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

const fake = (tag: string): Worker => ({ tag }) as unknown as Worker;

describe('WebMlsService page workers', () => {
  beforeEach(() => {
    dedicatedKeyPackageWorkers.built = 0;
    sealWebMlsState.mockReset().mockResolvedValue(new Uint8Array());
  });

  it('starts the dedicated key-package worker when no factories are injected', () => {
    const service = new WebMlsService(testServiceEnvironment()) as unknown as {
      getOrCreateKeyPackageWorker(): Worker;
    };
    service.getOrCreateKeyPackageWorker();
    expect(dedicatedKeyPackageWorkers.built).toBe(1);
  });

  it('uses the injected key-package factory once, and never the dedicated class', () => {
    const keyPackage = vi.fn(() => fake('kp'));
    const pageWorkers = { keyPackage } as unknown as MlsPageWorkers;
    const service = new WebMlsService(testServiceEnvironment(), pageWorkers) as unknown as {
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
    await seal(
      new WebMlsService(testServiceEnvironment(), { encrypt } as unknown as MlsPageWorkers)
    );
    expect(sealWebMlsState.mock.calls[0][2].workerFactory).toBe(encrypt);
    await seal(new WebMlsService(testServiceEnvironment()));
    expect(sealWebMlsState.mock.calls[1][2].workerFactory).toBeUndefined();
  });

  it('passes the injected crypto factory to the catch-up session, and none when not injected', async () => {
    vi.stubGlobal('Worker', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    createMlsCryptoWorkerSession.mockReset().mockRejectedValue(new Error('stop here'));
    const run = async (pageWorkers?: MlsPageWorkers) => {
      const service = new WebMlsService(testServiceEnvironment(), pageWorkers) as unknown as Record<
        string,
        any
      >;
      service.useCryptoWorker = true;
      service.userId = 'u';
      service.deviceId = 'd';
      service.client = { save_state: () => new Uint8Array([1]) };
      service.messageScheduler = { acquireMlsLock: async () => () => {} };
      service.beginCatchUpAfterSends = async () => {};
      service.endCatchUp = () => {};
      // The sequential fallback after the stubbed failure is not under test.
      await service.createDecryptSession('group-1').catch(() => undefined);
    };
    const crypto = vi.fn(() => fake('crypto'));
    await run({ crypto } as unknown as MlsPageWorkers);
    expect(createMlsCryptoWorkerSession.mock.calls[0][1]).toBe(crypto);
    await run();
    expect(createMlsCryptoWorkerSession.mock.calls[1][1]).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
