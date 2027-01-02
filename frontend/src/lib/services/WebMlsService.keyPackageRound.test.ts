/**
 * A KEY-PACKAGE ROUND THAT MINTS NOTHING MUST NOT TOUCH THE STATE, AND THAT IS THE ORDINARY ROUND.
 *
 * Read on the user's own production console, 2026-09-16 13:32, an ordinary F5:
 *
 *     [MLS] generateKeyPackage via worker (under mlsLock)
 *     [MLS Worker] generateKeyPackage start needed=0
 *     [MLS] Encrypted state checkpoint persisted. (153 ms)
 *     [RUST::INFO] load_or_create: state composition - 7539305B total; ...   <- in the WORKER
 *     [MLS] Encrypted state checkpoint persisted. (65 ms)
 *     [RUST::INFO] load_or_create: state composition - 7539305B total; ...   <- and again, main thread
 *     [MLS] Encrypted state checkpoint persisted. (63 ms)
 *     KeyPackage published.
 *
 * `needed=0` - the server's pool was full - and the held last-resort was still valid, so the round
 * created no private bundle whatsoever. It still spent a `save_state` over 7 539 303 B, a worker
 * that decrypted the whole state, a `reloadClientFromState` that decrypted it a second time, and
 * three encrypted checkpoints, to publish bytes the delivery service already held.
 *
 * The write exists to make a NEW private bundle durable before its public half is published. With
 * nothing minted there is no new bundle, the state after equals the state before, and the whole
 * round is one HTTP publish.
 */
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/mls-client/mlsWasmLoader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAndInitWasm: vi.fn().mockResolvedValue({ tag: 'wasm-client' }),
}));

const persistMlsStructuralCheckpoint = vi.fn().mockResolvedValue(undefined);
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  persistMlsStructuralCheckpoint: (...args: unknown[]) => persistMlsStructuralCheckpoint(...args),
}));

import { BaseMlsService } from './BaseMlsService';
import { MlsCheckpointNotWrittenError, MlsStateWriteRefusedError } from '$lib/utils/hex';
import { KeyPackageRoundNotWrittenError, type DatedKeyPackage } from '$lib/mls-client/keyPackages';
import { WebMlsService } from './WebMlsService';
import {
  DeliveryDeadlineError,
  MlsDeliveryApi,
  PrekeyCountUnreadableError,
} from '$lib/mls-client/mlsDeliveryApi';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import {
  hydrateStateLedgers,
  resetStateLedgersForTests,
  STATE_LEDGER,
  takeStagedStateLedgers,
} from '$lib/mls-client/stateLedgers';
import { markHistoryFrameConsumed, resetSeenCipherCacheForTests } from '$lib/utils/chat/history';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

const HELD = new Uint8Array([0xbe, 0xef]);
const MINTED = new Uint8Array([0xfa]);
/** 84 days out, which is what openmls stamps on a package it mints. */
const NOT_AFTER = Math.floor(Date.now() / 1000) + 84 * 24 * 60 * 60;

/**
 * A minted binding as wasm-bindgen hands it over: the bytes, the expiry, and a `free` that MUST be
 * called exactly once. The mock carries the real shape rather than a bare `Uint8Array` because the
 * free is the half a test can get wrong silently - a binding nobody releases is a slot of linear
 * memory held for the life of the tab, fifty-one of them per round.
 */
const dated = (bytes: Uint8Array) => ({
  public: bytes,
  notAfterSecs: NOT_AFTER,
  free: vi.fn(),
  [Symbol.dispose]: vi.fn(),
});

/** The shared publish step and its forget, run as the real `BaseMlsService` methods. */
const basePublish = BaseMlsService.prototype as unknown as {
  publishMintedRound: unknown;
  forgetUnservablePool: unknown;
};

function makeCtx(opts: {
  poolOnServer: number | Error;
  held?: Uint8Array;
  fallbackPublish?: Error;
  poolPublish?: Error;
}) {
  const saveState = vi.fn(() => new Uint8Array(16));
  const publishKeyPackage = opts.fallbackPublish
    ? vi.fn().mockRejectedValue(opts.fallbackPublish)
    : vi.fn().mockResolvedValue(undefined);
  const publishKeyPackages = opts.poolPublish
    ? vi.fn().mockRejectedValue(opts.poolPublish)
    : vi.fn().mockResolvedValue(undefined);
  const forgetKeyPackages = vi.fn((kps: Uint8Array[]) => Promise.resolve(kps.length));
  const keystore: { lastResort: Uint8Array | undefined; mints: number } = {
    lastResort: opts.held,
    mints: 0,
  };
  const client = {
    save_state: saveState,
    // STATEFUL, like the keystore it stands for: a minted last-resort is held from then on, and a
    // forget drops it - which is what makes "the next round" a question the fake can answer.
    existing_last_resort_key_package: vi.fn((_now: bigint) =>
      keystore.lastResort ? dated(keystore.lastResort) : undefined
    ),
    generate_last_resort_key_package: vi.fn(() => {
      keystore.mints += 1;
      keystore.lastResort = keystore.mints === 1 ? MINTED : new Uint8Array([0xfa, keystore.mints]);
      return dated(keystore.lastResort);
    }),
    forget_key_packages: vi.fn((publics: Uint8Array[]) => {
      const dropped = publics.filter(
        (p) => keystore.lastResort && p.join() === keystore.lastResort.join()
      ).length;
      if (dropped > 0) keystore.lastResort = undefined;
      return publics.length;
    }),
    generate_key_packages: vi.fn((n: number) =>
      Array.from({ length: n }, (_, i) => dated(new Uint8Array([i])))
    ),
  };
  return {
    ctx: {
      freshStart: false,
      // The main-thread branch, so the assertions are about the STATE WRITE and not about a worker
      // harness: the worker path pays for everything this one does and a round trip besides.
      useKeyPackageWorker: false,
      client,
      delivery: {
        fetchPrekeyCount:
          opts.poolOnServer instanceof Error
            ? vi.fn().mockRejectedValue(opts.poolOnServer)
            : vi.fn().mockResolvedValue(opts.poolOnServer),
      },
      // The real count step, shared by both platforms' rounds.
      oneTimePackagesNeeded: (
        BaseMlsService.prototype as unknown as {
          oneTimePackagesNeeded: () => Promise<{ needed: number; counted: boolean }>;
        }
      ).oneTimePackagesNeeded,
      publishKeyPackage,
      publishKeyPackages,
      forgetKeyPackages,
      mintWriteInFlight: null,
      publishMintedRound: basePublish.publishMintedRound,
      forgetUnservablePool: basePublish.forgetUnservablePool,
      takeBackUnwrittenMint: (
        WebMlsService.prototype as unknown as { takeBackUnwrittenMint: unknown }
      ).takeBackUnwrittenMint,
    },
    client,
    keystore,
    saveState,
    publishKeyPackage,
    publishKeyPackages,
    forgetKeyPackages,
  };
}

const round = (ctx: unknown): Promise<{ bytes: Uint8Array; notAfterSecs: number }> =>
  (
    WebMlsService.prototype as unknown as {
      generateKeyPackageImpl(k: string): Promise<{ bytes: Uint8Array; notAfterSecs: number }>;
    }
  ).generateKeyPackageImpl.call(ctx, 'device-key');

describe('a count nobody gave mints no one-time package and still refreshes the fallback', () => {
  beforeEach(() => persistMlsStructuralCheckpoint.mockClear());

  it('publishes the held fallback and no pool, said once (owner log, 2026-11-25)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, client, publishKeyPackage, publishKeyPackages } = makeCtx({
      poolOnServer: new PrekeyCountUnreadableError('transport', null, new Error('dns')),
      held: HELD,
    });
    await round(ctx);
    expect(client.generate_key_packages).not.toHaveBeenCalled();
    expect(publishKeyPackages).not.toHaveBeenCalled();
    expect(publishKeyPackage).toHaveBeenCalledWith({ bytes: HELD, notAfterSecs: NOT_AFTER });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('mints no one-time package');
    // The line after it says what is known: no count, never "pool full".
    const said = log.mock.calls.flat().join(' ');
    expect(said).toContain('no count, last-resort valid');
    expect(said).not.toContain('pool full');
    warn.mockRestore();
    log.mockRestore();
  });

  it('after a fresh start (no held fallback) still mints and publishes a NEW fallback', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, client, publishKeyPackage } = makeCtx({
      poolOnServer: new PrekeyCountUnreadableError('status', 502),
    });
    await round(ctx);
    expect(client.generate_last_resort_key_package).toHaveBeenCalled();
    expect(publishKeyPackage).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: MINTED, notAfterSecs: NOT_AFTER })
    );
    warn.mockRestore();
  });

  it('a deadline still fails the round', async () => {
    const { ctx, publishKeyPackage } = makeCtx({
      poolOnServer: new (await import('$lib/mls-client/mlsDeliveryApi')).DeliveryDeadlineError(
        'prekey-count',
        1
      ),
      held: HELD,
    });
    await expect(round(ctx)).rejects.toThrow('prekey-count');
    expect(publishKeyPackage).not.toHaveBeenCalled();
  });
});

describe('a key package round that mints nothing writes nothing', () => {
  beforeEach(() => persistMlsStructuralCheckpoint.mockClear());

  it('skips the checkpoint entirely when the pool is full and the last-resort is held', async () => {
    const { ctx, client, publishKeyPackage, publishKeyPackages } = makeCtx({
      poolOnServer: 50,
      held: HELD,
    });

    const fallback = await round(ctx);

    expect(persistMlsStructuralCheckpoint).not.toHaveBeenCalled();
    expect(client.generate_key_packages).not.toHaveBeenCalled();
    expect(client.generate_last_resort_key_package).not.toHaveBeenCalled();
    // The publish still happens: it is the one thing this round is for, and it is an HTTP call
    // over bytes already on disk.
    expect(publishKeyPackage).toHaveBeenCalledWith({ bytes: HELD, notAfterSecs: NOT_AFTER });
    expect(publishKeyPackages).not.toHaveBeenCalled();
    expect(fallback).toEqual({ bytes: HELD, notAfterSecs: NOT_AFTER });
  });

  it('does not even ask the state for a snapshot on that round', async () => {
    // The worker branch opens with `this.client.save_state(deviceKeyB64)` over the whole state.
    // Asserting on the main-thread branch's client proves the round returned before ANY state
    // capture, which is what the worker branch would have gone on to pay for.
    const { ctx, saveState } = makeCtx({ poolOnServer: 50, held: HELD });
    await round(ctx);
    expect(saveState).not.toHaveBeenCalled();
  });

  it('releases the binding it read, because nothing else will', async () => {
    // A wasm-bindgen class owns a slot in the linear memory until it is freed, and the getters
    // copy - so the plain object the round returns outlives the free and the slot does not have to.
    // This is asserted HERE and not only on `keyPackages.test.ts` because this file is the one that
    // exercises the round end to end, and it is the file that went on returning bare `Uint8Array`s
    // after the mint started handing over bindings: CI caught it with `dated.free is not a
    // function`, which is what a mock shaped like the real thing is for.
    const { ctx, client } = makeCtx({ poolOnServer: 50, held: HELD });
    await round(ctx);
    const handed = client.existing_last_resort_key_package.mock.results[0].value;
    expect(handed.free).toHaveBeenCalledTimes(1);
  });

  it('asks for the held package with a BigInt, because the binding takes a u64', async () => {
    // A Number does not convert there, it THROWS - `BigInt.asUintN` rejects any Number, integral or
    // not. That defect once stopped every web client publishing a key package at all, and this
    // round now reads the clock on a second seam where it can happen again.
    const { ctx, client } = makeCtx({ poolOnServer: 50, held: HELD });
    await round(ctx);
    const asked = client.existing_last_resort_key_package.mock.calls[0][0];
    expect(typeof asked).toBe('bigint');
    expect(Math.abs(Number(asked) - Date.now() / 1000)).toBeLessThan(5);
  });
});

describe('a round that does mint still pays for the write it owes', () => {
  beforeEach(() => persistMlsStructuralCheckpoint.mockClear());

  it('checkpoints when the pool needs topping up', async () => {
    const { ctx, client, publishKeyPackages } = makeCtx({ poolOnServer: 48, held: HELD });

    await round(ctx);

    expect(client.generate_key_packages).toHaveBeenCalledWith(2);
    // AWAITED BEFORE THE PUBLISH: a key package whose private half is not on disk is a
    // `NoMatchingKeyPackage` waiting for the first peer that consumes it.
    expect(persistMlsStructuralCheckpoint).toHaveBeenCalledTimes(1);
    expect(publishKeyPackages).toHaveBeenCalledTimes(1);
  });

  it('checkpoints when the last-resort has expired, even with the pool full', async () => {
    // The two halves of the round are independent: a full pool says nothing about the fallback,
    // whose rotation is its own 84-day lifetime since #458.
    const { ctx, client, publishKeyPackage } = makeCtx({ poolOnServer: 50, held: undefined });

    const fallback = await round(ctx);

    expect(client.generate_last_resort_key_package).toHaveBeenCalledTimes(1);
    expect(persistMlsStructuralCheckpoint).toHaveBeenCalledTimes(1);
    expect(publishKeyPackage).toHaveBeenCalledWith({ bytes: MINTED, notAfterSecs: NOT_AFTER });
    expect(fallback).toEqual({ bytes: MINTED, notAfterSecs: NOT_AFTER });
  });
});

/**
 * A POOL WHOSE REQUEST WAS NEVER MADE IS FORGOTTEN, AND ONLY THAT ONE.
 *
 * Measured on the bench iPhone 12 on 2026-12-01: an account at its device limit refused every
 * round's fallback (`DeviceLimitReachedError`), each round had already persisted fifty private
 * bundles, and nothing dropped them - 11 600 one-time bundles, a 31 593 KiB `mls.bin`, and an iOS
 * notification extension killed at its memory limit on every push. The pool's request is only made
 * after the fallback's succeeded, so a failed fallback PROVES no peer can hold one of them.
 */
describe('a round whose fallback is not published forgets the pool it never sent', () => {
  beforeEach(() => persistMlsStructuralCheckpoint.mockClear());

  it('forgets the fifty it minted and still fails the round with the refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { DeviceLimitReachedError } = await import('$lib/mls-client/mlsDeliveryApi');
    const refusal = new DeviceLimitReachedError(15);
    const { ctx, publishKeyPackages, forgetKeyPackages } = makeCtx({
      poolOnServer: 0,
      held: HELD,
      fallbackPublish: refusal,
    });

    await expect(round(ctx)).rejects.toBe(refusal);

    expect(publishKeyPackages).not.toHaveBeenCalled();
    expect(forgetKeyPackages).toHaveBeenCalledTimes(1);
    const forgotten = forgetKeyPackages.mock.calls[0][0];
    expect(forgotten).toHaveLength(50);
    expect(forgotten[7]).toEqual(new Uint8Array([7]));
    expect(warn.mock.calls.flat().join(' ')).toContain('DeviceLimitReachedError');
    warn.mockRestore();
  });

  it('forgets nothing when the fallback was published and the POOL request failed - it may have landed', async () => {
    const { ctx, forgetKeyPackages } = makeCtx({
      poolOnServer: 0,
      held: HELD,
      poolPublish: new Error('request got no answer'),
    });

    await expect(round(ctx)).rejects.toThrow('request got no answer');

    expect(forgetKeyPackages).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 413, 429])(
    'forgets the pool the server refused with %i before storing any of it',
    async (status) => {
      const refusal = new ApiRefusalError(status, null, 'Failed to publish key packages');
      const { ctx, forgetKeyPackages } = makeCtx({ poolOnServer: 0, poolPublish: refusal });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(round(ctx)).rejects.toBe(refusal);

      expect(forgetKeyPackages).toHaveBeenCalledTimes(1);
      expect(forgetKeyPackages.mock.calls[0][0]).toHaveLength(50);
      const said = [...warn.mock.calls, ...error.mock.calls].flat().join(' ');
      expect(said).toContain('stored none of it');
      warn.mockRestore();
      error.mockRestore();
    }
  );

  it('reads nginx own 429 page, thrown by the real publish call, as a pool nobody stored', async () => {
    const api = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: vi.fn(
        async () =>
          new Response('{"statusCode":429,"message":"too many requests"}', {
            status: 429,
            headers: { 'content-type': 'application/json' },
          })
      ) as unknown as typeof fetch,
    });
    const { ctx, forgetKeyPackages } = makeCtx({ poolOnServer: 0 });
    ctx.publishKeyPackages = vi.fn((pool: DatedKeyPackage[]) => api.publishKeyPackages(pool));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(round(ctx)).rejects.toBeInstanceOf(ApiRefusalError);

    expect(forgetKeyPackages).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it.each([
    [400, 'error', 'KEY_PACKAGE_IDENTITY_INVALID'],
    [401, 'warn', null],
    [403, 'warn', null],
    [413, 'warn', null],
    [429, 'warn', null],
  ] as const)('says a %i at %s, with its status and code', async (status, level, code) => {
    const refusal = new ApiRefusalError(status, code, 'x');
    const { ctx } = makeCtx({ poolOnServer: 0, poolPublish: refusal });
    const spies = {
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };

    await expect(round(ctx)).rejects.toBe(refusal);

    const other = level === 'warn' ? 'error' : 'warn';
    const line = `status ${status}, code ${code ?? 'none'}`;
    expect(spies[level].mock.calls.flat().join(' ')).toContain(line);
    expect(spies[other].mock.calls.flat().join(' ')).not.toContain(line);
    spies.warn.mockRestore();
    spies.error.mockRestore();
  });

  it.each([
    ['a 500', new ApiRefusalError(500, null, 'x'), 'status 500'],
    ['a 502', new ApiRefusalError(502, null, 'x'), 'status 502'],
    ['a 408', new ApiRefusalError(408, null, 'x'), 'status 408'],
    ['a non-JSON page', new ApiRefusalError(403, null, 'x', { origin: 'edge' }), 'status 403'],
    ['a deadline', new DeliveryDeadlineError('publish-key-packages', 1), 'deadline'],
    ['a lost link', new TypeError('Failed to fetch'), 'no answer'],
  ])('keeps the pool after %s, which proves nothing', async (_name, failure, answer) => {
    const { ctx, forgetKeyPackages } = makeCtx({ poolOnServer: 0, poolPublish: failure });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(round(ctx)).rejects.toBe(failure);

    expect(forgetKeyPackages).not.toHaveBeenCalled();
    const said = warn.mock.calls.flat().join(' ');
    expect(said).toContain('no proof');
    expect(said).toContain(`, ${answer})`);
    warn.mockRestore();
  });

  it('the web forget WRITES the smaller state when it removed something, and only then', async () => {
    const forget = (
      WebMlsService.prototype as unknown as {
        forgetKeyPackages(kps: Uint8Array[]): Promise<number>;
      }
    ).forgetKeyPackages;
    const removing = { client: { forget_key_packages: vi.fn(() => 3) } };
    expect(await forget.call(removing, [new Uint8Array([1])])).toBe(3);
    expect(persistMlsStructuralCheckpoint).toHaveBeenCalledTimes(1);
    expect(persistMlsStructuralCheckpoint).toHaveBeenCalledWith({ mlsService: removing });

    persistMlsStructuralCheckpoint.mockClear();
    const nothing = { client: { forget_key_packages: vi.fn(() => 0) } };
    expect(await forget.call(nothing, [new Uint8Array([1])])).toBe(0);
    expect(persistMlsStructuralCheckpoint).not.toHaveBeenCalled();
  });

  it('forgets nothing on a round that minted no pool', async () => {
    const { ctx, forgetKeyPackages } = makeCtx({
      poolOnServer: 50,
      held: undefined,
      fallbackPublish: new Error('down'),
    });

    await expect(round(ctx)).rejects.toThrow('down');

    expect(forgetKeyPackages).not.toHaveBeenCalled();
  });
});

/**
 * A FAILED CHECKPOINT PUBLISHES NOTHING (2026-12-05), as on native, where the mint and its write are
 * one command. The round used to log the failure and publish anyway: peers were handed packages
 * whose private half a kill would lose. The checkpoint run here is the REAL one
 * (`BaseMlsService.persistCheckpoint`, as `persistMlsStructuralCheckpoint` calls it outside a
 * session), so the marks it was handed are followed back into the staging.
 */
describe('a key package round whose checkpoint fails', () => {
  const U = 'u-web-kp';
  const base = BaseMlsService.prototype as unknown as Record<string, unknown>;
  /** The web checkpoint's own failure at its store: a state that could not be written. */
  const storeFailure = () => new MlsCheckpointNotWrittenError('store', new Error('quota exceeded'));

  beforeEach(() => {
    persistMlsStructuralCheckpoint.mockReset();
    resetStateLedgersForTests();
    resetSeenCipherCacheForTests();
    hydrateStateLedgers(U, {});
  });
  afterEach(() => {
    persistMlsStructuralCheckpoint.mockResolvedValue(undefined);
    vi.restoreAllMocks();
  });

  /** The fields the REAL checkpoint body reads, over a write that fails. */
  function withFailingCheckpoint(ctx: object, failure: unknown = storeFailure()) {
    Object.assign(ctx, {
      userId: U,
      currentDeviceKeyB64: 'k',
      writeCheckpoint: vi.fn().mockRejectedValue(failure),
      owedSendBurns: new Map(),
      unprovenSendRatchets: new Set(),
      inboundApplied: 0,
      durableApplied: 0,
      bulkIngestObservers: [],
      checkpointTurns: new CheckpointTurns(),
      rowsOwed: new RowsOwedLedger(),
      persistCheckpoint: base.persistCheckpoint,
      checkpointBody: base.checkpointBody,
      sendRatchetsNotDurable: base.sendRatchetsNotDurable,
      stageCheckpointLedgers: base.stageCheckpointLedgers,
      ackOwedFromState: new Set<string>(),
      appliedAwaitingAck: new Map<string, number>(),
      // No send counted here, and no IndexedDB in this runtime to read one from.
      emittedForCheckpoint: vi.fn().mockResolvedValue({}),
      holdRowsForExport: base.holdRowsForExport,
    });
    persistMlsStructuralCheckpoint.mockImplementationOnce(
      (fallback: { mlsService: { persistCheckpoint(): Promise<void> } }) =>
        fallback.mlsService.persistCheckpoint()
    );
  }

  it('publishes nothing, throws it TYPED with its cause, logs nothing itself, and keeps the mark staged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ctx, publishKeyPackage, publishKeyPackages } = makeCtx({ poolOnServer: 0 });
    withFailingCheckpoint(ctx);
    // A frame read this session: its mark is owed to the write that holds its advance.
    markHistoryFrameConsumed(U, 'g-web', 'fp-read');

    const thrown = await round(ctx).catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(KeyPackageRoundNotWrittenError);
    expect(String((thrown as Error).message)).toContain('quota exceeded');
    expect(publishKeyPackage).not.toHaveBeenCalled();
    expect(publishKeyPackages).not.toHaveBeenCalled();
    // Said ONCE, by the caller that reads the type - not here as well.
    expect(error).not.toHaveBeenCalled();
    expect(takeStagedStateLedgers(U)).toEqual(
      expect.objectContaining({ [STATE_LEDGER.seen('g-web')]: expect.any(String) })
    );
  });
  // MUST-FIX of the review of #4461: the round whose checkpoint failed minted a last-resort into the
  // live client. Left there, the NEXT round (pool full) found it held and published it, with no
  // private half on disk. Taken back, the next round mints again and publishes only what it wrote.
  it('the NEXT round publishes nothing the failed one minted', async () => {
    const { ctx, keystore, publishKeyPackage } = makeCtx({ poolOnServer: 50 });
    withFailingCheckpoint(ctx);

    await expect(round(ctx)).rejects.toBeInstanceOf(KeyPackageRoundNotWrittenError);
    expect(keystore.lastResort).toBeUndefined();

    persistMlsStructuralCheckpoint.mockResolvedValueOnce(undefined);
    await round(ctx);

    expect(publishKeyPackage).toHaveBeenCalledTimes(1);
    const published = publishKeyPackage.mock.calls[0][0] as { bytes: Uint8Array };
    // The second mint, which the second checkpoint wrote - never the first, which nothing wrote.
    expect(Array.from(published.bytes)).toEqual([0xfa, 2]);
  });

  // SHOULD-FIX C of the re-review of #4461: only a failure AT THE STORE OR THE EXPORT is a state that
  // could not be written. Rows not stored yet, and a refused write, keep their own type and line.
  it.each([
    ['rows not stored yet', () => new MlsCheckpointNotWrittenError('rows', new Error('idb busy'))],
    ['a refused write', () => new MlsStateWriteRefusedError('follower-tab')],
  ])('%s passes through with its own type, and still publishes nothing', async (_, failure) => {
    const { ctx, publishKeyPackage } = makeCtx({ poolOnServer: 0 });
    const thrown = failure();
    withFailingCheckpoint(ctx, thrown);
    persistMlsStructuralCheckpoint.mockReset();
    persistMlsStructuralCheckpoint.mockRejectedValueOnce(thrown);

    const got = await round(ctx).catch((e: unknown) => e);

    expect(got).toBe(thrown);
    expect(got).not.toBeInstanceOf(KeyPackageRoundNotWrittenError);
    expect(publishKeyPackage).not.toHaveBeenCalled();
  });

  // SHOULD-FIX B: an abandoned round A still writing its mint, and a round B asked meanwhile with a
  // full pool. B used to read A's last-resort from the live client and publish it before A's
  // checkpoint landed. Now B waits for A's write; A's write fails and takes it back, so B mints its
  // own and publishes only what its own checkpoint wrote.
  it('a round asked while a mint is still writing waits for that write before republishing', async () => {
    const { ctx, publishKeyPackage, keystore } = makeCtx({ poolOnServer: 50 });
    let failA!: (e: unknown) => void;
    persistMlsStructuralCheckpoint.mockReset();
    persistMlsStructuralCheckpoint.mockImplementationOnce(
      () => new Promise<void>((_, reject) => (failA = reject))
    );
    persistMlsStructuralCheckpoint.mockResolvedValue(undefined);

    const roundA = round(ctx).catch((e: unknown) => e);
    await vi.waitFor(() => expect(failA).toBeTypeOf('function'));
    // A's last-resort is in the live client, and not on disk.
    expect(keystore.lastResort).toBeDefined();
    const roundB = round(ctx);
    await Promise.resolve();
    expect(publishKeyPackage).not.toHaveBeenCalled();

    failA(storeFailure());
    expect(await roundA).toBeInstanceOf(KeyPackageRoundNotWrittenError);
    await roundB;

    expect(publishKeyPackage).toHaveBeenCalledTimes(1);
    expect(Array.from((publishKeyPackage.mock.calls[0][0] as { bytes: Uint8Array }).bytes)).toEqual(
      [0xfa, 2]
    );
  });

  // SHOULD-1 of the re-review of #4461: TWO rounds waiting on the same write both wake. The first
  // mints and puts its OWN write in flight; the second must wait for that one too, or it republishes
  // the first's last-resort before any checkpoint holds it.
  it('two rounds waiting on one write: the second also waits for the mint of the first', async () => {
    const { ctx, publishKeyPackage, keystore } = makeCtx({ poolOnServer: 50 });
    let failA0!: (e: unknown) => void;
    let landA1!: () => void;
    persistMlsStructuralCheckpoint.mockReset();
    persistMlsStructuralCheckpoint
      .mockImplementationOnce(() => new Promise<void>((_, reject) => (failA0 = reject)))
      .mockImplementationOnce(() => new Promise<void>((resolve) => (landA1 = resolve)))
      .mockResolvedValue(undefined);

    const a0 = round(ctx).catch((e: unknown) => e);
    await vi.waitFor(() => expect(failA0).toBeTypeOf('function'));
    // Both rounds are WAITING on A0's write before it settles - asserted on their own line, not on time.
    const log = vi.spyOn(console, 'log');
    const waiting = () =>
      log.mock.calls.filter(([line]) => String(line).includes('waits for the write of a mint'))
        .length;
    const a1 = round(ctx);
    const a2 = round(ctx);
    await vi.waitFor(() => expect(waiting()).toBe(2));
    log.mockRestore();

    failA0(storeFailure());
    expect(await a0).toBeInstanceOf(KeyPackageRoundNotWrittenError);
    await vi.waitFor(() => expect(landA1).toBeTypeOf('function'));
    // A1 minted and is writing; its last-resort is in the live client and NOT on disk.
    expect(Array.from(keystore.lastResort ?? [])).toEqual([0xfa, 2]);
    await Promise.resolve();
    await Promise.resolve();
    expect(publishKeyPackage).not.toHaveBeenCalled();

    landA1();
    await Promise.all([a1, a2]);
    expect(publishKeyPackage).toHaveBeenCalledTimes(2);
    for (const [kp] of publishKeyPackage.mock.calls) {
      expect(Array.from((kp as { bytes: Uint8Array }).bytes)).toEqual([0xfa, 2]);
    }
  });
});

/**
 * THE POOL IS TOPPED UP WHILE CONNECTED (provoking test, 2026-12-11).
 *
 * Stands in for the device reading "create groups until `key_packages_low`, read the log and the
 * prekey count": a stateful server pool is drawn down by claims, the delivery service's rule sends
 * the frame once fewer than 25 remain, the frame goes through the real dispatcher and the real top-up
 * into the real round, and the server count must read 50 again with no second connection.
 */
describe('a key_packages_low frame refills the pool to fifty without a reconnection', () => {
  it('logs the top-up, mints only what is missing and leaves the server at fifty', async () => {
    const { topUpKeyPackagesOnLowSignal } = await import('$lib/mls-client/keyPackageTopUp');
    const { ctx, client } = makeCtx({ poolOnServer: 50, held: HELD });
    let usable = 50;
    (ctx.delivery as { fetchPrekeyCount: unknown }).fetchPrekeyCount = vi.fn(async () => usable);
    (ctx as { publishKeyPackages: unknown }).publishKeyPackages = vi.fn(async (pool: unknown[]) => {
      usable += pool.length;
    });

    const logged: string[] = [];
    const svc = new WebMlsService(testServiceEnvironment()) as unknown as {
      routeFrame(frame: Record<string, unknown>, type: string): Promise<void>;
      onKeyPackagesLow(cb: (usable: number | null) => void): void;
    };
    let topUps: Promise<unknown> = Promise.resolve();
    svc.onKeyPackagesLow((n) => {
      topUps = topUpKeyPackagesOnLowSignal(
        { generateKeyPackage: () => round(ctx) },
        'device-key',
        n,
        (line) => logged.push(line)
      );
    });

    // Twenty-six claims draw the pool to 24; the delivery service's rule says "low" below 25.
    for (let claim = 0; claim < 26; claim++) {
      usable -= 1;
      if (usable < 25)
        await svc.routeFrame({ type: 'key_packages_low', usable }, 'key_packages_low');
    }
    await expect(topUps).resolves.toBe('topped-up');

    expect(logged).toEqual([
      '[KP] key_packages_low - 24 one-time package(s) left, topping the pool up now',
    ]);
    expect(client.generate_key_packages).toHaveBeenCalledWith(26);
    expect(usable).toBe(50);
  });
});
