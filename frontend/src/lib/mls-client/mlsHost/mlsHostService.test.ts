import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { MLS_HOST_MEMBERS } from './mlsHostInPage';
import type { MlsHostMlsCall } from './mlsHostProtocol';
import { MLS_HOST_NOT_CROSSABLE, createMlsHostServiceRunner, crossesPort } from './mlsHostService';

const DEFAULT_TAB = {};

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
  const inner = createMlsHostServiceRunner({ create, log: (l) => logs.push(l) });
  // One tab by default; a test about several tabs names its own.
  const runner = {
    run: (call: MlsHostMlsCall, tab: object = DEFAULT_TAB) => inner.run(call, tab),
    close: () => inner.close(),
  };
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
  describe('the hold is per tab (gate 3)', () => {
    const failingHold = {
      holdForHandOff: async () => {
        throw new Error('hold broke');
      },
    };

    it('stops the ratchet of the tab whose hold failed and no other tab', async () => {
      const { runner, calls } = setup(failingHold);
      const tabA = {};
      const tabB = {};
      await runner.run({ member: 'holdForHandOff', args: [] }, tabA);
      expect(await runner.run({ member: 'sendMessage', args: ['a'] }, tabA)).toMatchObject({
        refusal: 'hold-failed',
      });
      expect(await runner.run({ member: 'sendMessage', args: ['b'] }, tabB)).toMatchObject({
        ok: true,
      });
      expect(calls.filter((c) => c.name === 'sendMessage')).toEqual([
        { name: 'sendMessage', args: ['b'] },
      ]);
    });

    it('is ended for that tab only by its own release', async () => {
      const { runner } = setup(failingHold);
      const tabA = {};
      const tabB = {};
      await runner.run({ member: 'holdForHandOff', args: [] }, tabA);
      await runner.run({ member: 'holdForHandOff', args: [] }, tabB);
      await runner.run({ member: 'releaseHandOff', args: ['why'] }, tabB);
      expect(await runner.run({ member: 'sendMessage', args: [] }, tabB)).toMatchObject({
        ok: true,
      });
      expect(await runner.run({ member: 'sendMessage', args: [] }, tabA)).toMatchObject({
        refusal: 'hold-failed',
      });
    });

    it('stops a call that passed the first read while the service was still being built', async () => {
      // THE WINDOW: the call is past the arrival read and awaits the build; the tab's hold then
      // fails. Without the second read the member would run on a hold that is known broken.
      let finishBuild!: () => void;
      const calls: string[] = [];
      const service = {
        // Throws in the same turn it is applied: the failure lands before the send resumes.
        holdForHandOff: () => {
          throw new Error('hold broke');
        },
        sendMessage: async () => {
          calls.push('sendMessage');
        },
      };
      const gate = new Promise<void>((resolve) => (finishBuild = resolve));
      const runner = createMlsHostServiceRunner({
        create: async () => {
          await gate;
          return service as unknown as IMlsService;
        },
        log: () => undefined,
      });
      const tab = {};
      const hold = runner.run({ member: 'holdForHandOff', args: [] }, tab);
      const send = runner.run({ member: 'sendMessage', args: [] }, tab);
      finishBuild();
      expect(await hold).toMatchObject({ refusal: 'failed' });
      expect(await send).toMatchObject({ ok: false, refusal: 'hold-failed' });
      expect(calls).toEqual([]);
    });
  });

  describe('close ends the service for good (gate 2)', () => {
    it('refuses new calls, waits for the one in flight, then destroys the service', async () => {
      const order: string[] = [];
      let finish!: () => void;
      const running = new Promise<void>((resolve) => (finish = resolve));
      const { runner } = setup({
        addMember: async () => {
          order.push('addMember:start');
          await running;
          order.push('addMember:end');
        },
        destroy: () => {
          order.push('destroy');
        },
      });
      const inFlight = runner.run({ member: 'addMember', args: [] });
      await new Promise((r) => setTimeout(r, 0));
      const closing = runner.close();
      expect(await runner.run({ member: 'exportSecret', args: [] })).toMatchObject({
        refusal: 'not-owner',
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(order).toEqual(['addMember:start']);
      finish();
      await closing;
      expect(await inFlight).toMatchObject({ ok: true });
      expect(order).toEqual(['addMember:start', 'addMember:end', 'destroy']);
    });

    it('destroys nothing when the service never built, and survives a destroy that throws', async () => {
      const never = setup();
      await never.runner.close();
      expect(never.create).not.toHaveBeenCalled();
      const { runner, logs } = setup({
        destroy: () => {
          throw new Error('teardown');
        },
      });
      await runner.run({ member: 'exportSecret', args: [] });
      await expect(runner.close()).resolves.toBeUndefined();
      expect(logs.some((l) => l.includes('ERROR') && l.includes('teardown'))).toBe(true);
    });
  });
});
