// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));
vi.mock('$lib/mls-client/mlsSessionLoss', () => ({ reportMlsSessionLost: vi.fn() }));

import { TauriMlsService } from './TauriMlsService';
import { NATIVE_MLS_COMMANDS, type NativeMlsCommand } from './nativeMlsCommands';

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
  reloadStateFromDisk(): Promise<void>;
  changeDeviceKey(key: string): Promise<void>;
  forgetKeyPackages(kps: Uint8Array[]): Promise<number>;
  forgetGroup(groupId: string, minEpoch?: number): void;
  setAdmissionPolicy(groupId: string, policy: 'closed' | 'open'): Promise<void>;
  mergePendingCommit(groupId: string): Promise<void>;
  destroy(): void;
}

function makeService(): Internals {
  const svc = new TauriMlsService() as unknown as Internals;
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

  it('a forget of a group is deferred, and NOT tracked while it waits: the export does not wait for it', async () => {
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

    svc.releaseHandOff('test');
    await settle();
    expect(count('oublier_groupe')).toBe(1);
  });

  it('the first checkpoint under the hold IS the export, and the later ones are covered by it', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

    await svc.persistCheckpoint();
    await svc.persistCheckpoint();
    await svc.persistCheckpoint();

    expect(count('sauvegarder_mls_et_persister')).toBe(1);
    // The export is not a leak.
    expect(svc.handOffLeakCount).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('a checkpoint that FAILED is not the export: the next one writes', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    invoke.mockRejectedValueOnce(new Error('disk full'));

    await expect(svc.persistCheckpoint()).rejects.toThrow('disk full');
    await svc.persistCheckpoint();

    expect(count('sauvegarder_mls_et_persister')).toBe(2);
  });

  it('a checkpoint is a plain write again once the hand-off is taken back', async () => {
    const svc = makeService();
    await svc.holdForHandOff();
    await svc.persistCheckpoint();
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

  it('a state write that is not the export (a bare save under the hold) is accused', async () => {
    const svc = makeService();
    await svc.holdForHandOff();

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
});
