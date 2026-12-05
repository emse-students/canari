// @vitest-environment happy-dom
/**
 * WHICH CLIENT A STALE REFUSAL MAY RELOAD THE PAGE FOR (review of #4465, 2026-12-05).
 *
 * A checkpoint refused as `stale` reloads the document only for a LIVE session: one whose state was
 * opened and made ready - by `init`, or by the PIN recovery's `openLocalStateWithKey`, through one
 * shared step - and whose client was not destroyed since. A destroyed client's late refusal belongs
 * to a session the next one already replaced, and reloading would end that one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseMlsService } from '$lib/services/BaseMlsService';
import { MlsStateWriteRefusedError } from '$lib/utils/hex';

/** @see BaseMlsService.deliveryIdentity.test.ts - the cast is what instantiates the base. */
abstract class Harness extends BaseMlsService {
  protected override pausePlatformSocket(): void {}
}

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');

const seams = (svc: BaseMlsService) =>
  svc as unknown as {
    initSettled: boolean;
    stateWritesEnded: boolean;
    userId: string;
    writeCheckpoint: (...a: unknown[]) => Promise<void>;
    endDocumentAfterRefusedRotation: () => void;
  };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a stale refusal reloads the page only for a live client', () => {
  it('destroy() latches the writes: a checkpoint after it is refused `ended`, before anything is captured', async () => {
    const svc = makeService();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    svc.destroy();
    expect(seams(svc).stateWritesEnded).toBe(true);
    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ outcome: 'ended' });
  });

  it('a refusal decided before destroy() and caught after it reloads nothing: that session is over', async () => {
    const svc = makeService();
    const s = seams(svc);
    s.userId = 'u';
    s.initSettled = true;
    let refuse!: () => void;
    s.writeCheckpoint = () =>
      new Promise<void>((_, reject) => {
        refuse = () => reject(new MlsStateWriteRefusedError('stale', 'another-writer'));
      });
    const reload = vi.fn();
    s.endDocumentAfterRefusedRotation = reload;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const checkpoint = svc.persistCheckpoint();
    await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
    // The next session's login resets the holder: this client is destroyed while its write is out.
    svc.destroy();
    refuse();

    await expect(checkpoint).rejects.toMatchObject({ outcome: 'stale' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('the same refusal on a live client reloads the page, once', async () => {
    const svc = makeService();
    const s = seams(svc);
    s.userId = 'u';
    s.initSettled = true;
    s.writeCheckpoint = () =>
      Promise.reject(new MlsStateWriteRefusedError('stale', 'another-writer'));
    const reload = vi.fn();
    s.endDocumentAfterRefusedRotation = reload;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ outcome: 'stale' });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.some((c) => String(c[0]).includes('checkpoint refused as stale'))).toBe(
      true
    );
  });

  it('a refusal caused by a backup restore is said at warn, not error - the refusal the restore is meant to cause', async () => {
    const svc = makeService();
    const s = seams(svc);
    s.userId = 'u';
    s.initSettled = true;
    s.writeCheckpoint = () => Promise.reject(new MlsStateWriteRefusedError('stale', 'restore'));
    s.endDocumentAfterRefusedRotation = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(svc.persistCheckpoint()).rejects.toMatchObject({ outcome: 'stale' });
    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('restored from a backup'))).toBe(true);
    expect(s.endDocumentAfterRefusedRotation).toHaveBeenCalledTimes(1);
  });
});

describe('both open paths make the session live through one step', () => {
  /** The members the two open paths touch, with the shared step itself left real. */
  function ctx() {
    return {
      userId: '',
      delivery: { userId: '' },
      initSettled: false,
      freshStart: true,
      resolveDeviceId: vi.fn().mockResolvedValue('d'),
      loadStateWithKey: vi.fn().mockResolvedValue(undefined),
      afterStateOpened: vi.fn().mockResolvedValue(undefined),
      openStateLedgers: vi.fn().mockResolvedValue(undefined),
      reconcileSendRatchets: vi.fn().mockResolvedValue(undefined),
      _initImpl: vi.fn().mockResolvedValue(undefined),
      readyOpenedState: BaseMlsService.prototype['readyOpenedState'],
      initPromise: null,
    };
  }

  it('init', async () => {
    const c = ctx();
    await BaseMlsService.prototype.init.call(c as never, 'u', 'k');
    expect(c.initSettled).toBe(true);
    expect(c.reconcileSendRatchets).toHaveBeenCalledTimes(1);
  });

  it("the PIN recovery's openLocalStateWithKey - it never set it before", async () => {
    const c = ctx();
    const opened = await BaseMlsService.prototype.openLocalStateWithKey.call(
      c as never,
      'u',
      'k',
      new Uint8Array([1])
    );
    expect(opened).toEqual({ opened: true });
    expect(c.initSettled).toBe(true);
    expect(c.reconcileSendRatchets).toHaveBeenCalledTimes(1);
  });
});
