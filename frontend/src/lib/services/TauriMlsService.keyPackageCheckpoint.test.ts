// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));

import { TauriMlsService } from './TauriMlsService';
import type { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { KeyPackageRoundNotWrittenError } from '$lib/mls-client/keyPackages';
import { MlsCheckpointNotWrittenError } from '$lib/utils/hex';
import {
  hydrateStateLedgers,
  resetStateLedgersForTests,
  STATE_LEDGER,
  takeStagedStateLedgers,
} from '$lib/mls-client/stateLedgers';
import { markHistoryFrameConsumed, resetSeenCipherCacheForTests } from '$lib/utils/chat/history';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * THE NATIVE KEY-PACKAGE WRITERS ARE CHECKPOINTS (TAB-3b, 2026-12-05).
 *
 * `generer_key_packages_et_persister` and `oublier_key_packages` export `mls.bin` themselves. They
 * used to do it outside the checkpoint body: no rows-before-ratchet hold, and no ledgers - so the
 * ratchet advances they made durable reached the disk WITHOUT the seen marks staged for them, and a
 * cold start between that write and the next plain checkpoint re-accused frames already read. Each
 * case below is the seam that cold start crossed: the mark must ride the very invoke that writes
 * the advance, and a write that fails must leave it staged for the next one.
 */
const U = 'u-kp';
const G = 'g-kp';

interface Internals {
  userId: string;
  _deviceKeyB64: string;
  rowsOwed: RowsOwedLedger;
  generateKeyPackageImpl(k: string): Promise<{ bytes: Uint8Array }>;
  forgetKeyPackages(kps: Uint8Array[]): Promise<number>;
  oneTimePackagesNeeded(): Promise<{ needed: number; counted: boolean }>;
  publishKeyPackage(kp: unknown): Promise<void>;
  publishMintedRound(fallback: unknown, pool: unknown[]): Promise<void>;
}

const dated = (b: number) => ({ public: [b], notAfterSecs: 1 });

function makeService(needed = 2): Internals {
  const svc = new TauriMlsService(testServiceEnvironment()) as unknown as Internals;
  svc.userId = U;
  svc._deviceKeyB64 = 'a'.repeat(44);
  vi.spyOn(svc, 'oneTimePackagesNeeded').mockResolvedValue({ needed, counted: true });
  vi.spyOn(svc, 'publishKeyPackage').mockResolvedValue(undefined);
  vi.spyOn(svc, 'publishMintedRound').mockResolvedValue(undefined);
  return svc;
}

const commands = (): string[] => invoke.mock.calls.map((c) => c[0] as string);
const argsOf = (cmd: string) => invoke.mock.calls.find((c) => c[0] === cmd)?.[1];

/** A frame read in this session: its advance is in the live manager, its mark staged for the next write. */
function readAFrame(): void {
  markHistoryFrameConsumed(U, G, 'fp-read');
}

describe('TauriMlsService - the key-package writers carry the seen marks of the advance they write', () => {
  beforeEach(() => {
    invoke.mockReset();
    resetStateLedgersForTests();
    resetSeenCipherCacheForTests();
    hydrateStateLedgers(U, {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('a mint hands the staged mark to the one native write, then publishes', async () => {
    const svc = makeService(2);
    readAFrame();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lire_emis') return {};
      if (cmd === 'generer_key_packages_et_persister') {
        return { fallback: dated(1), pool_packages: [dated(2), dated(3)] };
      }
      return 1;
    });

    await svc.generateKeyPackageImpl(svc._deviceKeyB64);

    expect(argsOf('generer_key_packages_et_persister')).toMatchObject({
      count: 2,
      ledgers: expect.objectContaining({ [STATE_LEDGER.seen(G)]: expect.any(String) }),
    });
    // ONE write: no separate checkpoint the mark could have waited for.
    expect(commands()).not.toContain('sauvegarder_mls_et_persister');
    expect(svc.publishMintedRound).toHaveBeenCalledTimes(1);
  });

  it("a mint asked with '' (biometric) seals under the session key, never the argument", async () => {
    const svc = makeService(2);
    svc._deviceKeyB64 = 'k';
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lire_emis') return {};
      if (cmd === 'generer_key_packages_et_persister') {
        return { fallback: dated(1), pool_packages: [dated(2), dated(3)] };
      }
      return 1;
    });

    await svc.generateKeyPackageImpl('');

    expect(argsOf('generer_key_packages_et_persister')).toMatchObject({ deviceKeyB64: 'k' });
  });

  it('a forget hands the staged mark to the one native write', async () => {
    const svc = makeService();
    readAFrame();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'lire_emis' ? {} : 1));

    await svc.forgetKeyPackages([new Uint8Array([1])]);

    expect(argsOf('oublier_key_packages')).toMatchObject({
      deviceKeyB64: svc._deviceKeyB64,
      ledgers: expect.objectContaining({ [STATE_LEDGER.seen(G)]: expect.any(String) }),
    });
    expect(commands()).not.toContain('sauvegarder_mls_et_persister');
  });

  it('a mint that FAILED leaves the mark staged for the next checkpoint, and publishes nothing', async () => {
    const svc = makeService(2);
    readAFrame();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lire_emis') return {};
      if (cmd === 'generer_key_packages_et_persister') {
        throw 'MLS_STATE_NOT_WRITTEN: write mls.bin: disk full';
      }
      return 1;
    });

    const thrown = await svc.generateKeyPackageImpl(svc._deviceKeyB64).catch((e: unknown) => e);
    // TYPED, so the connection never calls it a deferral (review of #4461), with the cause in it.
    expect(thrown).toBeInstanceOf(KeyPackageRoundNotWrittenError);
    expect((thrown as Error).message).toContain('disk full');

    expect(takeStagedStateLedgers(U)).toEqual(
      expect.objectContaining({ [STATE_LEDGER.seen(G)]: expect.any(String) })
    );
    expect(svc.publishMintedRound).not.toHaveBeenCalled();
  });

  it('waits for a frame between its decrypt and its row before the forget exports', async () => {
    const svc = makeService();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'lire_emis' ? {} : 1));
    const settleRow = await svc.rowsOwed.owe();

    const forgetting = svc.forgetKeyPackages([new Uint8Array([1])]);
    await vi.waitFor(() => expect(svc.rowsOwed['holds']).toBe(1));
    expect(commands()).not.toContain('oublier_key_packages');

    settleRow();
    await forgetting;
    expect(commands()).toContain('oublier_key_packages');
  });

  it('a full pool with a valid last-resort republishes it and writes nothing', async () => {
    const svc = makeService(0);
    invoke.mockImplementation(async (cmd: string) => (cmd === 'last_resort_tenu' ? dated(9) : 1));

    const fallback = await svc.generateKeyPackageImpl(svc._deviceKeyB64);

    expect(Array.from(fallback.bytes)).toEqual([9]);
    expect(svc.publishKeyPackage).toHaveBeenCalledTimes(1);
    expect(commands()).toEqual(['last_resort_tenu']);
  });

  it('a full pool with no valid last-resort mints it through the checkpoint', async () => {
    const svc = makeService(0);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'last_resort_tenu') return null;
      if (cmd === 'lire_emis') return {};
      if (cmd === 'generer_key_packages_et_persister') {
        return { fallback: dated(4), pool_packages: [] };
      }
      return 1;
    });

    await svc.generateKeyPackageImpl(svc._deviceKeyB64);

    expect(argsOf('generer_key_packages_et_persister')).toMatchObject({ count: 0 });
    expect(svc.publishMintedRound).toHaveBeenCalledTimes(1);
  });

  // SHOULD-FIX C of the re-review of #4461: classified at the throw. Only the native code of a
  // checkpoint that failed at its seal or write is a state that could not be written.
  it.each([
    ['no manager', 'MLS_MANAGER_ABSENT: no MLS session is installed in this process'],
    ['no key', 'KEYSTORE_KEY_UNAVAILABLE: the device key is not in the keystore'],
    ['a mint that failed', 'OpenMls(key package generation failed)'],
  ])('%s passes through untyped as a write failure', async (_, refusal) => {
    const svc = makeService(2);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lire_emis') return {};
      if (cmd === 'generer_key_packages_et_persister') throw refusal;
      return 1;
    });

    const got = await svc.generateKeyPackageImpl(svc._deviceKeyB64).catch((e: unknown) => e);

    expect(got).toBe(refusal);
    expect(svc.publishMintedRound).not.toHaveBeenCalled();
  });

  it('rows not stored yet refuse the mint with their own transient type', async () => {
    const svc = makeService(2);
    invoke.mockImplementation(async (cmd: string) => (cmd === 'lire_emis' ? {} : 1));
    (svc as unknown as { bulkIngestObservers: unknown[] }).bulkIngestObservers.push({
      holdRowsForCheckpoint: () => Promise.reject(new Error('idb busy')),
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const got = await svc.generateKeyPackageImpl(svc._deviceKeyB64).catch((e: unknown) => e);

    expect(got).toBeInstanceOf(MlsCheckpointNotWrittenError);
    expect((got as MlsCheckpointNotWrittenError).step).toBe('rows');
    expect(commands()).not.toContain('generer_key_packages_et_persister');
  });
});
