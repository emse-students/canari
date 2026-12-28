// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));

const reportMlsSessionLost = vi.fn();
vi.mock('$lib/mls-client/mlsSessionLoss', () => ({
  reportMlsSessionLost: (why: string) => reportMlsSessionLost(why),
}));

import { TauriMlsService } from './TauriMlsService';
import { MlsReloadFailedError, MlsSessionVacantError } from '$lib/mls-client';
import { StagedCommitPendingError } from '$lib/mls-client/commitSubmission';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import type { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import {
  hydrateStateLedgers,
  resetStateLedgersForTests,
  STATE_LEDGER,
} from '$lib/mls-client/stateLedgers';
import { markHistoryFrameConsumed, resetSeenCipherCacheForTests } from '$lib/utils/chat/history';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The resume reload must not put a ratchet BACK, and the refusal is decided natively.
 *
 * `recharger_mls_au_resume` answers with a typed outcome. `reload_is_monotonic` grades EPOCHS, and a
 * send or a decrypted frame moves a GENERATION inside one: the native command asks the live manager
 * (`has_unsaved_ratchet_advance`) under the manager lock, so a receive is covered as well as a send
 * and nothing can land between the check and the swap. What THIS side owes is the consequence: on
 * `live-ahead` it persists the live state, and on every other outcome it does not.
 */
interface ServiceInternals {
  _deviceKeyB64: string;
  isHandedOff: boolean;
  holdForHandOff(): Promise<void>;
  releaseHandOff(why: string): void;
  unresolvedGroups: Set<string> | null;
  reloadStateFromDisk(): Promise<void>;
  settleUnresolvedCommits(): Promise<void>;
}

function makeService(): ServiceInternals {
  const svc = new TauriMlsService(testServiceEnvironment()) as unknown as ServiceInternals;
  svc._deviceKeyB64 = 'a'.repeat(44);
  // The settle a reload starts is its own test below; here it crosses into nothing.
  vi.spyOn(svc, 'settleUnresolvedCommits').mockResolvedValue(undefined);
  return svc;
}

const commands = (): string[] => invoke.mock.calls.map((c) => c[0] as string);

describe('TauriMlsService.reloadStateFromDisk - the resume that must not rewind a ratchet', () => {
  beforeEach(() => {
    invoke.mockReset();
    reportMlsSessionLost.mockClear();
  });

  it('refreshes the group cache AND each epoch when mls.bin was installed', async () => {
    const svc = makeService();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'reloaded' : cmd === 'obtenir_epoch' ? 3 : ['g1']
    );
    await svc.reloadStateFromDisk();
    expect(commands()).toEqual(['recharger_mls_au_resume', 'lister_groupes', 'obtenir_epoch']);
  });

  it('notes a tree change for every held group when mls.bin was installed (round 6)', async () => {
    const env = testServiceEnvironment();
    const svc = new TauriMlsService(env) as unknown as ServiceInternals;
    svc._deviceKeyB64 = 'a'.repeat(44);
    vi.spyOn(svc, 'settleUnresolvedCommits').mockResolvedValue(undefined);
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume'
        ? 'reloaded'
        : cmd === 'obtenir_epoch'
          ? 3
          : ['g-reload-a', 'g-reload-b']
    );
    await svc.reloadStateFromDisk();
    expect(env.groupTreeChanges.map((c) => c.groupId).sort()).toEqual(['g-reload-a', 'g-reload-b']);
  });

  it('settles what the installed state holds staged, after dropping the index the old state built', async () => {
    // A background Welcome staged its Add in mls.bin and never read the answer: the state this
    // reload installed holds a commit this session has never seen, and a send must not pass it.
    const svc = makeService();
    svc.unresolvedGroups = new Set();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'reloaded' : cmd === 'obtenir_epoch' ? 3 : ['g1']
    );
    await svc.reloadStateFromDisk();
    expect(svc.unresolvedGroups).toBeNull();
    expect(svc.settleUnresolvedCommits).toHaveBeenCalledTimes(1);
  });

  it('drops the index BEFORE the swap, so a send racing it re-reads the state', async () => {
    const svc = makeService();
    svc.unresolvedGroups = new Set();
    let atSwap: Set<string> | null | undefined;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'recharger_mls_au_resume') {
        atSwap = svc.unresolvedGroups;
        return 'nothing-on-disk';
      }
      return 8;
    });
    await svc.reloadStateFromDisk();
    expect(atSwap).toBeNull();
  });

  it.each(['live-ahead', 'nothing-on-disk', 'epoch-regression'])(
    'settles nothing on %s - the live state, which this session already indexed, is kept',
    async (outcome) => {
      const svc = makeService();
      invoke.mockImplementation(async (cmd: string) =>
        cmd === 'recharger_mls_au_resume' ? outcome : 8
      );
      await svc.reloadStateFromDisk();
      expect(svc.settleUnresolvedCommits).not.toHaveBeenCalled();
    }
  );

  it('PERSISTS the live state when the native side reports it is ahead of the file', async () => {
    const svc = makeService();
    // A RECEIVE the file does not hold: no send was counted, which is what the old WebView-side
    // watermark could not see and why this had to move into Rust.
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'live-ahead' : 8
    );
    await svc.reloadStateFromDisk();
    // Leaving the divergence on disk would only move the same rewind to the next resume, and would
    // hand a background engine a starting state that is already behind.
    expect(commands()).toContain('sauvegarder_mls_et_persister');
    expect(commands()).not.toContain('lister_groupes');
  });

  it.each(['nothing-on-disk', 'epoch-regression'])(
    'does nothing more on %s: no persist, no cache refresh',
    async (outcome) => {
      const svc = makeService();
      invoke.mockResolvedValue(outcome);
      await svc.reloadStateFromDisk();
      expect(commands()).toEqual(['recharger_mls_au_resume']);
    }
  );

  it('a live-ahead after a hand-off is an ACCUSATION - an ungated path advanced the ratchet', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'live-ahead' : 8
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await svc.reloadStateFromDisk();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('an UNGATED path advanced'));
    expect(svc.isHandedOff).toBe(false);
    error.mockRestore();
  });

  it('an answered reload ends the hand-off: the parked operations run on the reloaded state', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    invoke.mockResolvedValue('nothing-on-disk');
    await svc.reloadStateFromDisk();
    expect(svc.isHandedOff).toBe(false);
  });

  it('a reload that failed and may pass REJECTS, typed, and keeps the hand-off held', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    invoke.mockRejectedValue('mls_bin write lock poisoned');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(svc.reloadStateFromDisk()).rejects.toBeInstanceOf(MlsReloadFailedError);
    expect(svc.isHandedOff).toBe(true);
    expect(reportMlsSessionLost).not.toHaveBeenCalled();
    error.mockRestore();
    svc.releaseHandOff('test');
  });

  it('a saved state the key cannot open is a lost session: reported, and the resume stops', async () => {
    const svc = makeService();
    invoke.mockRejectedValue('MLS_RELOAD_UNREADABLE: reload mls.bin: decrypt failed');
    await expect(svc.reloadStateFromDisk()).rejects.toBeInstanceOf(MlsSessionVacantError);
    expect(reportMlsSessionLost).toHaveBeenCalledWith('resume could not open the saved state');
  });

  // ROWS BEFORE RATCHET (review of #3851): the live-ahead write is a checkpoint, so it waits for a
  // frame between its decrypt and its row before it exports - and the hand-off is released first, so
  // a mark can never wait on work the hand-off parks while the write waits on that mark.
  it('a live-ahead write waits for an owed row, and is taken only once the hand-off is released', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    const rowsOwed = (svc as unknown as { rowsOwed: RowsOwedLedger }).rowsOwed;
    // A handler that decrypted and has not stored its row yet.
    const settleRow = await rowsOwed.owe();
    let handedOffAtPersist: boolean | undefined;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') handedOffAtPersist = svc.isHandedOff;
      return cmd === 'recharger_mls_au_resume' ? 'live-ahead' : 8;
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const resumed = svc.reloadStateFromDisk();
    await vi.waitFor(() => expect(svc.isHandedOff).toBe(false));
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    // The row is owed: nothing is exported.
    expect(commands()).not.toContain('sauvegarder_mls_et_persister');

    settleRow();
    await resumed;
    expect(commands()).toContain('sauvegarder_mls_et_persister');
    expect(handedOffAtPersist).toBe(false);
    error.mockRestore();
  });

  // The live-ahead write is a CHECKPOINT: the seen marks staged since the last one ride the same
  // command, so the advance never lands without them (a re-accusation at the next cold start).
  it('the ledgers ride the live-ahead write', async () => {
    const svc = makeService();
    (svc as unknown as { userId: string }).userId = 'u-ledgers';
    hydrateStateLedgers('u-ledgers', {});
    markHistoryFrameConsumed('u-ledgers', 'g-read', 'fp-read');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'recharger_mls_au_resume') return 'live-ahead';
      if (cmd === 'lire_emis') return {};
      return 8;
    });
    await svc.reloadStateFromDisk();
    const write = invoke.mock.calls.find((c) => c[0] === 'sauvegarder_mls_et_persister');
    expect(write?.[1]).toMatchObject({
      ledgers: expect.objectContaining({ [STATE_LEDGER.seen('g-read')]: expect.any(String) }),
    });
    resetStateLedgersForTests();
    resetSeenCipherCacheForTests();
  });

  it('survives a failed persist after live-ahead without aborting the resume', async () => {
    const svc = makeService();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'recharger_mls_au_resume') return 'live-ahead';
      throw new Error('disk full');
    });
    await expect(svc.reloadStateFromDisk()).resolves.toBeUndefined();
  });

  // A RE-SEAL UNDER A NEW KEY (a PIN change, the move to the hardware-held key) moves the key the
  // reload opens the file with: a resume after it must never land on the PIN gate because of it.
  it('reloads with the key a re-seal moved to, never the one before it', async () => {
    const svc = makeService();
    const resealed = 'c'.repeat(44);
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 0
    );
    // The push context the re-seal also refreshes is another seam, and reaches the network.
    vi.spyOn(
      svc as unknown as { storeSessionPushContext(): void },
      'storeSessionPushContext'
    ).mockImplementation(() => {});
    await (svc as unknown as { changeDeviceKey(k: string): Promise<void> }).changeDeviceKey(
      resealed
    );
    await svc.reloadStateFromDisk();
    const reload = invoke.mock.calls.find((c) => c[0] === 'recharger_mls_au_resume');
    expect(reload?.[1]).toMatchObject({ deviceKeyB64: resealed });
    expect(reportMlsSessionLost).not.toHaveBeenCalled();
  });

  it('asks the native cache for a missing key, and reloads with it', async () => {
    const svc = makeService();
    svc._deviceKeyB64 = '';
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recuperer_cle_session_mls' ? 'b'.repeat(44) : 'nothing-on-disk'
    );
    await svc.reloadStateFromDisk();
    expect(commands()).toEqual(['recuperer_cle_session_mls', 'recharger_mls_au_resume']);
  });

  it('no key anywhere is a lost session: reported, nothing reloaded, the resume stops', async () => {
    const svc = makeService();
    svc._deviceKeyB64 = '';
    invoke.mockResolvedValue(null);
    await expect(svc.reloadStateFromDisk()).rejects.toBeInstanceOf(MlsSessionVacantError);
    expect(commands()).toEqual(['recuperer_cle_session_mls']);
    expect(reportMlsSessionLost).toHaveBeenCalledWith('resume found no device key');
  });
});

describe('TauriMlsService.encryptForSend - the state refuses a send its staged commit forbids', () => {
  beforeEach(() => {
    invoke.mockReset();
  });
  const encrypt = (svc: ServiceInternals) =>
    (
      svc as unknown as { encryptForSend(g: string, b: Uint8Array): Promise<AuthoredFrame> }
    ).encryptForSend('g-1', new Uint8Array([9]));

  it('returns the sealed frame and its author proof', async () => {
    invoke.mockResolvedValue({ status: 'sealed', ciphertext: [1, 2], authorProof: [3] });
    await expect(encrypt(makeService())).resolves.toEqual({
      sealed: new Uint8Array([1, 2]),
      authorProof: new Uint8Array([3]),
    });
  });

  it('throws the TYPED refusal the send path settles, when a commit is staged', async () => {
    invoke.mockResolvedValue({ status: 'commitPending' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(encrypt(makeService())).rejects.toBeInstanceOf(StagedCommitPendingError);
    warn.mockRestore();
  });
});

describe('TauriMlsService.changeDeviceKey - the re-seal and the native key-package writers', () => {
  beforeEach(() => {
    invoke.mockReset();
    reportMlsSessionLost.mockClear();
  });

  const reseal = (svc: ServiceInternals, key: string): Promise<void> =>
    (svc as unknown as { changeDeviceKey(k: string): Promise<void> }).changeDeviceKey(key);
  const forget = (svc: ServiceInternals): Promise<number> =>
    (svc as unknown as { forgetKeyPackages(kps: Uint8Array[]): Promise<number> }).forgetKeyPackages(
      [new Uint8Array([1])]
    );
  const quietPushContext = (svc: ServiceInternals): void => {
    vi.spyOn(
      svc as unknown as { storeSessionPushContext(): void },
      'storeSessionPushContext'
    ).mockImplementation(() => {});
  };

  // A REJECTED RE-SEAL MOVES NO KEY (review of #4375): the field moved before the write once, and the
  // next forget sealed `mls.bin` under a key the vault never received.
  it('a re-seal that failed leaves the key where the disk is, and a later forget seals under it', async () => {
    const svc = makeService();
    const old = svc._deviceKeyB64;
    quietPushContext(svc);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') throw new Error('disk full');
      return 1;
    });
    await expect(reseal(svc, 'n'.repeat(44))).rejects.toThrow('disk full');
    expect(svc._deviceKeyB64).toBe(old);
    await forget(svc);
    const forgetCall = invoke.mock.calls.find((c) => c[0] === 'oublier_key_packages');
    expect(forgetCall?.[1]).toMatchObject({ deviceKeyB64: old });
  });

  it('the re-seal hands its new key AND its ledgers to the one native write', async () => {
    const svc = makeService();
    (svc as unknown as { userId: string }).userId = 'u-reseal';
    hydrateStateLedgers('u-reseal', {});
    markHistoryFrameConsumed('u-reseal', 'g-reseal', 'fp-reseal');
    quietPushContext(svc);
    invoke.mockImplementation(async (cmd: string) => (cmd === 'lire_emis' ? {} : 1));
    const next = 'n'.repeat(44);
    await reseal(svc, next);
    const write = invoke.mock.calls.find((c) => c[0] === 'sauvegarder_mls_et_persister');
    expect(write?.[1]).toMatchObject({
      deviceKeyB64: next,
      ledgers: expect.objectContaining({ [STATE_LEDGER.seen('g-reseal')]: expect.any(String) }),
    });
    expect(svc._deviceKeyB64).toBe(next);
    resetStateLedgersForTests();
    resetSeenCipherCacheForTests();
  });

  // NEVER NESTED (second review of #4375): the key-package writers take a shared turn of their own, so
  // reached from inside a checkpoint or a re-seal they would wait for a re-seal queued behind that very
  // turn. Neither write may reach them.
  it('neither a checkpoint nor a re-seal reaches a key-package writer', async () => {
    const svc = makeService();
    quietPushContext(svc);
    const internals = svc as unknown as {
      generateKeyPackageImpl(k: string): Promise<unknown>;
      forgetKeyPackages(kps: Uint8Array[]): Promise<number>;
      persistCheckpoint(): Promise<void>;
    };
    const mint = vi.spyOn(internals, 'generateKeyPackageImpl');
    const drop = vi.spyOn(internals, 'forgetKeyPackages');
    invoke.mockImplementation(async (cmd: string) => (cmd === 'lire_emis' ? {} : 1));
    await internals.persistCheckpoint();
    await reseal(svc, 'n'.repeat(44));
    expect(commands()).toContain('sauvegarder_mls_et_persister');
    expect(mint).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
    expect(commands()).not.toContain('generer_key_packages_et_persister');
    expect(commands()).not.toContain('oublier_key_packages');
  });

  // THE OLD-KEY RACE, FOR A WRITER THAT IS NOT A CHECKPOINT: a forget asked while the re-seal writes
  // waits for it, and reads the key it left - never the one it moved away from.
  it('a forget asked during the re-seal runs after it, under the new key', async () => {
    const svc = makeService();
    quietPushContext(svc);
    let landReseal!: () => void;
    const order: string[] = [];
    invoke.mockImplementation(async (cmd: string, args?: { deviceKeyB64?: string }) => {
      if (cmd === 'sauvegarder_mls_et_persister') {
        await new Promise<void>((r) => (landReseal = r));
        order.push(`reseal:${args?.deviceKeyB64?.[0]}`);
        return 1;
      }
      if (cmd === 'oublier_key_packages') order.push(`forget:${args?.deviceKeyB64?.[0]}`);
      return 1;
    });
    const resealing = reseal(svc, 'n'.repeat(44));
    await vi.waitFor(() => expect(landReseal).toBeTypeOf('function'));
    const forgetting = forget(svc);
    await Promise.resolve();
    expect(order).toEqual([]);
    landReseal();
    await Promise.all([resealing, forgetting]);
    expect(order).toEqual(['reseal:n', 'forget:n']);
  });
});
