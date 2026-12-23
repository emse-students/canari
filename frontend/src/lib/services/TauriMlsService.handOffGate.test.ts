// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));
vi.mock('$lib/mls-client/mlsSessionLoss', () => ({ reportMlsSessionLost: vi.fn() }));

import { TauriMlsService } from './TauriMlsService';
import { isCheckpointDeferredByHandOff } from '$lib/utils/hex';
import { createMlsStatePersister } from '$lib/mls-client/mlsStatePersister';
import {
  registerMlsStatePersister,
  unregisterMlsStatePersister,
} from '$lib/mls-client/mlsStatePersisterRegistry';
import {
  NATIVE_MLS_COMMANDS,
  NATIVE_MLS_STRUCTURAL_COMMANDS,
  type NativeMlsCommand,
} from './nativeMlsCommands';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * THE HAND-OFF GATE OF THE TAURI PORT: every native command passes `native`, and its class says
 * what it does while the MLS state is handed to the background engines.
 *
 * The cases are the ones the entry named (DM creation, the drain's and the flush's checkpoints, the
 * key-package mint) plus the two the design must not turn into: a deadlock (an op parked while it
 * holds what the leave's export or the reload waits for) and a hang for ever (a wait on anything but
 * the release).
 */
interface Internals {
  _deviceKeyB64: string;
  _epochByGroupId: Map<string, number>;
  _knownGroups: Set<string>;
  isHandedOff: boolean;
  handOffLeakCount: number;
  holdForHandOff(): Promise<void>;
  releaseHandOff(why: string): void;
  persistCheckpoint(): Promise<void>;
  closeHandOffExport(): Promise<void>;
  markHandOffAnswered(): void;
  checkpointOwedStamp(): number | null;
  keystoreMovedAwaitingReseal: boolean;
  rotateDeviceIdentity(k: string, why: string): Promise<unknown>;
  reloadStateFromDisk(): Promise<void>;
  changeDeviceKey(key: string): Promise<void>;
  forgetKeyPackages(kps: Uint8Array[]): Promise<number>;
  forgetGroup(groupId: string, minEpoch?: number): void;
  processWelcome(w: Uint8Array): Promise<string>;
  setAdmissionPolicy(groupId: string, policy: 'closed' | 'open'): Promise<void>;
  mergePendingCommit(groupId: string): Promise<void>;
  destroy(): void;
}

function makeService(): Internals {
  const svc = new TauriMlsService(testServiceEnvironment()) as unknown as Internals;
  svc._deviceKeyB64 = 'a'.repeat(44);
  vi.spyOn(
    svc as unknown as { storeSessionPushContext(): void },
    'storeSessionPushContext'
  ).mockImplementation(() => {});
  vi.spyOn(
    svc as unknown as { settleUnresolvedCommits(): Promise<void> },
    'settleUnresolvedCommits'
  ).mockResolvedValue(undefined);
  return svc;
}

const commands = (): string[] => invoke.mock.calls.map((c) => c[0] as string);
const count = (cmd: string): number => commands().filter((c) => c === cmd).length;
/** Lets every promise that can settle settle, so "nothing happened" is read after it could have. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('TauriMlsService - the hand-off gate', () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async () => 8);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('a free-standing writer (the admission policy) waits for the return reload, then runs', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    const set = svc.setAdmissionPolicy('g1', 'open');
    await settle();
    expect(count('definir_politique_admission')).toBe(0);

    svc.releaseHandOff('test');
    await set;
    expect(count('definir_politique_admission')).toBe(1);
  });

  it('runs at once when nothing is handed off', async () => {
    const svc = makeService();
    await svc.setAdmissionPolicy('g1', 'open');
    expect(count('definir_politique_admission')).toBe(1);
  });

  it('the key-package forget (and so the mint) is parked BEFORE it takes any hold', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    const forgotten = svc.forgetKeyPackages([new Uint8Array([1])]);
    await settle();
    expect(count('oublier_key_packages')).toBe(0);

    svc.releaseHandOff('test');
    await forgotten;
    expect(count('oublier_key_packages')).toBe(1);
  });

  it('a re-seal is parked before its exclusive turn, so the export is never queued behind it', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    const resealed = svc.changeDeviceKey('c'.repeat(44));
    await settle();
    expect(count('sauvegarder_mls_et_persister')).toBe(0);
    // The export is NOT stuck behind the parked re-seal: it takes its turn and writes.
    await svc.persistCheckpoint();
    expect(count('sauvegarder_mls_et_persister')).toBe(1);

    svc.releaseHandOff('test');
    await resealed;
    expect(count('sauvegarder_mls_et_persister')).toBe(2);
  });

  it('a forget of a group is LISTED while handed off, not tracked: the export never waits for it', async () => {
    const svc = makeService();
    svc._knownGroups.add('g1');
    svc._epochByGroupId.set('g1', 4);
    await svc.holdForHandOff();

    svc.forgetGroup('g1');
    // The caches answer at once, as ever.
    expect(svc._knownGroups.has('g1')).toBe(false);
    expect(svc._epochByGroupId.has('g1')).toBe(false);
    await settle();
    expect(count('oublier_groupe')).toBe(0);
    // A tracked, parked forget would hang this export on the reload that waits for the export.
    await svc.persistCheckpoint();
    expect(count('sauvegarder_mls_et_persister')).toBe(1);
    // Releasing WITHOUT a reload applies nothing: the list is the reload's, never the release's.
    svc.releaseHandOff('test');
    await settle();
    expect(count('oublier_groupe')).toBe(0);
  });

  it('the checkpoint the leave takes writes; the CLOSE then refuses every later one as not written', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    await svc.persistCheckpoint();
    await svc.closeHandOffExport();
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({
      name: 'MlsCheckpointNotWrittenError',
      step: 'handed-off',
    });
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });

    expect(count('sauvegarder_mls_et_persister')).toBe(1);
    expect(svc.handOffLeakCount).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('a leave whose export FAILED still closes it: a later checkpoint cannot be taken for the export', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    invoke.mockRejectedValueOnce(new Error('disk full'));

    await expect(svc.persistCheckpoint()).rejects.toThrow('disk full');
    await svc.closeHandOffExport();
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });

    expect(count('sauvegarder_mls_et_persister')).toBe(1);
  });

  it('a leave with a CLEAN persister exports nothing, yet a late checkpoint writes NOTHING over the engines', async () => {
    const svc = makeService();
    const persister = createMlsStatePersister({
      mlsService: svc as unknown as Parameters<typeof createMlsStatePersister>[0]['mlsService'],
    });
    await svc.holdForHandOff();

    // The leave: a clean persister does not even reach the service, then the leave closes the export.
    await persister.flushEncrypted();
    expect(count('sauvegarder_mls_et_persister')).toBe(0);
    await svc.closeHandOffExport();

    // A late answer reaching dropGroupState: it marks the persister dirty and asks for a write.
    persister.persistNow();
    // Awaited for real (the flight yields to the main thread first): the deferral rejects it.
    await expect(persister.flushEncrypted()).rejects.toMatchObject({ step: 'handed-off' });
    expect(count('sauvegarder_mls_et_persister')).toBe(0);
    // The persister stayed dirty: once the page owns the state again it writes.
    svc.releaseHandOff('test');
    await persister.flushEncrypted();
    expect(count('sauvegarder_mls_et_persister')).toBe(1);
  });

  it('a refused checkpoint is owed and written by the reload, after the swap', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.closeHandOffExport();
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3
    );

    await svc.reloadStateFromDisk();
    await settle();

    expect(commands()).toEqual(['recharger_mls_au_resume', 'sauvegarder_mls_et_persister']);
  });

  it('a device identity rotation is parked BEFORE it changes anything: it never meets the refusal', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    const rotated = (
      svc as unknown as { rotateDeviceIdentity(k: string, why: string): Promise<unknown> }
    ).rotateDeviceIdentity('a'.repeat(44), 'test');
    rotated.catch(() => {});
    await settle();
    // Nothing was written, initialised or deleted while it waits.
    expect(commands()).toEqual([]);
    svc.destroy();
  });

  it('a group forgotten under the hold is gone natively and in the caches BEFORE the reload releases, and a checkpoint is owed', async () => {
    const svc = makeService();
    svc._knownGroups.add('g1');
    svc._epochByGroupId.set('g1', 4);
    const held = new Set(['g1']);
    invoke.mockImplementation(async (cmd: string, args?: { groupId?: string }) => {
      if (cmd === 'oublier_groupe') held.delete(args?.groupId ?? '');
      if (cmd === 'lister_groupes') return [...held];
      if (cmd === 'obtenir_epoch') return 4;
      return cmd === 'recharger_mls_au_resume' ? 'reloaded' : 3;
    });
    await svc.holdForHandOff();
    svc.forgetGroup('g1');
    // A join waiting on the hold is parked like any writer, and runs after the reload.
    const waitingWrite = svc.setAdmissionPolicy('g1', 'open');
    await settle();

    await svc.reloadStateFromDisk();
    await waitingWrite;
    await settle();

    const order = commands();
    expect(order.indexOf('oublier_groupe')).toBeGreaterThan(
      order.indexOf('recharger_mls_au_resume')
    );
    expect(order.indexOf('oublier_groupe')).toBeLessThan(order.lastIndexOf('lister_groupes'));
    expect(order.lastIndexOf('lister_groupes')).toBeLessThan(
      order.indexOf('definir_politique_admission')
    );
    // The reload's cache sync does NOT put the group back, and the structural change is written.
    expect(svc._knownGroups.has('g1')).toBe(false);
    expect(order).toContain('sauvegarder_mls_et_persister');
    expect(order.indexOf('sauvegarder_mls_et_persister')).toBeGreaterThan(
      order.indexOf('oublier_groupe')
    );
  });

  it('a mint already past the gate delays the hold: the export never runs under a running mint', async () => {
    const svc = makeService();
    let finishMint: () => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'oublier_key_packages') await new Promise<void>((r) => (finishMint = r));
      return 8;
    });
    const minting = svc.forgetKeyPackages([new Uint8Array([1])]);
    await settle();
    expect(count('oublier_key_packages')).toBe(1);

    let held = false;
    const hold = svc.holdForHandOff().then(() => {
      held = true;
    });
    await settle();
    expect(held).toBe(false);

    finishMint();
    await minting;
    await hold;
    expect(held).toBe(true);
    svc.releaseHandOff('test');
  });

  it('a checkpoint is a plain write again once the hand-off is taken back', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.persistCheckpoint();
    await svc.closeHandOffExport();
    svc.releaseHandOff('test');

    await svc.persistCheckpoint();
    await svc.persistCheckpoint();

    expect(count('sauvegarder_mls_et_persister')).toBe(3);
  });

  it('a serialized op that reaches the port with the hand-off held is ACCUSED BY NAME, and counted', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    await svc.mergePendingCommit('g1');

    expect(svc.handOffLeakCount).toBe(1);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('UNGATED confirmer_commit'));
    svc.releaseHandOff('test');
    // The sum is said once at the take-back, naming the op.
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('confirmer_commit x1'));
  });

  it('the same op is silent with no hand-off', async () => {
    const svc = makeService();
    await svc.mergePendingCommit('g1');
    expect(errors).not.toHaveBeenCalled();
  });

  it('a bare state write after the export is closed is accused', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.closeHandOffExport();

    await (svc as unknown as { persistState(k: string): Promise<number> }).persistState(
      'a'.repeat(44)
    );

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('UNGATED sauvegarder_mls_et_persister')
    );
    svc.releaseHandOff('test');
  });

  it('destroying the client ends every wait: it needs no engine, no reload and no clock', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    const set = svc.setAdmissionPolicy('g1', 'open');
    const forgotten = svc.forgetKeyPackages([new Uint8Array([1])]);
    // Settled early, so the rejection below is never an unhandled one.
    const forgottenOutcome = forgotten.then(
      () => 'ran',
      () => 'refused'
    );
    await settle();
    expect(count('definir_politique_admission')).toBe(0);

    svc.destroy();

    await set;
    expect(count('definir_politique_admission')).toBe(1);
    // A destroyed client writes no state: the parked forget WOKE and was refused, it did not hang.
    expect(await forgottenOutcome).toBe('refused');
    expect(count('oublier_key_packages')).toBe(0);
  });

  it('the resume reload issues only commands that never wait, so it can end the hand-off it runs under', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    const whileHeld: string[] = [];
    invoke.mockImplementation(async (cmd: string) => {
      if (svc.isHandedOff) whileHeld.push(cmd);
      return cmd === 'recharger_mls_au_resume' ? 'reloaded' : cmd === 'lister_groupes' ? ['g1'] : 3;
    });

    await svc.reloadStateFromDisk();

    expect(whileHeld).toContain('recharger_mls_au_resume');
    for (const cmd of whileHeld) {
      expect(['read', 'lifecycle']).toContain(NATIVE_MLS_COMMANDS[cmd as NativeMlsCommand]);
    }
    expect(svc.isHandedOff).toBe(false);
    expect(svc.handOffLeakCount).toBe(0);
  });

  it('the leave then the return: export, a parked write, the reload, then the write runs - no wait is left', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.persistCheckpoint();
    const parked = svc.setAdmissionPolicy('g1', 'open');
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3
    );

    await svc.reloadStateFromDisk();
    await parked;

    expect(commands()).toEqual([
      'sauvegarder_mls_et_persister',
      'recharger_mls_au_resume',
      'definir_politique_admission',
    ]);
  });

  it('a forget made while the return is finishing (lister_groupes pending) goes straight to the manager, not to the next absence', async () => {
    const svc = makeService();
    svc._knownGroups.add('g2');
    svc._epochByGroupId.set('g2', 5);
    let answerList: (v: string[]) => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lister_groupes') return new Promise<string[]>((r) => (answerList = r));
      return cmd === 'recharger_mls_au_resume' ? 'reloaded' : 3;
    });
    await svc.holdForHandOff();
    const reloading = svc.reloadStateFromDisk();
    await settle();
    expect(svc.isHandedOff).toBe(true);

    svc.forgetGroup('g2');
    await settle();
    // Applied now: the reload has answered, so nothing waits for a later absence.
    expect(count('oublier_groupe')).toBe(1);

    answerList(['g2']);
    await reloading;
    // The sync of the reload had listed g2 before the forget settled: the cache stamp of the forget wins.
    expect(svc._knownGroups.has('g2')).toBe(false);
    // The next absence applies nothing stale.
    await svc.holdForHandOff();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3
    );
    await svc.reloadStateFromDisk();
    expect(count('oublier_groupe')).toBe(1);
  });

  it('a listed forget is skipped when the tree was REPLACED since (an epoch-0 re-bootstrap), or is gone', async () => {
    const svc = makeService();
    svc._epochByGroupId.set('g1', 9);
    svc._knownGroups.add('g1');
    svc._epochByGroupId.set('g3', 9);
    svc._knownGroups.add('g3');
    invoke.mockImplementation(async (cmd: string) => {
      // g3 is no longer held by the manager (absent from the listing); g1 is held, at epoch 0.
      if (cmd === 'lister_groupes') return ['g1'];
      if (cmd === 'obtenir_epoch') return 0;
      return cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3;
    });
    await svc.holdForHandOff();
    svc.forgetGroup('g1');
    svc.forgetGroup('g3');

    await svc.reloadStateFromDisk();

    expect(count('oublier_groupe')).toBe(0);
  });

  it('a structural change (a group created, a policy set) marks the persister dirty, so the leave EXPORTS it', async () => {
    const svc = makeService();
    const persister = createMlsStatePersister({
      mlsService: svc as unknown as Parameters<typeof createMlsStatePersister>[0]['mlsService'],
    });
    registerMlsStatePersister(persister);
    try {
      // The persister is clean; the live manager then changes structurally (no persister call of its own).
      await svc.setAdmissionPolicy('g-new', 'open');
      await svc.holdForHandOff();

      await persister.flushEncrypted();

      expect(count('sauvegarder_mls_et_persister')).toBe(1);
      svc.releaseHandOff('test');
    } finally {
      unregisterMlsStatePersister();
    }
  });

  it('a plain read does NOT mark the persister: a clean leave stays free', async () => {
    const svc = makeService();
    const persister = createMlsStatePersister({
      mlsService: svc as unknown as Parameters<typeof createMlsStatePersister>[0]['mlsService'],
    });
    registerMlsStatePersister(persister);
    try {
      await (svc as unknown as { refreshEpochCache(g: string): Promise<void> }).refreshEpochCache?.(
        'g'
      );
      await svc.holdForHandOff();
      await persister.flushEncrypted();
      expect(count('sauvegarder_mls_et_persister')).toBe(0);
      svc.releaseHandOff('test');
    } finally {
      unregisterMlsStatePersister();
    }
  });

  it('a new leave starts UNANSWERED: an earlier answered flag cannot let a checkpoint through', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    svc.markHandOffAnswered();
    await svc.closeHandOffExport();
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });
  });

  it('the close WAITS for a checkpoint already past its check, so nothing writes after it', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    let finish: () => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') await new Promise<void>((r) => (finish = r));
      return 8;
    });
    const writing = svc.persistCheckpoint();
    await settle();
    let closed = false;
    const closing = svc.closeHandOffExport().then(() => {
      closed = true;
    });
    await settle();
    expect(closed).toBe(false);

    finish();
    await writing;
    await closing;
    expect(closed).toBe(true);
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });
  });

  it('the owed checkpoint stays owed when its write FAILS, and is cleared once it lands', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.closeHandOffExport();
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ step: 'handed-off' });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'recharger_mls_au_resume') return 'nothing-on-disk';
      if (cmd === 'sauvegarder_mls_et_persister') throw new Error('disk full');
      return 3;
    });
    await svc.reloadStateFromDisk();
    await settle();
    expect(svc.checkpointOwedStamp()).not.toBeNull();

    invoke.mockImplementation(async () => 8);
    await svc.persistCheckpoint();
    // A write that landed does not by itself clear a debt: only the settle that carried its stamp does.
    await svc.holdForHandOff();
    await svc.closeHandOffExport();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3
    );
    await svc.reloadStateFromDisk();
    await settle();
    expect(svc.checkpointOwedStamp()).toBeNull();
  });

  it('a re-seal whose keystore step already ran is COUNTED past the gate: the hold waits for it, though it skips the wait', async () => {
    const svc = makeService();
    svc.keystoreMovedAwaitingReseal = true;
    let finish: () => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') await new Promise<void>((r) => (finish = r));
      return 8;
    });
    const resealing = svc.changeDeviceKey('c'.repeat(44));
    await settle();
    let held = false;
    const hold = svc.holdForHandOff().then(() => {
      held = true;
    });
    await settle();
    expect(held).toBe(false);

    finish();
    await resealing;
    await hold;
    expect(held).toBe(true);
    svc.releaseHandOff('test');
  });

  it('an identity rotation already past the gate is COUNTED: the hold waits for it', async () => {
    const svc = makeService();
    let finish: () => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'initialiser_mls') await new Promise<void>((r) => (finish = r));
      return 8;
    });
    const rotating = svc.rotateDeviceIdentity('a'.repeat(44), 'test');
    rotating.catch(() => {});
    await settle();
    let held = false;
    const hold = svc.holdForHandOff().then(() => {
      held = true;
    });
    await settle();
    expect(held).toBe(false);

    finish();
    await rotating.catch(() => {});
    await hold;
    expect(held).toBe(true);
    svc.destroy();
  });

  // ONE CASE PER STRUCTURAL COMMAND: a group created (a distribution group, a conversation before its
  // first commit), an external join's build, a commit staged or settled, a Welcome, a forget.
  it.each([...NATIVE_MLS_STRUCTURAL_COMMANDS])(
    'the structural command %s marks the persister dirty and structural when it settles',
    async (command) => {
      const svc = makeService();
      const persister = {
        persistNow: vi.fn(),
        scheduleDeferred: vi.fn(),
        noteReceivedFrame: vi.fn(),
        noteStructuralChange: vi.fn(),
        markStructural: vi.fn(),
        flush: vi.fn(),
        flushEncrypted: vi.fn(),
        onBulkIngestStart: vi.fn(),
        onBulkIngestEnd: vi.fn(),
      };
      registerMlsStatePersister(persister);
      try {
        await (
          svc as unknown as { native(c: NativeMlsCommand, a?: object): Promise<unknown> }
        ).native(command, {});
        expect(persister.noteStructuralChange).toHaveBeenCalledTimes(1);
        // Not a receive generation: the frame counter is untouched.
        expect(persister.scheduleDeferred).not.toHaveBeenCalled();
      } finally {
        unregisterMlsStatePersister();
      }
    }
  );

  it('an epoch read that FAILS for a held group is unknown, not absent: the forget stays listed and runs at the next return', async () => {
    const svc = makeService();
    svc._epochByGroupId.set('g1', 4);
    svc._knownGroups.add('g1');
    let epochWorks = false;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lister_groupes') return ['g1'];
      if (cmd === 'obtenir_epoch') {
        if (!epochWorks) throw new Error('transient');
        return 4;
      }
      return cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3;
    });
    await svc.holdForHandOff();
    svc.forgetGroup('g1');

    await svc.reloadStateFromDisk();
    expect(count('oublier_groupe')).toBe(0);

    epochWorks = true;
    await svc.holdForHandOff();
    await svc.reloadStateFromDisk();
    expect(count('oublier_groupe')).toBe(1);
  });

  it('a group creation IN FLIGHT when the user leaves ends up in the export: the hold waits for it', async () => {
    const svc = makeService();
    let finish: () => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'creer_groupe') await new Promise<void>((r) => (finish = r));
      return 8;
    });
    const creating = (svc as unknown as { createGroup(g: string): Promise<void> }).createGroup(
      'g-new'
    );
    await settle();
    expect(count('creer_groupe')).toBe(1);
    let held = false;
    const hold = svc.holdForHandOff().then(() => {
      held = true;
    });
    await settle();
    expect(held).toBe(false);

    finish();
    await creating;
    await hold;
    await svc.persistCheckpoint();
    const order = commands();
    expect(order.indexOf('creer_groupe')).toBeLessThan(
      order.indexOf('sauvegarder_mls_et_persister')
    );
    svc.releaseHandOff('test');
  });

  it('a group creation asked while handed off waits for the return, then runs', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    const creating = (svc as unknown as { createGroup(g: string): Promise<void> }).createGroup(
      'g-new'
    );
    await settle();
    expect(count('creer_groupe')).toBe(0);
    svc.releaseHandOff('test');
    await creating;
    expect(count('creer_groupe')).toBe(1);
  });

  it('a forget kept listed by an unknown failure is dropped by a direct forget and by a re-join: the next return deletes nothing', async () => {
    const svc = makeService();
    svc._epochByGroupId.set('g1', 4);
    svc._knownGroups.add('g1');
    svc._epochByGroupId.set('g2', 4);
    svc._knownGroups.add('g2');
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lister_groupes') return ['g1', 'g2'];
      if (cmd === 'obtenir_epoch') throw new Error('transient');
      if (cmd === 'trailer_welcome') return 'g2';
      return cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3;
    });
    // Return 1: both forgets stay listed (unknown epoch).
    await svc.holdForHandOff();
    svc.forgetGroup('g1');
    svc.forgetGroup('g2');
    await svc.reloadStateFromDisk();
    expect(count('oublier_groupe')).toBe(0);

    // Meanwhile g1 is forgotten directly, and g2 re-joined by a Welcome at a higher epoch.
    svc.forgetGroup('g1');
    await settle();
    expect(count('oublier_groupe')).toBe(1);
    await svc.processWelcome(new Uint8Array([1]));
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'lister_groupes') return ['g1', 'g2'];
      if (cmd === 'obtenir_epoch') return 9;
      return cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3;
    });

    // Return 2: the stale listed forgets must delete nothing.
    await svc.holdForHandOff();
    await svc.reloadStateFromDisk();
    expect(count('oublier_groupe')).toBe(1);
  });

  it('a leave during the login refuses the init write as a deferral (expected), and the return writes it', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.closeHandOffExport();
    const refused = await svc.persistCheckpoint().catch((e: unknown) => e);
    expect(isCheckpointDeferredByHandOff(refused)).toBe(true);
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'recharger_mls_au_resume' ? 'nothing-on-disk' : 3
    );
    await svc.reloadStateFromDisk();
    await settle();
    expect(count('sauvegarder_mls_et_persister')).toBe(1);
  });
});
