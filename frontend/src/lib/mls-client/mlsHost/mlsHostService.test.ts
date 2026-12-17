import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { MLS_HOST_MEMBERS } from './mlsHostInPage';
import type { MlsHostMlsCall } from './mlsHostProtocol';
import { NotAGroupMemberError } from '$lib/mls-client/mlsDeliveryApi';
import { MLS_HOST_NOT_CROSSABLE, createMlsHostServiceRunner, crossesPort } from './mlsHostService';

const DEFAULT_TAB = {};

/** One macrotask from a MessageChannel delivery, no clock involved. */
const turn = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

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
    onWriterEnded: (l: (reason: string) => void) => inner.onWriterEnded(l),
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

  it('keeps the typed code of an answer the error carries: a 403 for this caller is not-a-group-member', async () => {
    const { runner } = setup({
      fetchCommitsSince: async () => {
        throw new NotAGroupMemberError('g1');
      },
    });
    expect(await runner.run({ member: 'fetchCommitsSince', args: ['g1', 3] })).toMatchObject({
      ok: false,
      refusal: 'not-a-group-member',
      errorName: 'NotAGroupMemberError',
    });
  });

  it('answers failed, not the typed code, for an error that only SOUNDS like it (never matched by name)', async () => {
    const lookalike = Object.assign(new Error('bad'), { name: 'NotAGroupMemberError' });
    const { runner } = setup({
      fetchCommitsSince: async () => {
        throw lookalike;
      },
    });
    expect(await runner.run({ member: 'fetchCommitsSince', args: ['g1', 3] })).toMatchObject({
      ok: false,
      refusal: 'failed',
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
      await turn();
      const closing = runner.close();
      expect(await runner.run({ member: 'exportSecret', args: [] })).toMatchObject({
        refusal: 'not-owner',
      });
      await turn();
      expect(order).toEqual(['addMember:start']);
      finish();
      await closing;
      expect(await inFlight).toMatchObject({ ok: true });
      expect(order).toEqual(['addMember:start', 'addMember:end', 'destroy']);
    });

    it('does not wait for a pure waiter: it is answered not-owner at close and the drain goes on', async () => {
      const destroy = vi.fn();
      const { runner, logs } = setup({
        // Parked until destroy() in the real service; here it never settles at all.
        whenInitialDrainSettled: () => new Promise<void>(() => undefined),
        destroy,
      });
      const waiter = runner.run({ member: 'whenInitialDrainSettled', args: [] });
      await turn();
      await runner.close();
      expect(await waiter).toMatchObject({ ok: false, refusal: 'not-owner' });
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(logs.some((l) => l.includes('draining 0 call(s)') && l.includes('released 1'))).toBe(
        true
      );
    });

    it('still drains a writing member next to the waiter, and names it while it runs', async () => {
      let finish!: () => void;
      const destroy = vi.fn();
      const { runner, logs } = setup({
        addMember: () => new Promise<void>((resolve) => (finish = resolve)),
        whenGroupDrained: () => new Promise<void>(() => undefined),
        destroy,
      });
      void runner.run({ member: 'addMember', args: [] });
      void runner.run({ member: 'whenGroupDrained', args: [] });
      await turn();
      const closing = runner.close();
      await turn();
      expect(destroy).not.toHaveBeenCalled();
      expect(logs.some((l) => l.includes('draining 1 call(s) [addMember]'))).toBe(true);
      finish();
      await closing;
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(logs.some((l) => l.includes('drained addMember; 0 still running'))).toBe(true);
    });

    it('drains a mailbox barrier (it starts a pull) and the service writers before destroy()', async () => {
      const order: string[] = [];
      let barrierDone!: () => void;
      let writersDone!: () => void;
      const { runner } = setup({
        waitForMessageQueueIdle: () =>
          new Promise<void>((resolve) => {
            barrierDone = () => {
              order.push('barrier');
              resolve();
            };
          }),
        waitForGroupQueueIdle: async () => undefined,
        whenWritesSettled: () =>
          new Promise<void>((resolve) => {
            writersDone = () => {
              order.push('writers');
              resolve();
            };
          }),
        destroy: () => {
          order.push('destroy');
        },
      });
      const barrier = runner.run({ member: 'waitForMessageQueueIdle', args: ['x', null] });
      await turn();
      const closing = runner.close();
      await turn();
      expect(order).toEqual([]);
      barrierDone();
      await turn();
      // The call returned, the pull it started is still decrypting: destroy() must still wait.
      expect(order).toEqual(['barrier']);
      writersDone();
      await closing;
      expect(await barrier).toMatchObject({ ok: true });
      expect(order).toEqual(['barrier', 'writers', 'destroy']);
    });

    it('destroys anyway, at error, when the service writers end with an error', async () => {
      const destroy = vi.fn();
      const { runner, logs } = setup({
        whenWritesSettled: async () => {
          throw new Error('pull failed');
        },
        destroy,
      });
      await runner.run({ member: 'exportSecret', args: [] });
      await runner.close();
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(logs.some((l) => l.includes('ERROR') && l.includes('pull failed'))).toBe(true);
    });

    it('refuses the hand-off pair too once closing (pins the existing refusal, not a new rule)', async () => {
      const { runner, calls } = setup();
      await runner.run({ member: 'exportSecret', args: [] });
      await runner.close();
      expect(await runner.run({ member: 'holdForHandOff', args: [] })).toMatchObject({
        refusal: 'not-owner',
      });
      expect(calls.map((c) => c.name)).toEqual(['exportSecret']);
    });

    it('forwards the service ending its own writing to the host listener, at error', async () => {
      let notify!: (reason: string) => void;
      const { runner, logs } = setup({
        onWriterEnded: (l: unknown) => {
          notify = l as (reason: string) => void;
        },
      });
      const heard: string[] = [];
      runner.onWriterEnded((r) => heard.push(r));
      await runner.run({ member: 'exportSecret', args: [] });
      notify('stale');
      expect(heard).toEqual(['stale']);
      expect(logs.some((l) => l.includes('ERROR') && l.includes('stale'))).toBe(true);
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
