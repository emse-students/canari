/**
 * THE `mls` OP OVER THE REAL CORE AND CONNECTION (slice 3, pull request 2): the worker serves the
 * host interface only as the owner, answers every case, and the port host built on the connection
 * stops the ratchet on a hold it was refused. Same lock model and in-memory ports as `mlsHost.test.ts`.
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
import { createPortMlsHost, MlsHostHoldFailedError } from './mlsHostPort';
import { createMlsHostServiceRunner } from './mlsHostService';
import {
  MLS_HOST_CHANNEL,
  MLS_HOST_PROTOCOL,
  MLS_STATE_OWNER_LOCK,
  MLS_STATE_SERVING_LOCK,
  type HostChannel,
  type HostPort,
} from './mlsHostProtocol';

const WORKER = 900;
const TAB = 1;
const OLD_TAB = 800;
const ACCOUNT = 'account-1';

const asEvent = (data: unknown) => ({ data }) as MessageEvent;

function portPair(hostDoc: number, tabDoc: number) {
  const ends: { host: HostPort | null; tab: HostPort | null } = { host: null, tab: null };
  const make = (to: 'host' | 'tab', doc: number): HostPort => ({
    onmessage: null,
    postMessage(data: unknown) {
      queueMicrotask(() => actAs(doc, () => ends[to]?.onmessage?.(asEvent(data))));
    },
  });
  ends.tab = make('host', hostDoc);
  ends.host = make('tab', tabDoc);
  return { tabEnd: ends.tab, hostEnd: ends.host };
}

async function boot(service: Record<string, unknown> | null, opts: { blockOwner?: boolean } = {}) {
  const browser = fakeLockManager();
  if (opts.blockOwner) {
    for (const name of [MLS_STATE_OWNER_LOCK, MLS_STATE_SERVING_LOCK]) {
      void actAs(OLD_TAB, () => browser.locks.request(name, {}, () => new Promise(() => {})));
    }
    await settle();
  }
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
        service: service
          ? createMlsHostServiceRunner({ create, log: (l) => logs.push(l) })
          : undefined,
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
        log: (l) => logs.push(l),
        tabId: 'tab-1',
        build: '1.9.1',
        accountKey: ACCOUNT,
        onWorkerGone: () => undefined,
      })
  );
  void actAs(TAB, () => connection.open()).catch(() => undefined);
  for (let i = 0; i < 5; i++) await settle();
  return { browser, core, connection, create, logs };
}

afterEach(() => FakeBroadcastChannel.reset());

describe('the mls op on the worker core', () => {
  it('is refused not-owner while the worker waits for the locks, and builds nothing', async () => {
    const { connection, create } = await boot(
      { exportSecret: async () => 1 },
      { blockOwner: true }
    );
    const out = await actAs(TAB, () =>
      connection.call('mls', { member: 'exportSecret', args: [] })
    );
    expect(out).toMatchObject({ ok: false, refusal: 'not-owner' });
    expect(create).not.toHaveBeenCalled();
  });

  it('serves a member once it owns the state, through the port', async () => {
    const { connection, create } = await boot({ exportSecret: async (...a: unknown[]) => a });
    const out = await actAs(TAB, () =>
      connection.call('mls', { member: 'exportSecret', args: ['g', 3] })
    );
    expect(out).toEqual({ ok: true, value: ['g', 3] });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('answers no-service where the worker has no MLS service', async () => {
    const { connection } = await boot(null);
    const out = await actAs(TAB, () =>
      connection.call('mls', { member: 'exportSecret', args: [] })
    );
    expect(out).toMatchObject({ ok: false, refusal: 'no-service' });
  });

  it('answers unknown-op to a malformed mls call, running nothing', async () => {
    const { connection, create } = await boot({ exportSecret: async () => 1 });
    const out = await actAs(TAB, () => connection.call('mls', { nothing: true }));
    expect(out).toMatchObject({ ok: false, refusal: 'unknown-op' });
    expect(create).not.toHaveBeenCalled();
  });

  it('answers ran-unanswered, never failed and never silence, when the result of a member that RAN cannot cross the port', async () => {
    // A result that cannot be cloned makes the in-memory port's post throw like a real one.
    const { connection, core } = await boot({ exportSecret: async () => ({ fn: () => 1 }) });
    const real = (core as unknown as { post: (p: HostPort, m: unknown) => void }).post.bind(core);
    (core as unknown as { post: unknown }).post = (
      p: HostPort,
      m: { kind?: string; outcome?: { value?: object } }
    ) => {
      if (m.kind === 'result' && m.outcome && 'value' in m.outcome) {
        throw Object.assign(new Error('not cloneable'), { name: 'DataCloneError' });
      }
      real(p, m);
    };
    const out = await actAs(TAB, () =>
      connection.call('mls', { member: 'exportSecret', args: [] })
    );
    expect(out).toMatchObject({
      ok: false,
      refusal: 'ran-unanswered',
      errorName: 'DataCloneError',
    });
  });
});

describe('a port with no welcome', () => {
  it('is refused not-attached and runs nothing, as one refused at hello would be', async () => {
    const { core, create } = await boot({ exportSecret: async () => 1 });
    const { tabEnd, hostEnd } = portPair(WORKER, 2);
    const replies: { kind: string; outcome?: { refusal?: string } }[] = [];
    tabEnd.onmessage = (e) => replies.push(e.data as never);
    actAs(WORKER, () => core.connect(hostEnd));
    tabEnd.postMessage({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'call',
      id: 1,
      op: 'mls',
      args: { member: 'exportSecret', args: [] },
      basedOn: 0,
    });
    for (let i = 0; i < 5; i++) await settle();
    expect(replies.map((r) => r.kind)).toEqual(['result']);
    expect(replies[0].outcome?.refusal).toBe('not-attached');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('the port host over the real connection', () => {
  it('runs no ratchet member before the reload once the worker refused the hold', async () => {
    const ran: string[] = [];
    const service = {
      holdForHandOff: async () => {
        throw new Error('park failed');
      },
      reloadStateFromDisk: async () => {
        ran.push('reloadStateFromDisk');
      },
      sendMessage: async () => {
        ran.push('sendMessage');
      },
      processIncomingMessage: async () => {
        ran.push('processIncomingMessage');
      },
      addMember: async () => {
        ran.push('addMember');
      },
    };
    const { connection } = await boot(service);
    const host = createPortMlsHost(
      { call: (op, args) => actAs(TAB, () => connection.call(op, args)) },
      () => undefined
    ) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;

    await expect(host.holdForHandOff()).rejects.toMatchObject({ refusal: 'failed' });
    for (const member of ['sendMessage', 'processIncomingMessage', 'addMember']) {
      await expect(host[member]()).rejects.toBeInstanceOf(MlsHostHoldFailedError);
    }
    expect(ran).toEqual([]);

    await host.reloadStateFromDisk();
    await host.sendMessage();
    expect(ran).toEqual(['reloadStateFromDisk', 'sendMessage']);
  });
});

describe('retiring drains the service before any lock moves (gate 2)', () => {
  it('keeps the locks while a member runs, then destroys the service and releases them', async () => {
    let finish: (v: string) => void = () => undefined;
    const destroy = vi.fn();
    const { core, connection, browser } = await boot({
      addMember: () => new Promise<string>((resolve) => (finish = resolve)),
      destroy,
    });
    const call = actAs(TAB, () => connection.call('mls', { member: 'addMember', args: [] }));
    for (let i = 0; i < 5; i++) await settle();
    const retiring = actAs(WORKER, () =>
      (core as unknown as { retire: () => Promise<void> }).retire()
    );
    for (let i = 0; i < 5; i++) await settle();
    // The commit is still running: the state is still this worker's, nobody else may take it.
    expect(core.currentSnapshot().phase).toBe('retiring');
    expect(browser.isHeld()).toBe(true);
    expect(destroy).not.toHaveBeenCalled();

    finish('welcome');
    await retiring;
    expect(await call).toEqual({ ok: true, value: 'welcome' });
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(core.currentSnapshot().phase).toBe('retired');
    await settle();
    expect(browser.isHeld()).toBe(false);
    expect(browser.serving()).toBe(false);
  });

  it('refuses a call that arrives while it drains, and starts no second writer', async () => {
    let finish: (v: string) => void = () => undefined;
    const second = vi.fn(async () => 'late');
    const { core, connection } = await boot({
      addMember: () => new Promise<string>((resolve) => (finish = resolve)),
      removeMember: second,
      destroy: vi.fn(),
    });
    void actAs(TAB, () => connection.call('mls', { member: 'addMember', args: [] }));
    for (let i = 0; i < 5; i++) await settle();
    const retiring = actAs(WORKER, () =>
      (core as unknown as { retire: () => Promise<void> }).retire()
    );
    const out = await actAs(TAB, () =>
      connection.call('mls', { member: 'removeMember', args: [] })
    );
    expect(out).toMatchObject({ ok: false, refusal: 'not-owner' });
    expect(second).not.toHaveBeenCalled();
    finish('done');
    await retiring;
  });

  it('does not hold the drain for a tab parked on a pure waiter, and answers it not-owner', async () => {
    const destroy = vi.fn();
    const { core, connection, browser } = await boot({
      // destroy() would release it; the drain must not wait for destroy().
      whenInitialDrainSettled: () => new Promise<void>(() => undefined),
      destroy,
    });
    const parked = actAs(TAB, () =>
      connection.call('mls', { member: 'whenInitialDrainSettled', args: [] })
    );
    for (let i = 0; i < 5; i++) await settle();
    await actAs(WORKER, () => (core as unknown as { retire: () => Promise<void> }).retire());
    expect(await parked).toMatchObject({ ok: false, refusal: 'not-owner' });
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(core.currentSnapshot().phase).toBe('retired');
    await settle();
    expect(browser.isHeld()).toBe(false);
    expect(browser.serving()).toBe(false);
  });
});

describe('retiring while a mailbox barrier has a pull mid-drain', () => {
  it('runs destroy() only after the barrier and the service writers settled', async () => {
    const order: string[] = [];
    let barrierDone!: () => void;
    let writersDone!: () => void;
    const { core, connection } = await boot({
      waitForMessageQueueIdle: () =>
        new Promise<void>((resolve) => {
          barrierDone = () => {
            order.push('barrier');
            resolve();
          };
        }),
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
    const barrier = actAs(TAB, () =>
      connection.call('mls', { member: 'waitForMessageQueueIdle', args: ['x', null] })
    );
    for (let i = 0; i < 5; i++) await settle();
    const retiring = actAs(WORKER, () =>
      (core as unknown as { retire: () => Promise<void> }).retire()
    );
    for (let i = 0; i < 5; i++) await settle();
    expect(order).toEqual([]);
    barrierDone();
    for (let i = 0; i < 5; i++) await settle();
    expect(order).toEqual(['barrier']);
    writersDone();
    await retiring;
    expect(await barrier).toMatchObject({ ok: true });
    expect(order).toEqual(['barrier', 'writers', 'destroy']);
  });
});

describe('a service that ends its own writing gives ownership up', () => {
  it('leaves owner, tells the tabs by the phase, destroys the service and frees both locks', async () => {
    let notify!: (reason: string) => void;
    const destroy = vi.fn();
    const { core, connection, browser, logs } = await boot({
      exportSecret: async () => 1,
      onWriterEnded: (l: (reason: string) => void) => (notify = l),
      destroy,
    });
    // The service is built by the first call, which also wires the listener.
    await actAs(TAB, () => connection.call('mls', { member: 'exportSecret', args: [] }));
    expect(core.currentSnapshot().phase).toBe('owner');
    notify('a state write was refused as stale');
    for (let i = 0; i < 8; i++) await settle();
    expect(core.currentSnapshot().phase).toBe('retired');
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(browser.isHeld()).toBe(false);
    expect(browser.serving()).toBe(false);
    expect(logs.some((l) => l.includes('ERROR') && l.includes('giving up ownership'))).toBe(true);
    expect(
      await actAs(TAB, () => connection.call('mls', { member: 'exportSecret', args: [] }))
    ).toMatchObject({ ok: false, refusal: 'not-owner' });
  });
});
