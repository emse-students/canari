// @vitest-environment happy-dom
const loadAndInitWasm = vi.hoisted(() => vi.fn());

vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/mls-client/mlsWasmLoader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAndInitWasm,
}));

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { MlsStateVerdictError } from '$lib/mls-client/mlsStateSeal';
import { WebMlsService } from './WebMlsService';
import {
  loadMlsState,
  tagMlsSnapshot,
  MLS_STATE_ENCRYPTED_KEY,
  MLS_STATE_VERSION_KEY,
  MLS_STATE_WRITER_KEY,
  MlsStateWriteRefusedError,
} from '$lib/utils/hex';
import {
  installFakeMlsIndexedDb,
  type FakeMlsIndexedDb,
} from '$lib/utils/fakeMlsIndexedDb.test-helper';

const MISMATCH = new MlsStateVerdictError(
  'IDENTITY_MISMATCH',
  'expected u:web-u-new but state contains u:web-u-old'
);

/**
 * THE WIRING OF THE VERSION GUARD'S ADOPTION IN THE WEB SERVICE (2026-12-05), against the real
 * `utils/hex` over a fake IndexedDB: the guard lets a client replace only the stored state it was
 * installed over, so the service must say WHICH - at every install, and at a rotation's fresh start.
 * Only the WASM client is stubbed; the checkpoint is the one production runs.
 */
function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u',
    deviceId: 'web-u-new',
    delivery: { userId: '', deviceId: '' },
    freshStart: false,
    stateWasExpected: true,
    resolveDeviceId: vi.fn().mockResolvedValue('web-u-new'),
    loadStateWithKey: WebMlsService.prototype['loadStateWithKey'],
    loadFreshStateReplacingUnopened: WebMlsService.prototype['loadFreshStateReplacingUnopened'],
    classifyStateLoadFailure: WebMlsService.prototype['classifyStateLoadFailure'],
    generateDeviceId: vi.fn().mockReturnValue('web-u-fresh'),
    // The client's capture, tagged at the capture as `saveStatePlain` does.
    saveState: vi.fn(async () => tagMlsSnapshot(new Uint8Array([7]), 'checkpoint')),
    deleteDevice: vi.fn().mockResolvedValue(undefined),
    endDocumentAfterRefusedRotation: vi.fn(),
    owedSendBurns: new Map(),
    appliedAwaitingAck: new Map<string, number>(),
    ackOwedFromState: new Set<string>(),
    unprovenSendRatchets: new Set(),
    owedBurnInFlight: new Map(),
    sendRatchetsNotDurable: WebMlsService.prototype['sendRatchetsNotDurable'],
    rotateDeviceIdentity: WebMlsService.prototype['rotateDeviceIdentity'],
    parkWhileHandedOff: async () => {},
    enterHandOffGate: async () => () => {},
    rotateDeviceIdentityBody: (
      Object.getPrototypeOf(WebMlsService.prototype) as Record<string, unknown>
    ).rotateDeviceIdentityBody,
    reopenGatewaySocketAfterRotation: vi.fn(),
    retireAbandonedIds: WebMlsService.prototype['retireAbandonedIds'],
    deleteAbandonedDevice: WebMlsService.prototype['deleteAbandonedDevice'],
    gatewaySocketSettled: WebMlsService.prototype['gatewaySocketSettled'],
    isWsOpen: () => false,
    socketStepsPending: 0,
    persistCheckpoint: WebMlsService.prototype['persistCheckpoint'],
    holdRowsForExport: WebMlsService.prototype['holdRowsForExport'],
    checkpointBody: WebMlsService.prototype['checkpointBody'],
    checkpointTurns: new CheckpointTurns(),
    rowsOwed: new RowsOwedLedger(),
    bulkIngestObservers: [],
    writeCheckpoint: WebMlsService.prototype['writeCheckpoint'],
    stateWritesEnded: false,
    ...overrides,
  };
}

const initImpl = (ctx: unknown, state?: Uint8Array): Promise<void> =>
  (
    WebMlsService.prototype as unknown as {
      _initImpl(u: string, k: string, s?: Uint8Array, o?: unknown): Promise<void>;
    }
  )._initImpl.call(ctx, 'u', 'key-b64', state, { noFreshStart: true });

const persist = (ctx: unknown): Promise<void> =>
  (
    WebMlsService.prototype as unknown as { persistCheckpoint(): Promise<void> }
  ).persistCheckpoint.call(ctx);

describe('WebMlsService: the client adopts the stored state it is installed over', () => {
  let store: Map<string, unknown>;
  let fake: FakeMlsIndexedDb;

  beforeAll(() => {
    fake = installFakeMlsIndexedDb();
    store = fake.store;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    store.clear();
    localStorage.clear();
    loadAndInitWasm.mockReset();
    // Another document's state: the writer record names a writer this document never was.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([1]));
    store.set(MLS_STATE_VERSION_KEY, 50);
    store.set(MLS_STATE_WRITER_KEY, { writer: 'another-document', version: 50 });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('an install over the stored state adopts it: the checkpoint replaces it', async () => {
    loadAndInitWasm.mockResolvedValue({});
    const ctx = makeCtx();
    await initImpl(ctx, (await loadMlsState('u'))!);
    await persist(ctx);
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([7]));
  });

  it('a rotation over a state that did not open, during a login, replaces it - it was refused as stale before', async () => {
    // The stored state names another device: the first load mismatches, the fresh one opens.
    loadAndInitWasm.mockRejectedValueOnce(MISMATCH).mockResolvedValueOnce({});
    const ctx = makeCtx();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(initImpl(ctx, (await loadMlsState('u'))!)).resolves.toBeUndefined();

    expect(ctx.deviceId).toBe('web-u-fresh');
    expect(localStorage.getItem('mls_device_id_u')).toBe('web-u-fresh');
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([7]));
  });

  it('and is still refused when another document wrote between its read and its write', async () => {
    loadAndInitWasm.mockRejectedValueOnce(MISMATCH).mockResolvedValueOnce({});
    const ctx = makeCtx();
    const state = (await loadMlsState('u'))!;
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([5]));
    store.set(MLS_STATE_VERSION_KEY, 51);
    store.set(MLS_STATE_WRITER_KEY, { writer: 'a-third-document', version: 51 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const failure = await initImpl(ctx, state).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MlsStateWriteRefusedError);
    expect((failure as MlsStateWriteRefusedError).outcome).toBe('stale');
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([5]));
    expect(ctx.deleteDevice).not.toHaveBeenCalled();
    // A login's refusal fails the init; the reload is a live session's.
    expect(ctx.endDocumentAfterRefusedRotation).not.toHaveBeenCalled();
  });

  it('an install that FAILED adopts nothing: the next checkpoint over that state is refused', async () => {
    loadAndInitWasm.mockRejectedValue(new Error('not a state'));
    // A record no earlier install of this module (one document for the whole file) adopted.
    store.set(MLS_STATE_VERSION_KEY, 60);
    store.set(MLS_STATE_WRITER_KEY, { writer: 'never-adopted', version: 60 });
    const ctx = makeCtx();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(initImpl(ctx, (await loadMlsState('u'))!)).rejects.toBeTruthy();
    await expect(persist(ctx)).rejects.toMatchObject({ outcome: 'stale' });
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([1]));
  });

  it('a FAILED transaction is accused at error and typed `store`: nothing was stored', async () => {
    loadAndInitWasm.mockResolvedValue({});
    const ctx = makeCtx();
    await initImpl(ctx, (await loadMlsState('u'))!);
    fake.failNextGetOf(MLS_STATE_WRITER_KEY);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(persist(ctx)).rejects.toMatchObject({
      name: 'MlsCheckpointNotWrittenError',
      step: 'store',
    });
    expect(error.mock.calls.some((c) => String(c[0]).includes('transaction failed'))).toBe(true);
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([1]));
  });
});
