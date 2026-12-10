import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { MLS_HOST_MEMBERS } from './mlsHostInPage';
import { MLS_HOST_NOT_CROSSABLE, createMlsHostServiceRunner, crossesPort } from './mlsHostService';

function setup(overrides: Record<string, (...a: unknown[]) => unknown> = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const service: Record<string, unknown> = {
    exportSecret: async (...args: unknown[]) => {
      calls.push({ name: 'exportSecret', args });
      return 7;
    },
    holdForHandOff: async (...args: unknown[]) => {
      calls.push({ name: 'holdForHandOff', args });
    },
    releaseHandOff: (...args: unknown[]) => {
      calls.push({ name: 'releaseHandOff', args });
    },
    reloadStateFromDisk: async () => {
      calls.push({ name: 'reloadStateFromDisk', args: [] });
    },
    sendMessage: async (...args: unknown[]) => {
      calls.push({ name: 'sendMessage', args });
      return 'ct';
    },
    ...overrides,
  };
  const logs: string[] = [];
  const create = vi.fn(async () => service as unknown as IMlsService);
  const runner = createMlsHostServiceRunner({ create, log: (l) => logs.push(l) });
  return { runner, calls, logs, create };
}

describe('crossesPort', () => {
  it('lets the async members and the hand-off release through, and no sync or callback one', () => {
    expect(crossesPort('sendMessage')).toBe(true);
    expect(crossesPort('releaseHandOff')).toBe(true);
    for (const name of MLS_HOST_NOT_CROSSABLE) expect(crossesPort(name)).toBe(false);
    const sync = Object.entries(MLS_HOST_MEMBERS).find(
      ([n, k]) => k === 'sync' && n !== 'releaseHandOff'
    )![0];
    expect(crossesPort(sync)).toBe(false);
  });
});

describe('the worker side of the mls op', () => {
  it('builds the service lazily, at the first call, and once for concurrent first calls', async () => {
    const { runner, create } = setup();
    expect(create).not.toHaveBeenCalled();
    await Promise.all([
      runner.run({ member: 'exportSecret', args: ['g'] }),
      runner.run({ member: 'exportSecret', args: ['g'] }),
    ]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('forwards the member with its arguments and returns its value', async () => {
    const { runner, calls } = setup();
    const out = await runner.run({ member: 'exportSecret', args: ['g', 2] });
    expect(out).toEqual({ ok: true, value: 7 });
    expect(calls).toEqual([{ name: 'exportSecret', args: ['g', 2] }]);
  });

  it('answers no-service for a failed build, accuses it, and retries at the next call', async () => {
    const { runner, logs, create } = setup();
    create.mockRejectedValueOnce(new Error('no wasm'));
    const first = await runner.run({ member: 'exportSecret', args: [] });
    expect(first).toMatchObject({ ok: false, refusal: 'no-service', errorName: 'Error' });
    expect(logs.some((l) => l.includes('ERROR') && l.includes('no wasm'))).toBe(true);
    const second = await runner.run({ member: 'exportSecret', args: [] });
    expect(second).toEqual({ ok: true, value: 7 });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('refuses a member it does not know, one that cannot cross, and a function argument', async () => {
    const { runner, calls, create } = setup();
    expect(await runner.run({ member: 'nope', args: [] })).toMatchObject({
      refusal: 'unknown-op',
    });
    expect(await runner.run({ member: 'runUnderMlsLock', args: [] })).toMatchObject({
      refusal: 'not-crossable',
    });
    expect(await runner.run({ member: 'exportSecret', args: [() => 1] })).toMatchObject({
      refusal: 'not-crossable',
    });
    expect(calls).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('answers failed with the thrown name and message, and survives', async () => {
    const boom = Object.assign(new Error('bad'), { name: 'SessionExpiredError' });
    const { runner } = setup({
      exportSecret: async () => {
        throw boom;
      },
    });
    expect(await runner.run({ member: 'exportSecret', args: [] })).toEqual({
      ok: false,
      refusal: 'failed',
      detail: 'SessionExpiredError: bad',
      errorName: 'SessionExpiredError',
    });
  });

  describe('a failed hand-off hold fails closed', () => {
    const failingHold = {
      holdForHandOff: async () => {
        throw new Error('hold broke');
      },
    };

    it('refuses every ratchet-moving member until the hold ends, running none', async () => {
      const { runner, calls } = setup(failingHold);
      expect(await runner.run({ member: 'holdForHandOff', args: [] })).toMatchObject({
        refusal: 'failed',
      });
      const out = await runner.run({ member: 'sendMessage', args: ['g', 'm'] });
      expect(out).toMatchObject({ ok: false, refusal: 'hold-failed' });
      expect(calls.some((c) => c.name === 'sendMessage')).toBe(false);
    });

    it('is cleared by a release, by a reload, and by a hold that succeeds', async () => {
      for (const ender of ['releaseHandOff', 'reloadStateFromDisk']) {
        const { runner } = setup(failingHold);
        await runner.run({ member: 'holdForHandOff', args: [] });
        await runner.run({ member: ender, args: ['why'] });
        expect(await runner.run({ member: 'sendMessage', args: [] })).toMatchObject({
          ok: true,
        });
      }
      let fail = true;
      const { runner } = setup({
        holdForHandOff: async () => {
          if (fail) throw new Error('x');
        },
      });
      await runner.run({ member: 'holdForHandOff', args: [] });
      fail = false;
      await runner.run({ member: 'holdForHandOff', args: [] });
      expect(await runner.run({ member: 'sendMessage', args: [] })).toMatchObject({ ok: true });
    });
  });
});
