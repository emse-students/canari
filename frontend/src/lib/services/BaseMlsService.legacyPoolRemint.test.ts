// Same import-cycle break as the other BaseMlsService specs.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import { BaseMlsService } from './BaseMlsService';

/**
 * THE ONE-TIME REMINT of the pool published before the conversation-kind capability existed.
 *
 * A one-time KeyPackage whose leaf capabilities lack the type cannot join a group that carries the
 * marker, and the server keeps handing it out until it is gone. The remint is triggered by what the
 * SERVER still lists (decided from each package's own bytes), never by a flag or a clock: after the
 * purge the server lists none, so the next connection does nothing. A locally held legacy bundle a
 * peer already consumed is no longer listed and must not retrigger it.
 */
type Published = { id: string; keyPackage: Uint8Array };

const legacy = (n: number): Published => ({
  id: `legacy-${n}`,
  keyPackage: new Uint8Array([0, n]),
});
const current = (n: number): Published => ({ id: `cur-${n}`, keyPackage: new Uint8Array([1, n]) });

function makeCtx(opts: { deviceKey?: string; throwOn?: (k: Uint8Array) => boolean } = {}) {
  const republishKeyMaterial = vi.fn().mockResolvedValue(true);
  return {
    ctx: {
      currentDeviceKeyB64: opts.deviceKey ?? 'device-key',
      // The byte 0 stands for "no type listed", as the fixtures above build them.
      keyPackageListsConversationKind: vi.fn(async (k: Uint8Array) => {
        if (opts.throwOn?.(k)) throw new Error('undecodable');
        return k[0] === 1;
      }),
      republishKeyMaterial,
      kindCurrentPrekeyIds: new Set<string>(),
    },
    republishKeyMaterial,
  };
}

const remint = (ctx: unknown, published: Published[]): Promise<void> =>
  (
    BaseMlsService.prototype as unknown as {
      remintLegacyOneTimePool(p: Published[]): Promise<void>;
    }
  ).remintLegacyOneTimePool.call(ctx, published);

describe('remintLegacyOneTimePool', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('purges and re-mints once when the server still lists a legacy package', async () => {
    const { ctx, republishKeyMaterial } = makeCtx();
    await remint(ctx, [current(1), legacy(2), current(3)]);
    expect(republishKeyMaterial).toHaveBeenCalledTimes(1);
    expect(republishKeyMaterial).toHaveBeenCalledWith('device-key');
  });

  it('does nothing once the server lists only current packages (idempotent, no flag)', async () => {
    const { ctx, republishKeyMaterial } = makeCtx();
    await remint(ctx, [current(1), current(2)]);
    expect(republishKeyMaterial).not.toHaveBeenCalled();
  });

  it('says so when the republish was debounced, and does not claim a remint', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, republishKeyMaterial } = makeCtx();
    republishKeyMaterial.mockResolvedValue(false);
    await remint(ctx, [legacy(1)]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('debounced'));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('was purged'));
  });

  it('validates a package once per session: a current one is not re-read on the next connection', async () => {
    const { ctx } = makeCtx();
    const pool = [current(1), current(2)];
    await remint(ctx, pool);
    await remint(ctx, pool);
    expect(ctx.keyPackageListsConversationKind).toHaveBeenCalledTimes(2);
  });

  it('does nothing for an empty server pool', async () => {
    const { ctx, republishKeyMaterial } = makeCtx();
    await remint(ctx, []);
    expect(republishKeyMaterial).not.toHaveBeenCalled();
  });

  it('counts an unreadable package as current and says so, never as a reason to purge', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, republishKeyMaterial } = makeCtx({ throwOn: (k) => k[0] === 0 });
    await remint(ctx, [legacy(1), current(2)]);
    expect(republishKeyMaterial).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
  });

  it('reminting runs in biometric mode, where the held device key is the empty string', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, republishKeyMaterial } = makeCtx({ deviceKey: '' });
    await remint(ctx, [legacy(1)]);
    expect(republishKeyMaterial).toHaveBeenCalledTimes(1);
    expect(republishKeyMaterial).toHaveBeenCalledWith('');
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('no device key'));
  });

  it('a refused or failed remint is logged and leaves the next connection to decide again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, republishKeyMaterial } = makeCtx();
    republishKeyMaterial.mockRejectedValue(new Error('follower tab'));
    await expect(remint(ctx, [legacy(1)])).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not reminted'));
  });
});
