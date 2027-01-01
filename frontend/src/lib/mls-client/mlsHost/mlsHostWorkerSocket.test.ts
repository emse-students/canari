/**
 * SLICE 3, PULL REQUEST 3: the gateway socket and the checkpoint persister live in the worker, so the
 * worker's CLOSE has to treat them (docs/wiki/frontend/mls-shared-worker-socket-and-persister-gates.md, "The gates
 * recorded for pull request 3"), and its signals reach every tab over the ports. Same lock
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
import { treeGenerationOf } from '$lib/utils/chat/treeGeneration';
import { MlsHostConnection } from './mlsHostConnection';
import { MlsHostCore } from './mlsHostCore';
import { createWorkerServiceEnvironment } from './workerServiceEnvironment';
import { PresenceBridge } from './workerPresenceBridge';
import { bindHostPresence } from './mlsHostPresence';
import type { PresenceSink } from '$lib/stores/presenceSink';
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
  afterDestroy?: () => void;
  settleLeadHolds?: () => Promise<void>;
  readServedBuild?: () => Promise<string | null>;
  failPost?: (data: unknown) => boolean;
  presence?: PresenceBridge;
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
        readServedBuild: opts.readServedBuild ?? (async () => null),
        presence: opts.presence,
        service: createMlsHostServiceRunner({
          create,
          log: (l) => logs.push(l),
          flushCheckpoint: opts.flushCheckpoint,
          afterDestroy: opts.afterDestroy,
          settleLeadHolds: opts.settleLeadHolds,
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

  it('a call parked on the service build when the close starts is refused not-owner and never runs on the service (gate 2)', async () => {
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
    built();
    await retiring;
    expect(await parked).toMatchObject({ ok: false, refusal: 'not-owner' });
    expect(order).toEqual(['destroy']);
  });

  it('AWAITS the final checkpoint: destroy and both locks wait for it (B3)', async () => {
    const order: string[] = [];
    let finishFlush!: () => void;
    const { core, connection, browser } = await boot(
      {
        exportSecret: async () => 1,
        pauseSocket: () => undefined,
        destroy: () => order.push('destroy'),
      },
      {
        flushCheckpoint: () =>
          new Promise<void>((resolve) => {
            finishFlush = () => {
              order.push('flush');
              resolve();
            };
          }),
      }
    );
    await callMember(connection, 'exportSecret');
    const retiring = retire(core);
    for (let i = 0; i < 8; i++) await settle();
    // The flush is still running: no destroy, the phase is `retiring` and BOTH locks are held.
    expect(order).toEqual([]);
    expect(core.currentSnapshot().phase).toBe('retiring');
    expect(browser.isHeld()).toBe(true);
    expect(browser.serving()).toBe(true);
    finishFlush();
    await retiring;
    expect(order).toEqual(['flush', 'destroy']);
  });

  it('waits for the commits the service started itself before the final checkpoint (B5)', async () => {
    const order: string[] = [];
    let release!: () => void;
    const { core, connection } = await boot(
      {
        exportSecret: async () => 1,
        pauseSocket: () => undefined,
        destroy: () => order.push('destroy'),
      },
      {
        settleLeadHolds: () =>
          new Promise<void>((resolve) => {
            release = () => {
              order.push('holds');
              resolve();
            };
          }),
        flushCheckpoint: async () => {
          order.push('flush');
        },
      }
    );
    await callMember(connection, 'exportSecret');
    const retiring = retire(core);
    for (let i = 0; i < 8; i++) await settle();
    expect(order).toEqual([]);
    release();
    await retiring;
    expect(order).toEqual(['holds', 'flush', 'destroy']);
  });

  it('fences the service commits BEFORE it waits for them, so the wait reads a zero nothing can raise (N1)', async () => {
    const order: string[] = [];
    let granted = 0;
    let fenced = false;
    const { core, connection } = await boot(
      {
        exportSecret: async () => 1,
        pauseSocket: () => undefined,
        fenceCommits: () => {
          fenced = true;
          order.push('fence');
        },
        destroy: () => order.push('destroy'),
      },
      {
        // The loop of the service's own commits: one more is asked while the barrier is read.
        settleLeadHolds: async () => {
          order.push('holds');
          if (!fenced) granted += 1;
        },
        flushCheckpoint: async () => {
          order.push('flush');
        },
      }
    );
    await callMember(connection, 'exportSecret');
    await retire(core);
    expect(order).toEqual(['fence', 'holds', 'flush', 'destroy']);
    expect(granted).toBe(0);
  });

  it('accuses a service with no commit fence at error, and still closes it (N1)', async () => {
    const { core, connection, logs } = await boot({
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      destroy: () => undefined,
    });
    await callMember(connection, 'exportSecret');
    await retire(core);
    expect(logs.some((l) => l.includes('ERROR the service exposes no commit fence'))).toBe(true);
  });

  it("forgets the service's persister after the destroy, so a later service never checkpoints through it (B4)", async () => {
    const order: string[] = [];
    const { core, connection } = await boot(
      {
        exportSecret: async () => 1,
        pauseSocket: () => undefined,
        destroy: () => order.push('destroy'),
      },
      { afterDestroy: () => order.push('forget') }
    );
    await callMember(connection, 'exportSecret');
    await retire(core);
    expect(order).toEqual(['destroy', 'forget']);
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

describe('a lost lock destroys the service at once, at whatever step the close is (B1, B2)', () => {
  const steal = (browser: ReturnType<typeof fakeLockManager>) =>
    void actAs(OLD_TAB, () =>
      browser.locks.request(MLS_STATE_OWNER_LOCK, { steal: true }, () => new Promise(() => {}))
    );

  it('while the final checkpoint is still being written: destroy() runs before the put can land', async () => {
    const order: string[] = [];
    const { core, connection, browser } = await boot(
      {
        exportSecret: async () => 1,
        pauseSocket: () => order.push('pause'),
        destroy: () => order.push('destroy'),
      },
      { flushCheckpoint: () => new Promise<void>(() => undefined) }
    );
    await callMember(connection, 'exportSecret');
    const retiring = retire(core);
    for (let i = 0; i < 8; i++) await settle();
    expect(order).toEqual(['pause']);
    steal(browser);
    await retiring;
    for (let i = 0; i < 5; i++) await settle();
    // The flush never ended: only the theft could have ended the close, and it destroyed the service.
    expect(order).toEqual(['pause', 'destroy']);
    expect(core.currentSnapshot().phase).toBe('lost');
  });

  it('while the service writers are settling', async () => {
    const order: string[] = [];
    const { core, connection, browser } = await boot({
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      whenWritesSettled: () => new Promise<void>(() => undefined),
      destroy: () => order.push('destroy'),
    });
    await callMember(connection, 'exportSecret');
    const retiring = retire(core);
    for (let i = 0; i < 8; i++) await settle();
    steal(browser);
    await retiring;
    expect(order).toEqual(['destroy']);
  });

  it('a call parked on the build when the lock is stolen is refused, and the service built afterwards is destroyed', async () => {
    const order: string[] = [];
    let built!: () => void;
    const service = {
      exportSecret: async () => {
        order.push('member');
        return 1;
      },
      destroy: () => order.push('destroy'),
    };
    const { connection, browser, core, create } = await boot(service);
    create.mockImplementationOnce(
      () =>
        new Promise<IMlsService>((resolve) => {
          built = () => resolve(service as unknown as IMlsService);
        })
    );
    const parked = callMember(connection, 'exportSecret');
    for (let i = 0; i < 5; i++) await settle();
    steal(browser);
    for (let i = 0; i < 5; i++) await settle();
    built();
    for (let i = 0; i < 8; i++) await settle();
    expect(await parked).toMatchObject({ ok: false, refusal: 'not-owner' });
    expect(order).toEqual(['destroy']);
    expect(core.currentSnapshot().phase).toBe('lost');
  });
});

describe('close(lost) fences the commits, then destroys, in the same turn (N2, at the runner)', () => {
  it('a member running after the lock was lost can post no second commit', async () => {
    const order: string[] = [];
    const service = {
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      fenceCommits: () => order.push('fence'),
      destroy: () => order.push('destroy'),
    };
    const runner = createMlsHostServiceRunner({
      create: async () => service as unknown as IMlsService,
      log: () => undefined,
    });
    await runner.run({ member: 'exportSecret', args: [] }, {});
    runner.close('lost');
    expect(order).toEqual(['fence', 'destroy']);
  });
});

describe('close(lost) destroys the built service SYNCHRONOUSLY (B1, at the runner)', () => {
  it('in the same turn as the call, while a final checkpoint is still being written', async () => {
    const order: string[] = [];
    const service = {
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      destroy: () => order.push('destroy'),
    };
    let finishFlush!: () => void;
    const runner = createMlsHostServiceRunner({
      create: async () => service as unknown as IMlsService,
      log: () => undefined,
      flushCheckpoint: () =>
        new Promise<void>((resolve) => {
          finishFlush = () => {
            order.push('put');
            resolve();
          };
        }),
    });
    const tab = {};
    await runner.run({ member: 'exportSecret', args: [] }, tab);
    const closing = runner.close('handed-over');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(order).toEqual([]);
    runner.close('lost');
    // No await: a flag read at the next step would still have the service live right here.
    expect(order).toEqual(['destroy']);
    finishFlush();
    await closing;
    expect(order).toEqual(['destroy', 'put']);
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

describe('a worker out of the race re-elects at a member act, with a fresh read of the served build (B6, B7)', () => {
  const twoServices = () => {
    let notify!: (reason: string) => void;
    const listeners: Record<string, (reason: string) => void> = {};
    const log: string[] = [];
    const make = (name: string) => ({
      exportSecret: async () => name,
      onWriterEnded: (l: (reason: string) => void) => {
        listeners[name] = l;
        notify = l;
      },
      pauseSocket: () => undefined,
      destroy: () => log.push(`destroy ${name}`),
    });
    const services = [make('first'), make('second')];
    return { services, notify: (r: string) => notify(r), log, listeners };
  };

  it('ONE open tab: its next mls call is the event, the call is refused, and the worker owns again with a FRESH service (B6)', async () => {
    const { services, notify } = twoServices();
    const { core, connection, create } = await boot(services[0], {
      readServedBuild: async () => '1.9.1',
    });
    let n = 0;
    create.mockImplementation(async () => services[n++] as unknown as IMlsService);
    await callMember(connection, 'exportSecret');
    notify('a state write was refused as stale');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    // No event, no new attempt: the worker does NOT re-queue by itself.
    for (let i = 0; i < 5; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');

    // The one tab sends no hello (attach returns its existing view): it calls.
    expect(await callMember(connection, 'exportSecret')).toMatchObject({
      ok: false,
      refusal: 'not-owner',
    });
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
    expect(await callMember(connection, 'exportSecret')).toMatchObject({
      ok: true,
      value: 'second',
    });
  });

  it("a new tab's hello re-elects too", async () => {
    const { services, notify } = twoServices();
    const { core, attach, connection, create } = await boot(services[0], {
      readServedBuild: async () => '1.9.1',
    });
    let n = 0;
    create.mockImplementation(async () => services[n++] as unknown as IMlsService);
    await callMember(connection, 'exportSecret');
    notify('stale');
    for (let i = 0; i < 8; i++) await settle();
    const again = await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
    expect(again.snapshot()?.phase).toBe('owner');
  });

  it('a retirement to a build the server still serves stays terminal; once the server serves THIS build again it re-elects', async () => {
    let served: string | null = '1.9.2';
    const { core, connection, attach } = await boot(
      { exportSecret: async () => 1, pauseSocket: () => undefined, destroy: () => undefined },
      { readServedBuild: async () => served }
    );
    await retire(core, 'handed-over');
    expect(core.currentSnapshot().phase).toBe('retired');
    await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    // The server was rolled back to this build.
    served = '1.9.1';
    await callMember(connection, 'exportSecret');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it('an UNREADABLE served build keeps a retired worker out, and the next act with a readable one re-elects it (nit)', async () => {
    let served: string | null = null;
    const { core, connection, attach } = await boot(
      { exportSecret: async () => 1, pauseSocket: () => undefined, destroy: () => undefined },
      { readServedBuild: async () => served }
    );
    await retire(core, 'handed-over');
    await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    served = '1.9.1';
    await callMember(connection, 'exportSecret');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it('a re-election asked while the previous service is not destroyed yet is declined, and the next act succeeds (reopen false)', async () => {
    const { core, connection, attach } = await boot(
      { exportSecret: async () => 1, pauseSocket: () => undefined, destroy: () => undefined },
      { readServedBuild: async () => '1.9.1' }
    );
    await retire(core, 'handed-over');
    const runner = (core as unknown as { deps: { service: { reopen: () => boolean } } }).deps
      .service;
    const real = runner.reopen.bind(runner);
    let answers = [false, true];
    const spy = vi.spyOn(runner, 'reopen').mockImplementation(() => {
      const next = answers.shift() ?? true;
      return next ? real() : false;
    });
    await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 8; i++) await settle();
    // Declined: nothing queued, nothing built, the phase is where it was.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(core.currentSnapshot().phase).toBe('retired');
    await callMember(connection, 'exportSecret');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it('a lost worker re-elects once the thief is gone, behind it while it stays (B7)', async () => {
    const { core, connection, browser, attach } = await boot({
      exportSecret: async () => 1,
      pauseSocket: () => undefined,
      destroy: () => undefined,
    });
    await callMember(connection, 'exportSecret');
    let thief!: (v: unknown) => void;
    void actAs(OLD_TAB, () =>
      browser.locks.request(
        MLS_STATE_OWNER_LOCK,
        { steal: true },
        () => new Promise((resolve) => (thief = resolve))
      )
    );
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('lost');
    await attach(TAB_B, 'tab-2');
    for (let i = 0; i < 8; i++) await settle();
    // Behind the thief: waiting, nothing loaded.
    expect(core.currentSnapshot().phase).toBe('waiting-for-lock');
    thief(undefined);
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it("a stale service's late writer-ended signal is ignored after a re-election (generation)", async () => {
    const { services, notify, listeners } = twoServices();
    const { core, connection, create } = await boot(services[0], {
      readServedBuild: async () => '1.9.1',
    });
    let n = 0;
    create.mockImplementation(async () => services[n++] as unknown as IMlsService);
    await callMember(connection, 'exportSecret');
    notify('stale');
    for (let i = 0; i < 8; i++) await settle();
    await callMember(connection, 'exportSecret');
    for (let i = 0; i < 8; i++) await settle();
    await callMember(connection, 'exportSecret');
    expect(core.currentSnapshot().phase).toBe('owner');
    // The FIRST service, long destroyed, reports once more: it must not retire the second.
    listeners.first('a late echo');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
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
      reopen: () => true,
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

describe('the service environment effects reach every attached tab over the ports (pull request 4a)', () => {
  it('reports a toast, a reachability change and a group label refresh to each tab, unversioned', async () => {
    const { core, connection, attach } = await boot({ destroy: () => undefined });
    const second = await attach(TAB_B, 'tab-2');
    const heardA: unknown[] = [];
    const heardB: unknown[] = [];
    connection.onEffect((e) => heardA.push(e));
    second.onEffect((e) => heardB.push(e));
    const version = core.currentSnapshot().version;
    const env = createWorkerServiceEnvironment(
      (effect) => core.broadcastEffect(effect),
      () => undefined
    );
    actAs(WORKER, () => {
      env.showToast({
        key: 'mls_page_ended_other_tab_writing',
        type: 'error',
        pinned: true,
        action: { id: 'reload', run: () => {} },
      });
      env.connectivity.notifyServerUnreachable('transport failure: TypeError');
      env.groupTreeChanged('g1', 'a commit of this device');
    });
    for (let i = 0; i < 3; i++) await settle();
    const expected = [
      {
        kind: 'toast',
        key: 'mls_page_ended_other_tab_writing',
        type: 'error',
        pinned: true,
        actionId: 'reload',
      },
      { kind: 'reachability', reachable: false, evidence: 'transport failure: TypeError' },
      { kind: 'group-tree-changed', groupId: 'g1', why: 'a commit of this device' },
    ];
    expect(heardA).toEqual(expected);
    expect(heardB).toEqual(expected);
    // An effect is not a snapshot change: no version moved and no view needs a resync.
    expect(core.currentSnapshot().version).toBe(version);
    expect(connection.snapshot()?.version).toBe(version);
  });

  it('one effect listener that throws never starves the next', async () => {
    const { core, connection, logs } = await boot({ destroy: () => undefined });
    const heard: unknown[] = [];
    connection.onEffect(() => {
      throw new Error('boom');
    });
    connection.onEffect((e) => heard.push(e));
    actAs(WORKER, () =>
      core.broadcastEffect({ kind: 'group-tree-changed', groupId: 'g', why: 'w' })
    );
    for (let i = 0; i < 3; i++) await settle();
    expect(heard).toEqual([{ kind: 'group-tree-changed', groupId: 'g', why: 'w' }]);
    expect(logs.some((l) => l.includes('ERROR an effect listener threw'))).toBe(true);
  });

  it("a worker's group-tree-changed moves the tab's tree generation, with no listener registered (round 6)", async () => {
    const { core } = await boot({ destroy: () => undefined });
    const before = treeGenerationOf('g-worker-tree');
    actAs(WORKER, () =>
      core.broadcastEffect({ kind: 'group-tree-changed', groupId: 'g-worker-tree', why: 'w' })
    );
    for (let i = 0; i < 3; i++) await settle();
    expect(treeGenerationOf('g-worker-tree')).toBe(before + 1);
  });
});

describe('presence push over the ports (the worker has the socket, the tabs have the stores)', () => {
  /** A page's presence store, as a sink that records what it was told. */
  function pageSink() {
    const told: unknown[] = [];
    const sink: PresenceSink = {
      attach: () => told.push('attach'),
      detach: (reason) => told.push(`detach:${reason}`),
      applySnapshot: (s) => told.push(s),
      applyEdge: (userId, online, at) => told.push({ userId, online, at }),
      applyOwnSnapshot: (s) => told.push({ own: s }),
      applyOwnEdge: (deviceId, online) => told.push({ ownEdge: deviceId, online }),
    };
    return { told, sink };
  }

  async function rig() {
    let core: MlsHostCore | undefined;
    const logs: string[] = [];
    const bridge = new PresenceBridge({
      log: (l) => logs.push(l),
      broadcast: (e) => core?.broadcastPresence(e),
    });
    const booted = await boot({ destroy: () => undefined }, { presence: bridge });
    core = booted.core;
    const socketSent: string[] = [];
    let accept = true;
    const workerSink = bridge.sink();
    const hello = () =>
      workerSink.attach({
        // Async like a real socket write: the interleaving test needs a send that yields.
        send: async (f) => {
          if (!accept) return false;
          await Promise.resolve();
          socketSent.push(f);
          return true;
        },
      });
    return { ...booted, workerSink, hello, socketSent, refuse: () => (accept = false), logs };
  }

  const watch = (users: string[], add = false) =>
    JSON.stringify(
      add ? { type: 'presence.watch', users, add } : { type: 'presence.watch', users }
    );

  it('a presence frame of the worker socket reaches the page store of EVERY tab', async () => {
    const { connection, attach, hello, workerSink } = await rig();
    const second = await attach(TAB_B, 'tab-2');
    const a = pageSink();
    const b = pageSink();
    bindHostPresence(connection, () => a.sink);
    bindHostPresence(second, () => b.sink);
    hello();
    workerSink.applySnapshot({ ok: true, asked: ['u1'], users: { u1: true } });
    workerSink.applyEdge('u1', false, 7);
    for (let i = 0; i < 3; i++) await settle();
    const expected = [
      'attach',
      { ok: true, asked: ['u1'], users: { u1: true } },
      { userId: 'u1', online: false, at: 7 },
    ];
    expect(a.told).toEqual(expected);
    expect(b.told).toEqual(expected);
  });

  it('the own-device frames of the worker socket reach every tab, and a tab own watch is forwarded', async () => {
    const { connection, hello, workerSink, socketSent } = await rig();
    const a = pageSink();
    bindHostPresence(connection, () => a.sink);
    hello();
    workerSink.applyOwnSnapshot({ ok: true, devices: ['tablet'] });
    workerSink.applyOwnEdge('tablet', true);
    for (let i = 0; i < 3; i++) await settle();
    expect(a.told).toEqual([
      'attach',
      { own: { ok: true, devices: ['tablet'] } },
      { ownEdge: 'tablet', online: true },
    ]);
    expect(socketSent).toEqual([]);
    // A tab's own-device watch is not a user watch: it is forwarded to the socket as it is.
    actAs(TAB, () => connection.sendPresence(JSON.stringify({ type: 'presence.own.watch' })));
    for (let i = 0; i < 4; i++) await settle();
    expect(socketSent).toEqual([JSON.stringify({ type: 'presence.own.watch' })]);
  });

  it('a tab bound after the hello is told push is available, with no new hello', async () => {
    const { connection, hello } = await rig();
    hello();
    for (let i = 0; i < 3; i++) await settle();
    const late = pageSink();
    bindHostPresence(connection, () => late.sink);
    expect(late.told).toEqual(['attach']);
  });

  it('a tab that welcomes after the hello is told in the welcome turn', async () => {
    const { attach, hello } = await rig();
    hello();
    const second = await attach(TAB_B, 'tab-2');
    const late = pageSink();
    bindHostPresence(second, () => late.sink);
    expect(late.told).toEqual(['attach']);
  });

  it('the store sends its watch through the tab and the worker puts it on the socket', async () => {
    const { connection, hello, socketSent } = await rig();
    const page = pageSink();
    let send: ((f: string) => boolean | Promise<boolean>) | null = null;
    page.sink.attach = (port) => {
      send = port.send;
    };
    bindHostPresence(connection, () => page.sink);
    hello();
    for (let i = 0; i < 3; i++) await settle();
    expect(send).not.toBeNull();
    expect(actAs(TAB, () => send!(watch(['a'])))).toBe(true);
    for (let i = 0; i < 3; i++) await settle();
    expect(socketSent.map((f) => JSON.parse(f))).toEqual([
      { type: 'presence.watch', users: ['a'] },
    ]);
  });

  it('two tabs watching different ids are sent as ONE union, never one replacing the other', async () => {
    const { connection, attach, hello, socketSent } = await rig();
    const second = await attach(TAB_B, 'tab-2');
    hello();
    actAs(TAB, () => connection.sendPresence(watch(['a', 'b'])));
    actAs(TAB_B, () => second.sendPresence(watch(['c'])));
    for (let i = 0; i < 4; i++) await settle();
    expect(JSON.parse(socketSent.at(-1) ?? '{}')).toEqual({
      type: 'presence.watch',
      users: ['a', 'b', 'c'],
    });
  });

  it('a long union is cut into a replace and add frames under the gateway frame limit', async () => {
    const { connection, hello, socketSent } = await rig();
    hello();
    const ids = Array.from({ length: 170 }, (_, i) => `u${i}`);
    actAs(TAB, () => connection.sendPresence(watch(ids)));
    for (let i = 0; i < 4; i++) await settle();
    const frames = socketSent.map((f) => JSON.parse(f));
    expect(frames.map((f) => f.users.length)).toEqual([80, 80, 10]);
    expect(frames[0].add).toBeUndefined();
    expect(frames[1].add).toBe(true);
  });

  it('two tabs sending long watches at once never interleave their replace/add sequences', async () => {
    const { connection, attach, hello, socketSent } = await rig();
    const second = await attach(TAB_B, 'tab-2');
    hello();
    const ids = Array.from({ length: 170 }, (_, i) => `u${i}`);
    actAs(TAB, () => connection.sendPresence(watch(ids)));
    actAs(TAB_B, () => second.sendPresence(watch(['c'])));
    for (let i = 0; i < 12; i++) await settle();
    // A replace (no add) starts a run, its adds follow it directly: the run of the first tab is
    // [replace, add, add] and only then the second's [replace, add, add] of the union.
    const adds = socketSent.map((f) => JSON.parse(f).add === true);
    expect(adds.slice(0, 3)).toEqual([false, true, true]);
    expect(adds.slice(3)).toEqual([false, true, true]);
  });

  it('a worker proved gone detaches the tab store at once, and a later listener is not told push is on', async () => {
    const { connection, hello } = await rig();
    const page = pageSink();
    bindHostPresence(connection, () => page.sink);
    hello();
    for (let i = 0; i < 3; i++) await settle();
    (connection as unknown as { workerGone(): void }).workerGone();
    expect(page.told).toEqual(['attach', 'detach:the worker is gone']);
    const late = pageSink();
    bindHostPresence(connection, () => late.sink);
    expect(late.told).toEqual([]);
  });

  it('a socket that refuses the watch detaches every tab, with the reason', async () => {
    const { connection, hello, refuse } = await rig();
    const page = pageSink();
    bindHostPresence(connection, () => page.sink);
    hello();
    refuse();
    actAs(TAB, () => connection.sendPresence(watch(['a'])));
    for (let i = 0; i < 4; i++) await settle();
    expect(page.told).toContain('detach:the socket would not carry the watch');
  });

  it('a frame that is not a watch is dropped, accused, and never reaches the socket', async () => {
    const { connection, hello, socketSent, logs } = await rig();
    hello();
    actAs(TAB, () => connection.sendPresence(JSON.stringify({ type: 'typing' })));
    for (let i = 0; i < 4; i++) await settle();
    expect(socketSent).toEqual([]);
    expect(logs.some((l) => l.includes('ERROR') && l.includes('not a watch'))).toBe(true);
  });

  it('a tab that left no longer contributes ids to the union', async () => {
    const { connection, attach, hello, socketSent, core } = await rig();
    const second = await attach(TAB_B, 'tab-2');
    hello();
    actAs(TAB, () => connection.sendPresence(watch(['a'])));
    actAs(TAB_B, () => second.sendPresence(watch(['c'])));
    for (let i = 0; i < 4; i++) await settle();
    // The browser grants the tab-alive lock when the tab goes: drive it through the bridge's hook.
    (core as unknown as { deps: { presence: PresenceBridge } }).deps.presence.tabGone(
      [...(core as unknown as { ports: Set<object> }).ports][1]
    );
    actAs(TAB, () => connection.sendPresence(watch(['a'])));
    for (let i = 0; i < 4; i++) await settle();
    expect(JSON.parse(socketSent.at(-1) ?? '{}').users).toEqual(['a']);
  });
});
