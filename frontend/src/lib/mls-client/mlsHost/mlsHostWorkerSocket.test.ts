/**
 * SLICE 3, PULL REQUEST 3: the gateway socket and the checkpoint persister live in the worker, so the
 * worker's CLOSE has to treat them (docs/wiki/frontend/mls-shared-worker.md, "Gates before the switch
 * goes on, recorded for pull request 3"), and its signals reach every tab over the ports. Same lock
 * model and in-memory ports as `mlsHostMlsOp.test.ts`; the real core, connection and runner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import {
  FakeBroadcastChannel,
  actAs,
  fakeLockManager,
  settle,
} from '../tabLeaderDocuments.test-helper';
import { MlsHostConnection } from './mlsHostConnection';
import { MlsHostCore } from './mlsHostCore';
import { createMlsHostServiceRunner } from './mlsHostService';
import {
  MLS_HOST_CHANNEL,
  MLS_STATE_OWNER_LOCK,
  type HostChannel,
  type HostPort,
} from './mlsHostProtocol';

const WORKER = 900;
const TAB = 1;
const TAB_B = 2;
const OLD_TAB = 800;
const ACCOUNT = 'account-1';

const asEvent = (data: unknown) => ({ data }) as MessageEvent;

function portPair(hostDoc: number, tabDoc: number, failPost?: (data: unknown) => boolean) {
  const ends: { host: HostPort | null; tab: HostPort | null } = { host: null, tab: null };
  const make = (to: 'host' | 'tab', doc: number): HostPort => ({
    onmessage: null,
    postMessage(data: unknown) {
      if (to === 'host' && failPost?.(data)) {
        throw Object.assign(new Error('not cloneable'), { name: 'DataCloneError' });
      }
      queueMicrotask(() => actAs(doc, () => ends[to]?.onmessage?.(asEvent(data))));
    },
  });
  ends.tab = make('host', hostDoc);
  ends.host = make('tab', tabDoc);
  return { tabEnd: ends.tab, hostEnd: ends.host };
}

interface RigOptions {
  flushCheckpoint?: () => Promise<void>;
  failPost?: (data: unknown) => boolean;
}

/** A worker owning the state, one attached tab, and a service built by the first call. */
async function boot(service: Record<string, unknown>, opts: RigOptions = {}) {
  const browser = fakeLockManager();
  const logs: string[] = [];
  const create = vi.fn(async () => service as unknown as IMlsService);
  const core = actAs(
    WORKER,
    () =>
      new MlsHostCore({
        locks: browser.locks,
        log: (l) => logs.push(l),
        workerId: 'w',
        build: '1.9.1',
        accountKey: ACCOUNT,
        channel: new FakeBroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
        readServedBuild: async () => null,
        service: createMlsHostServiceRunner({
          create,
          log: (l) => logs.push(l),
          flushCheckpoint: opts.flushCheckpoint,
        }),
      })
  );
  void actAs(WORKER, () => core.start());
  const attach = async (doc: number, id: string, failPost?: RigOptions['failPost']) => {
    const { tabEnd, hostEnd } = portPair(WORKER, doc, failPost);
    actAs(WORKER, () => core.connect(hostEnd));
    const connection = actAs(
      doc,
      () =>
        new MlsHostConnection({
          port: tabEnd,
          locks: browser.locks,
          log: (l) => logs.push(l),
          tabId: id,
          build: '1.9.1',
          accountKey: ACCOUNT,
          onWorkerGone: () => undefined,
        })
    );
    void actAs(doc, () => connection.open()).catch(() => undefined);
    for (let i = 0; i < 5; i++) await settle();
    return connection;
  };
  const connection = await attach(TAB, 'tab-1', opts.failPost);
  return { browser, core, connection, attach, create, logs };
}

const retire = (core: MlsHostCore, reason?: 'handed-over' | 'writer-ended') =>
  actAs(WORKER, () =>
    (core as unknown as { retire: (r?: string) => Promise<void> }).retire(reason)
  );

const callMember = (
  connection: MlsHostConnection,
  member: string,
  args: unknown[] = [],
  doc = TAB
) => actAs(doc, () => connection.call('mls', { member, args }));

afterEach(() => FakeBroadcastChannel.reset());

describe('the close of a worker that holds a socket and a persister', () => {
  it('drains the calls, pauses the socket, settles the writers, flushes the final checkpoint, THEN destroys', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const { core, connection } = await boot(
      {
        addMember: () =>
          new Promise<void>((resolve) => {
            finish = () => {
              order.push('member');
              resolve();
            };
          }),
        pauseSocket: () => order.push('pause'),
        whenWritesSettled: async () => {
          order.push('writers');
        },
        destroy: () => order.push('destroy'),
      },
      {
        flushCheckpoint: async () => {
          order.push('flush');
        },
      }
    );
    const call = callMember(connection, 'addMember');
    for (let i = 0; i < 5; i++) await settle();
    const retiring = retire(core);
    for (let i = 0; i < 5; i++) await settle();
    // The member still runs: nothing of the close has started past the drain.
    expect(order).toEqual([]);
    finish();
    await retiring;
    await call;
    expect(order).toEqual(['member', 'pause', 'writers', 'flush', 'destroy']);
  });

  it('accuses a failed final checkpoint at error and still destroys the service', async () => {
    const destroy = vi.fn();
    const { core, connection, logs } = await boot(
      { exportSecret: async () => 1, pauseSocket: () => undefined, destroy },
      {
        flushCheckpoint: async () => {
          throw new Error('disk refused');
        },
      }
    );
    await callMember(connection, 'exportSecret');
    await retire(core);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(logs.some((l) => l.includes('ERROR') && l.includes('checkpoint flush failed'))).toBe(
      true
    );
  });

  it('says at error that no final checkpoint is taken when no flusher is wired', async () => {
    const { core, connection, logs } = await boot({
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      destroy: () => undefined,
    });
    await callMember(connection, 'exportSecret');
    await retire(core);
    expect(logs.some((l) => l.includes('ERROR') && l.includes('no checkpoint flusher'))).toBe(true);
  });

  it('takes NO final checkpoint after a writer that ended: its writes are latched, a flush could only be refused again', async () => {
    const flush = vi.fn(async () => undefined);
    let notify!: (reason: string) => void;
    const { core, connection } = await boot(
      {
        exportSecret: async () => 1,
        onWriterEnded: (l: (reason: string) => void) => (notify = l),
        pauseSocket: () => undefined,
        destroy: () => undefined,
      },
      { flushCheckpoint: flush }
    );
    await callMember(connection, 'exportSecret');
    notify('a state write was refused as stale');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    expect(flush).not.toHaveBeenCalled();
  });

  it('a call parked on the service build when the close starts is drained, never run after the destroy (gate 2)', async () => {
    const order: string[] = [];
    let built!: () => void;
    const service = {
      exportSecret: async () => {
        order.push('member');
        return 1;
      },
      pauseSocket: () => undefined,
      destroy: () => order.push('destroy'),
    };
    const { core, connection, create } = await boot(service);
    // Park the next build: a fresh runner call waits on it.
    create.mockImplementationOnce(
      () =>
        new Promise<IMlsService>((resolve) => {
          built = () => resolve(service as unknown as IMlsService);
        })
    );
    const parked = callMember(connection, 'exportSecret');
    for (let i = 0; i < 5; i++) await settle();
    const retiring = retire(core);
    for (let i = 0; i < 5; i++) await settle();
    expect(order).toEqual([]);
    built();
    await retiring;
    expect(await parked).toMatchObject({ ok: true });
    expect(order).toEqual(['member', 'destroy']);
  });
});

describe('a lost worker closes its service (the lock was stolen)', () => {
  it('destroys it at once with no drain and no checkpoint, and stays lost', async () => {
    const flush = vi.fn(async () => undefined);
    const destroy = vi.fn();
    const pause = vi.fn();
    const { core, connection, browser, logs } = await boot(
      {
        addMember: () => new Promise<void>(() => undefined),
        pauseSocket: pause,
        whenWritesSettled: async () => undefined,
        destroy,
      },
      { flushCheckpoint: flush }
    );
    // A commit that never ends: a drain would wait for it for ever.
    void callMember(connection, 'addMember');
    for (let i = 0; i < 5; i++) await settle();
    void actAs(OLD_TAB, () =>
      browser.locks.request(MLS_STATE_OWNER_LOCK, { steal: true }, () => new Promise(() => {}))
    );
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('lost');
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(flush).not.toHaveBeenCalled();
    // destroy() itself releases the socket; no clean pause or writer wait was run for a stolen lock.
    expect(pause).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('no drain, no checkpoint'))).toBe(true);
  });

  it('cuts short a retirement that was draining when the lock was stolen', async () => {
    const flush = vi.fn(async () => undefined);
    const destroy = vi.fn();
    const { core, connection, browser } = await boot(
      {
        addMember: () => new Promise<void>(() => undefined),
        pauseSocket: () => undefined,
        destroy,
      },
      { flushCheckpoint: flush }
    );
    void callMember(connection, 'addMember');
    for (let i = 0; i < 5; i++) await settle();
    const retiring = retire(core);
    for (let i = 0; i < 5; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retiring');
    expect(destroy).not.toHaveBeenCalled();
    void actAs(OLD_TAB, () =>
      browser.locks.request(MLS_STATE_OWNER_LOCK, { steal: true }, () => new Promise(() => {}))
    );
    await retiring;
    for (let i = 0; i < 5; i++) await settle();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(flush).not.toHaveBeenCalled();
    expect(core.currentSnapshot().phase).toBe('lost');
  });
});

describe('the last tab leaving flushes the checkpoint, as a page does at pagehide', () => {
  it('flushes when the last tab goes, and not while another is attached', async () => {
    const flush = vi.fn(async () => undefined);
    const { core, connection, attach, browser } = await boot(
      { exportSecret: async () => 1, pauseSocket: () => undefined, destroy: () => undefined },
      { flushCheckpoint: flush }
    );
    const second = await attach(TAB_B, 'tab-2');
    await callMember(connection, 'exportSecret');
    actAs(TAB_B, () => second.close());
    for (let i = 0; i < 5; i++) await settle();
    expect(flush).not.toHaveBeenCalled();
    actAs(TAB, () => connection.close());
    for (let i = 0; i < 5; i++) await settle();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(core.currentSnapshot().phase).toBe('owner');
    expect(browser.isHeld()).toBe(true);
  });

  it('flushes nothing when no service was ever built', async () => {
    const flush = vi.fn(async () => undefined);
    const { connection } = await boot({ destroy: () => undefined }, { flushCheckpoint: flush });
    actAs(TAB, () => connection.close());
    for (let i = 0; i < 5; i++) await settle();
    expect(flush).not.toHaveBeenCalled();
  });
});

describe('a worker whose writer ended has a successor: itself, at the next tab that attaches', () => {
  it('re-elects on a hello, builds a FRESH service, and serves it', async () => {
    let notify!: (reason: string) => void;
    const builds: string[] = [];
    const makeService = (name: string) => ({
      exportSecret: async () => name,
      onWriterEnded: (l: (reason: string) => void) => (notify = l),
      pauseSocket: () => undefined,
      destroy: () => builds.push(`destroy ${name}`),
    });
    const services = [makeService('first'), makeService('second')];
    const { core, connection, attach, create } = await boot(services[0]);
    create.mockImplementation(async () => {
      const next = services[builds.filter((b) => b.startsWith('build')).length];
      builds.push(`build ${builds.length}`);
      return next as unknown as IMlsService;
    });
    // The first service was built by the boot's create mock; drive a call to wire its listener.
    await callMember(connection, 'exportSecret');
    notify('a state write was refused as stale');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    // No event, no new attempt: the worker does NOT re-queue by itself.
    for (let i = 0; i < 5; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');

    const again = await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 5; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
    expect(again.snapshot()?.phase).toBe('owner');
    const out = await callMember(again, 'exportSecret', [], TAB_B);
    expect(out).toMatchObject({ ok: true, value: 'second' });
  });

  it('does NOT re-elect after a retirement to the served build: that one is terminal', async () => {
    const { core, attach } = await boot({
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      destroy: () => undefined,
    });
    await retire(core, 'handed-over');
    expect(core.currentSnapshot().phase).toBe('retired');
    await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 5; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
  });
});

describe('a service runner that rejects still answers the call (gate 3)', () => {
  it('answers failed, accused, and the tab is not left waiting', async () => {
    const browser = fakeLockManager();
    const logs: string[] = [];
    const runner = {
      run: () => Promise.reject(new TypeError('runner of another shape')),
      close: async () => undefined,
      flush: async () => undefined,
      reopen: () => undefined,
      onWriterEnded: () => undefined,
    };
    const core = actAs(
      WORKER,
      () =>
        new MlsHostCore({
          locks: browser.locks,
          log: (l) => logs.push(l),
          workerId: 'w',
          build: '1.9.1',
          accountKey: ACCOUNT,
          channel: new FakeBroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
          readServedBuild: async () => null,
          service: runner,
        })
    );
    void actAs(WORKER, () => core.start());
    const { tabEnd, hostEnd } = portPair(WORKER, TAB);
    actAs(WORKER, () => core.connect(hostEnd));
    const connection = actAs(
      TAB,
      () =>
        new MlsHostConnection({
          port: tabEnd,
          locks: browser.locks,
          log: () => undefined,
          tabId: 't',
          build: '1.9.1',
          accountKey: ACCOUNT,
        })
    );
    void actAs(TAB, () => connection.open());
    for (let i = 0; i < 5; i++) await settle();
    const out = await callMember(connection, 'exportSecret');
    expect(out).toMatchObject({ ok: false, refusal: 'failed', errorName: 'TypeError' });
    expect(logs.some((l) => l.includes('ERROR') && l.includes('runner rejected'))).toBe(true);
  });
});

describe('an unclonable argument leaves nothing pending (gate 4)', () => {
  it('answers not-crossable, accused, with no call left in the pending list', async () => {
    const { connection, logs } = await boot(
      { exportSecret: async () => 1 },
      { failPost: (data) => (data as { kind?: string }).kind === 'call' }
    );
    const out = await callMember(connection, 'exportSecret', [() => 1]);
    expect(out).toMatchObject({ ok: false, refusal: 'not-crossable', errorName: 'DataCloneError' });
    expect(connection.pendingCalls()).toEqual([]);
    expect(logs.some((l) => l.includes('ERROR') && l.includes('could not be posted'))).toBe(true);
  });
});

describe('the gateway signals reach every attached tab over the ports', () => {
  it('hands a signal to each tab once, unversioned, and to no tab that left', async () => {
    const { core, connection, attach } = await boot({ destroy: () => undefined });
    const second = await attach(TAB_B, 'tab-2');
    const heardA: unknown[] = [];
    const heardB: unknown[] = [];
    connection.onSignal((s) => heardA.push(s));
    second.onSignal((s) => heardB.push(s));
    const version = core.currentSnapshot().version;
    actAs(WORKER, () => core.broadcastSignal({ kind: 'gateway-open' }));
    actAs(WORKER, () =>
      core.broadcastSignal({ kind: 'canaquiz-game', data: { gameId: 'g1', event: 'x' } })
    );
    for (let i = 0; i < 3; i++) await settle();
    const expected = [
      { kind: 'gateway-open' },
      { kind: 'canaquiz-game', data: { gameId: 'g1', event: 'x' } },
    ];
    expect(heardA).toEqual(expected);
    expect(heardB).toEqual(expected);
    // A signal is not a snapshot change: no version moved and no view needs a resync.
    expect(core.currentSnapshot().version).toBe(version);
    expect(connection.snapshot()?.version).toBe(version);
  });

  it('one listener that throws never starves the next', async () => {
    const { core, connection, logs } = await boot({ destroy: () => undefined });
    const heard: unknown[] = [];
    connection.onSignal(() => {
      throw new Error('boom');
    });
    connection.onSignal((s) => heard.push(s));
    actAs(WORKER, () => core.broadcastSignal({ kind: 'gateway-open' }));
    for (let i = 0; i < 3; i++) await settle();
    expect(heard).toEqual([{ kind: 'gateway-open' }]);
    expect(logs.some((l) => l.includes('ERROR a signal listener threw'))).toBe(true);
  });
});
