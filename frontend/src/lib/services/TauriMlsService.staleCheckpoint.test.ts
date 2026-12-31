// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));
vi.mock('$lib/mls-client/mlsSessionLoss', () => ({ reportMlsSessionLost: vi.fn() }));

import { TauriMlsService } from './TauriMlsService';
import { isMlsStateStale } from '$lib/mls-client';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';
import { checkpointWroteNothing, MlsStateStaleError } from '$lib/utils/hex';

/**
 * THE NATIVE CHECKPOINT'S COMPARE-AND-SWAP, AS THE PAGE MEETS IT (`write_foreground_checkpoint_held`
 * in `concurrency.rs`). A write refused because a background engine replaced `mls.bin` under the live
 * manager comes back as the leading code `MLS_STATE_STALE`. It is classified AT THE THROW as
 * {@link MlsStateStaleError}, and the ONLY answer is to re-read the file (the resume reload): the same
 * write sent again would be refused again.
 */
interface ServiceInternals {
  _deviceKeyB64: string;
  persistState(deviceKeyB64: string): Promise<number>;
  settleUnresolvedCommits(): Promise<void>;
  holdForHandOff(why: string): Promise<void>;
  isHandedOff: boolean;
  checkpointOwedStamp(): number | null;
}

function makeService(): ServiceInternals {
  const svc = new TauriMlsService(testServiceEnvironment()) as unknown as ServiceInternals;
  svc._deviceKeyB64 = 'a'.repeat(44);
  vi.spyOn(svc, 'settleUnresolvedCommits').mockResolvedValue(undefined);
  return svc;
}

const STALE = 'MLS_STATE_STALE: mls.bin is at generation 4 and this process descended from 3';
const commands = (): string[] => invoke.mock.calls.map((c) => c[0] as string);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('TauriMlsService - a checkpoint refused by the mls.bin compare-and-swap', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('reads the leading code and never the sentence after it', () => {
    expect(isMlsStateStale(STALE)).toBe(true);
    expect(isMlsStateStale('disk full: MLS_STATE_STALE')).toBe(false);
    expect(isMlsStateStale(new Error(STALE))).toBe(false);
  });

  it('throws the typed error, writes nothing again, and re-reads the file once', async () => {
    const svc = makeService();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') throw STALE;
      if (cmd === 'recharger_mls_au_resume') return 'reloaded';
      return cmd === 'obtenir_epoch' ? 3 : ['g1'];
    });

    const refused = await svc.persistState('k').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MlsStateStaleError);
    expect(checkpointWroteNothing(refused)).toBe(true);
    await settle();

    // One write attempt (never the same write again) and one re-read.
    expect(commands().filter((c) => c === 'sauvegarder_mls_et_persister')).toHaveLength(1);
    expect(commands().filter((c) => c === 'recharger_mls_au_resume')).toHaveLength(1);
  });

  it('shares one re-read between refusals that overlap, and re-reads again for a later one', async () => {
    const svc = makeService();
    let releaseReload: () => void = () => {};
    const reloadGate = new Promise<void>((resolve) => {
      releaseReload = resolve;
    });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') throw STALE;
      if (cmd === 'recharger_mls_au_resume') {
        await reloadGate;
        return 'reloaded';
      }
      return cmd === 'obtenir_epoch' ? 3 : ['g1'];
    });

    await Promise.all([
      svc.persistState('k').catch(() => {}),
      svc.persistState('k').catch(() => {}),
    ]);
    await settle();
    expect(commands().filter((c) => c === 'recharger_mls_au_resume')).toHaveLength(1);

    releaseReload();
    await settle();
    await svc.persistState('k').catch(() => {});
    await settle();
    expect(commands().filter((c) => c === 'recharger_mls_au_resume')).toHaveLength(2);
  });

  it('live-ahead -> persistCheckpoint -> stale again: one shared re-read, no loop', async () => {
    const svc = makeService();
    // The file moved again under the live state: every checkpoint is refused, and the re-read answers
    // live-ahead (the live manager holds an advance the file lacks), which persists the live state
    // through the checkpoint - refused again, which asks for the re-read the running one is.
    let reloads = 0;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') throw STALE;
      if (cmd === 'recharger_mls_au_resume') {
        reloads += 1;
        return 'live-ahead';
      }
      return cmd === 'obtenir_epoch' ? 3 : ['g1'];
    });

    await svc.persistState('k').catch(() => {});
    await settle();
    await settle();

    expect(reloads, 'the refusal inside the re-read shares it: no second reload, no loop').toBe(1);
    const writes = commands().filter((c) => c === 'sauvegarder_mls_et_persister').length;
    expect(
      writes,
      'the original write and the live-ahead persist, never retried again'
    ).toBeLessThanOrEqual(2);
  });

  it('never ends a hand-off from a stale refusal: no re-read while handed off', async () => {
    const svc = makeService();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sauvegarder_mls_et_persister') throw STALE;
      return cmd === 'obtenir_epoch' ? 3 : ['g1'];
    });
    Object.defineProperty(svc, 'isHandedOffAwaitingReload', { get: () => true });

    const refused = await svc.persistState('k').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MlsStateStaleError);
    await settle();
    expect(commands()).not.toContain('recharger_mls_au_resume');
  });

  it('leaves every other failed write alone: no typed refusal, no re-read', async () => {
    const svc = makeService();
    invoke.mockImplementation(async () => {
      throw 'MLS_STATE_NOT_WRITTEN: write mls.bin: disk full';
    });

    const failed = await svc.persistState('k').catch((e: unknown) => e);
    expect(failed instanceof MlsStateStaleError).toBe(false);
    await settle();
    expect(commands()).toEqual(['sauvegarder_mls_et_persister']);
  });
});
