/**
 * THE BROWSER-WIDE MLS WORKER, SLICE 1: one owner proved by locks, tabs as versioned views, and a
 * worker's (or a tab's) death proved by the browser (docs/wiki/frontend/mls-shared-worker.md).
 *
 * Every context - the worker, each tab, an old build's leader or follower tab, a second worker of
 * another build - is its own document of ONE lock model (`fakeLockManager`: a FIFO per name,
 * `ifAvailable`, `steal`, release when a holder dies), so `kill` ends exactly one of them as a
 * browser would. Ports are in-memory pairs that deliver in order on a microtask, as a `MessagePort`
 * delivers in order, each message handled AS the receiving document. Nothing reads a clock.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  FakeBroadcastChannel,
  actAs,
  deliverBroadcasts,
  fakeLockManager,
  settle,
} from '../tabLeaderDocuments.test-helper';
import { chooseMlsHostCapability } from './mlsHostCapability';
import { MlsHostConnection, MlsHostUnavailableError } from './mlsHostConnection';
import { MlsHostCore } from './mlsHostCore';
import { startMlsHost } from './mlsHostStart';
import {
  MLS_HOST_ALIVE_LOCK_PREFIX,
  MLS_HOST_CHANNEL,
  MLS_HOST_PROTOCOL,
  MLS_HOST_TAB_LOCK_PREFIX,
  MLS_STATE_OWNER_LOCK,
  MLS_STATE_SERVING_LOCK,
  VIEW_BOUND_OPS,
  accountKeyOfWorkerName,
  mlsHostWorkerName,
  type HostChannel,
  type HostLocks,
  type HostPort,
  type MlsHostOp,
} from './mlsHostProtocol';

const WORKER = 900;
const OTHER_WORKER = 901;
const OLD_LEADER_TAB = 800;
const OLD_FOLLOWER_TAB = 801;
const TAB_A = 1;
const TAB_B = 2;

type Browser = ReturnType<typeof fakeLockManager>;

/** A message event as a port hands it over; the ends read only `data`. */
const asEvent = (data: unknown) => ({ data }) as MessageEvent;

/**
 * A connected pair of ports between two documents; `drop` lets a test lose one direction's
 * messages of a kind.
 */
function portPair(hostDoc: number, tabDoc: number) {
  const drop = { toHost: new Set<string>(), toTab: new Set<string>() };
  const ends: { host: HostPort | null; tab: HostPort | null } = { host: null, tab: null };
  const make = (to: 'host' | 'tab', doc: number, dropped: Set<string>): HostPort => ({
    onmessage: null,
    postMessage(data: unknown) {
      if (dropped.has((data as { kind?: string }).kind ?? '')) return;
      queueMicrotask(() => actAs(doc, () => ends[to]?.onmessage?.(asEvent(data))));
    },
  });
  ends.tab = make('host', hostDoc, drop.toHost);
  ends.host = make('tab', tabDoc, drop.toTab);
  return { tabEnd: ends.tab, hostEnd: ends.host, drop };
}

/** The account every test tab and worker is of, unless a case says otherwise. */
const ACCOUNT = 'account-1';

/**
 * What `/_app/version.json` answers right now, shared by every worker of a case: a deploy or a
 * rollback is a test assigning `build`; `null` is a server the worker cannot read.
 */
type Server = { build: string | null };

function startWorker(
  browser: Browser,
  doc: number,
  options: {
    build?: string;
    locks?: HostLocks;
    start?: boolean;
    server?: Server;
    accountKey?: string;
  } = {}
): { core: MlsHostCore; logs: string[] } {
  const logs: string[] = [];
  const server = options.server ?? { build: null };
  const core = actAs(
    doc,
    () =>
      new MlsHostCore({
        locks: options.locks ?? browser.locks,
        log: (line) => logs.push(line),
        workerId: `worker-${doc}`,
        build: options.build ?? '1.9.1',
        accountKey: options.accountKey ?? ACCOUNT,
        // The shared model of the browser's channel: delivered on a TASK, closed by `kill`.
        channel: new FakeBroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
        readServedBuild: async () => server.build,
      })
  );
  if (options.start !== false) void actAs(doc, () => core.start());
  return { core, logs };
}

async function openTab(
  browser: Browser,
  core: MlsHostCore,
  workerDoc: number,
  tabDoc: number,
  build = '1.9.1'
) {
  const { tabEnd, hostEnd, drop } = portPair(workerDoc, tabDoc);
  actAs(workerDoc, () => core.connect(hostEnd));
  const logs: string[] = [];
  let gone = 0;
  const connection = actAs(
    tabDoc,
    () =>
      new MlsHostConnection({
        port: tabEnd,
        locks: browser.locks,
        log: (line) => logs.push(line),
        tabId: `tab-${tabDoc}`,
        build,
        accountKey: ACCOUNT,
        onWorkerGone: () => {
          gone += 1;
        },
      })
  );
  const opened = actAs(tabDoc, () => connection.open());
  opened.catch(() => undefined);
  await settle();
  return { connection, opened, logs, drop, gone: () => gone };
}

/** Lets every chain of lock grants and port deliveries run to its end (microtasks only). */
async function drain(): Promise<void> {
  for (let i = 0; i < 5; i++) await settle();
}

/** A document that holds `name` until it dies. */
function holdUntilDeath(browser: Browser, doc: number, name: string): void {
  void actAs(doc, () => browser.locks.request(name, {}, () => new Promise(() => {})));
}

afterEach(() => {
  (VIEW_BOUND_OPS as Set<MlsHostOp>).clear();
  FakeBroadcastChannel.reset();
});

describe('one owner, proved by locks taken before any state', () => {
  it('two tabs of one worker see it become the owner at the same version', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    const b = await openTab(browser, core, WORKER, TAB_B);
    await settle();

    expect(browser.isHeld()).toBe(true);
    expect(browser.serving()).toBe(true);
    expect(a.connection.snapshot()).toEqual({ version: 1, phase: 'owner' });
    expect(b.connection.snapshot()).toEqual({ version: 1, phase: 'owner' });
  });

  it('waits with nothing loaded while an old build leader tab holds both locks, and owns once it closes', async () => {
    const browser = fakeLockManager();
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_SERVING_LOCK);
    await settle();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    await settle();
    expect(a.connection.snapshot()).toEqual({ version: 0, phase: 'waiting-for-lock' });

    browser.kill({ id: OLD_LEADER_TAB });
    await settle();
    expect(a.connection.snapshot()).toEqual({ version: 1, phase: 'owner' });
  });

  it('is not the owner on the leader lock alone: an old tab still serving holds it back', async () => {
    const browser = fakeLockManager();
    holdUntilDeath(browser, OLD_FOLLOWER_TAB, MLS_STATE_SERVING_LOCK);
    const { core } = startWorker(browser, WORKER);
    await settle();
    expect(browser.isHeld()).toBe(true);
    expect(core.currentSnapshot().phase).toBe('waiting-for-lock');

    browser.kill({ id: OLD_FOLLOWER_TAB });
    await settle();
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it('an old tab cannot steal the lead from an owning worker: its hand-over finds the serving lock taken', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    await settle();
    expect(core.currentSnapshot().phase).toBe('owner');

    // tabLeader.ts `takeHandedOverLead`: the steal runs only under the serving lock, taken ifAvailable.
    let stole = false;
    await actAs(OLD_FOLLOWER_TAB, () =>
      browser.locks.request(MLS_STATE_SERVING_LOCK, { ifAvailable: true }, (serving) => {
        if (serving === null) return;
        stole = true;
        return browser.locks.request(MLS_STATE_OWNER_LOCK, { steal: true }, () => undefined);
      })
    );
    await settle();
    expect(stole).toBe(false);
    expect(core.currentSnapshot().phase).toBe('owner');
  });

  it('a steal that lands anyway ends ownership for good, and lets the serving lock go', async () => {
    const browser = fakeLockManager();
    const { core, logs } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    await settle();
    expect(a.connection.snapshot()?.phase).toBe('owner');

    void actAs(OLD_FOLLOWER_TAB, () =>
      browser.locks.request(MLS_STATE_OWNER_LOCK, { steal: true }, () => new Promise(() => {}))
    );
    await settle();
    expect(a.connection.snapshot()).toEqual({ version: 2, phase: 'lost' });
    expect(browser.serving()).toBe(false);
    expect(logs.some((line) => line.includes('ERROR state owner lock taken'))).toBe(true);
  });

  it('two builds of one worker: one owns, the other waits, and the lock passes only at the death', async () => {
    const browser = fakeLockManager();
    const first = startWorker(browser, WORKER, { build: '1.9.1' });
    await settle();
    const second = startWorker(browser, OTHER_WORKER, { build: '1.9.2' });
    await settle();
    expect(first.core.currentSnapshot().phase).toBe('owner');
    expect(second.core.currentSnapshot().phase).toBe('waiting-for-lock');

    browser.kill({ id: WORKER });
    await settle();
    expect(second.core.currentSnapshot().phase).toBe('owner');
    expect(browser.grants()).toBe(2);
  });
});

describe('deaths are proved by locks, never by silence', () => {
  it('a tab hears the worker death only when the worker dies, and never before', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    const b = await openTab(browser, core, WORKER, TAB_B);
    await settle();
    browser.kill({ id: OLD_LEADER_TAB });
    browser.kill({ id: TAB_B });
    await settle();
    expect(a.gone()).toBe(0);

    browser.kill({ id: WORKER });
    await settle();
    expect(a.gone()).toBe(1);
    expect(b.gone()).toBe(0);
  });

  it('the welcome waits for the alive lock: a hello that arrives first is not answered before it', async () => {
    const browser = fakeLockManager();
    // Another document holds the worker's alive-lock name, so the worker's own request queues.
    holdUntilDeath(browser, OLD_LEADER_TAB, `${MLS_HOST_ALIVE_LOCK_PREFIX}worker-${WORKER}`);
    await settle();
    const { core } = startWorker(browser, WORKER, { start: false });
    const a = await openTab(browser, core, WORKER, TAB_A);
    await settle();
    expect(a.connection.snapshot()).toBeNull();

    browser.kill({ id: OLD_LEADER_TAB });
    await drain();
    expect(a.connection.snapshot()?.phase).toBe('owner');
    // Its death watch was entered after the welcome, behind the worker's hold: not granted.
    expect(a.gone()).toBe(0);
  });

  it('a worker whose alive lock is refused serves no tab: the tab is told unavailable', async () => {
    const browser = fakeLockManager();
    const refusing: HostLocks = {
      request: (name, options, callback) =>
        name.startsWith(MLS_HOST_ALIVE_LOCK_PREFIX)
          ? Promise.reject(new Error('refused'))
          : browser.locks.request(name, options, callback),
    };
    const { core } = startWorker(browser, WORKER, { locks: refusing });
    const a = await openTab(browser, core, WORKER, TAB_A);
    await expect(a.opened).rejects.toMatchObject({ reason: 'alive-lock-refused' });
    expect(browser.isHeld()).toBe(false);
  });

  it('every unanswered call is worker-gone at the death, accepted or not: none is proved unrun', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    a.drop.toTab.add('result');
    const running = actAs(TAB_A, () => a.connection.call('describe'));
    await settle();
    a.drop.toHost.add('call');
    const unsent = actAs(TAB_A, () => a.connection.call('describe'));
    await settle();
    expect(a.connection.pendingCalls()).toEqual([
      { id: 1, op: 'describe', accepted: true },
      { id: 2, op: 'describe', accepted: false },
    ]);

    browser.kill({ id: WORKER });
    await settle();
    expect(await running).toMatchObject({ ok: false, refusal: 'worker-gone' });
    expect(await unsent).toMatchObject({ ok: false, refusal: 'worker-gone' });
    expect(a.connection.pendingCalls()).toEqual([]);
  });

  it('a tab that dies leaves the worker broadcast, proved by its own lock', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    await openTab(browser, core, WORKER, TAB_B);
    await settle();
    expect(await actAs(TAB_A, () => a.connection.call('describe'))).toMatchObject({
      value: { tabs: 2 },
    });

    browser.kill({ id: TAB_B });
    await settle();
    expect(await actAs(TAB_A, () => a.connection.call('describe'))).toMatchObject({
      value: { tabs: 1 },
    });
  });

  it('a tab that closes answers its open calls tab-closed and leaves the broadcast', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    const b = await openTab(browser, core, WORKER, TAB_B);
    b.drop.toTab.add('result');
    const open = actAs(TAB_B, () => b.connection.call('describe'));
    await settle();
    actAs(TAB_B, () => b.connection.close());
    await settle();
    expect(await open).toMatchObject({ ok: false, refusal: 'tab-closed' });
    expect(await actAs(TAB_A, () => a.connection.call('describe'))).toMatchObject({
      value: { tabs: 1 },
    });
  });
});

describe('a tab is a versioned view', () => {
  it('a call is accepted then answered', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    await settle();
    const outcome = await actAs(TAB_A, () => a.connection.call('describe'));
    expect(outcome).toEqual({
      ok: true,
      value: { workerId: `worker-${WORKER}`, phase: 'owner', tabs: 1 },
    });
  });

  it('a call before the welcome is refused not-open: a tab that drew nothing acts on nothing', async () => {
    const browser = fakeLockManager();
    const { tabEnd } = portPair(WORKER, TAB_A);
    const connection = new MlsHostConnection({
      port: tabEnd,
      locks: browser.locks,
      log: () => undefined,
      tabId: 't',
      build: '1.9.1',
      accountKey: ACCOUNT,
    });
    expect(await connection.call('describe')).toMatchObject({ ok: false, refusal: 'not-open' });
  });

  it('a view-bound call made from a stale view is refused stale-view, never run', async () => {
    (VIEW_BOUND_OPS as Set<MlsHostOp>).add('describe');
    const browser = fakeLockManager();
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    const { core } = startWorker(browser, WORKER);
    const a = await openTab(browser, core, WORKER, TAB_A);
    // The tab stops hearing updates: its view stays at v0 while the worker moves to v1.
    a.drop.toTab.add('update');
    browser.kill({ id: OLD_LEADER_TAB });
    await settle();
    expect(core.currentSnapshot().version).toBe(1);
    expect(a.connection.snapshot()?.version).toBe(0);

    const outcome = await actAs(TAB_A, () => a.connection.call('describe'));
    expect(outcome).toMatchObject({ ok: false, refusal: 'stale-view' });
  });

  it('drops an update already in its snapshot quietly, and asks a snapshot on a gap', async () => {
    const sent: unknown[] = [];
    const port: HostPort = {
      onmessage: null,
      postMessage: (data) => sent.push(data),
    };
    const deliver = (data: unknown) => port.onmessage?.(asEvent(data));
    const logs: string[] = [];
    const connection = new MlsHostConnection({
      port,
      locks: fakeLockManager().locks,
      log: (line) => logs.push(line),
      tabId: 't',
      build: '1.9.1',
      accountKey: ACCOUNT,
    });
    const opened = connection.open();
    await settle();
    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'welcome',
      workerId: 'w',
      build: '1.9.1',
      aliveLock: 'canari-mls-worker-alive:w',
      snapshot: { version: 3, phase: 'owner' },
    });
    await opened;
    const phase = (p: string) => ({ kind: 'phase', phase: p });

    deliver({ protocol: MLS_HOST_PROTOCOL, kind: 'update', version: 3, change: phase('lost') });
    expect(connection.snapshot()).toEqual({ version: 3, phase: 'owner' });
    // Already held: dropped quietly - no resync asked, nothing accused.
    expect(sent.filter((m) => (m as { kind: string }).kind === 'snapshot-request')).toEqual([]);
    expect(logs.some((line) => line.includes('ERROR'))).toBe(false);

    deliver({ protocol: MLS_HOST_PROTOCOL, kind: 'update', version: 5, change: phase('lost') });
    expect(connection.snapshot()).toEqual({ version: 3, phase: 'owner' });
    expect(sent.at(-1)).toEqual({ protocol: MLS_HOST_PROTOCOL, kind: 'snapshot-request' });
    expect(logs.some((line) => line.includes('ERROR update gap'))).toBe(true);

    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'snapshot',
      snapshot: { version: 5, phase: 'lost' },
    });
    expect(connection.snapshot()).toEqual({ version: 5, phase: 'lost' });
  });

  it('an update delivered in the same turn as the welcome is applied over the welcome snapshot', async () => {
    const port: HostPort = { onmessage: null, postMessage: () => undefined };
    const deliver = (data: unknown) => port.onmessage?.(asEvent(data));
    const logs: string[] = [];
    const connection = new MlsHostConnection({
      port,
      locks: fakeLockManager().locks,
      log: (line) => logs.push(line),
      tabId: 't',
      build: '1.9.1',
      accountKey: ACCOUNT,
    });
    const opened = connection.open();
    await settle();
    // Back to back, no turn between them: `open()` has not resumed when the update lands.
    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'welcome',
      workerId: 'w',
      build: '1.9.1',
      aliveLock: 'canari-mls-worker-alive:w',
      snapshot: { version: 3, phase: 'waiting-for-lock' },
    });
    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'update',
      version: 4,
      change: { kind: 'phase', phase: 'owner' },
    });
    expect(await opened).toEqual({ version: 4, phase: 'owner' });
    expect(connection.snapshot()).toEqual({ version: 4, phase: 'owner' });
    expect(logs.some((line) => line.includes('before the welcome'))).toBe(false);
  });

  it('an accepted or a result landing after the death proof is dropped quietly, an unknown id is not', async () => {
    const browser = fakeLockManager();
    holdUntilDeath(browser, WORKER, 'canari-mls-worker-alive:w');
    const port: HostPort = { onmessage: null, postMessage: () => undefined };
    const deliver = (data: unknown) => actAs(TAB_A, () => port.onmessage?.(asEvent(data)));
    const logs: string[] = [];
    const connection = actAs(
      TAB_A,
      () =>
        new MlsHostConnection({
          port,
          locks: browser.locks,
          log: (line) => logs.push(line),
          tabId: 't',
          build: '1.9.1',
          accountKey: ACCOUNT,
        })
    );
    const opened = actAs(TAB_A, () => connection.open());
    await settle();
    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'welcome',
      workerId: 'w',
      build: '1.9.1',
      aliveLock: 'canari-mls-worker-alive:w',
      snapshot: { version: 1, phase: 'owner' },
    });
    await opened;
    const call = actAs(TAB_A, () => connection.call('describe'));
    browser.kill({ id: WORKER });
    await settle();
    expect(await call).toMatchObject({ ok: false, refusal: 'worker-gone' });

    // The port and the lock manager are not ordered: the dead worker's answers may still land.
    deliver({ protocol: MLS_HOST_PROTOCOL, kind: 'accepted', id: 1 });
    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'result',
      id: 1,
      version: 1,
      outcome: { ok: true, value: null },
    });
    expect(logs.filter((line) => line.includes('answered worker-gone already'))).toHaveLength(2);
    expect(logs.some((line) => line.includes('ERROR'))).toBe(false);

    deliver({
      protocol: MLS_HOST_PROTOCOL,
      kind: 'result',
      id: 99,
      version: 1,
      outcome: { ok: true, value: null },
    });
    expect(logs.some((line) => line.includes('ERROR result for unknown call 99'))).toBe(true);
  });

  it('a start the worker refuses releases the tab lock and the port it took', async () => {
    const browser = fakeLockManager();
    const refusing: HostLocks = {
      request: (name, options, callback) =>
        name.startsWith(MLS_HOST_ALIVE_LOCK_PREFIX)
          ? Promise.reject(new Error('refused'))
          : browser.locks.request(name, options, callback),
    };
    const { core } = startWorker(browser, WORKER, { locks: refusing });
    const { tabEnd, hostEnd } = portPair(WORKER, TAB_A);
    actAs(WORKER, () => core.connect(hostEnd));
    let portClosed = false;
    tabEnd.close = () => {
      portClosed = true;
    };

    const started = actAs(TAB_A, () =>
      startMlsHost(
        't',
        '1.9.1',
        ACCOUNT,
        {
          createWorker: () => ({ port: tabEnd, addEventListener: () => undefined }),
          locks: browser.locks,
        },
        null
      )
    );
    // The start returns at once (the boot never waits on a welcome); the refusal ends the attempt.
    for (let i = 0; i < 5; i++) await settle();
    expect(started.connection()).toBeNull();
    expect(portClosed).toBe(true);
    // The tab lock is free again: nothing of the refused start is held.
    const free = await actAs(OLD_FOLLOWER_TAB, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (lock) => lock)
    );
    expect(free).not.toBeNull();
  });

  it('the worker answers a message of another protocol with a mismatch, and runs nothing', async () => {
    const browser = fakeLockManager();
    const { core, logs } = startWorker(browser, WORKER);
    const { tabEnd, hostEnd } = portPair(WORKER, TAB_A);
    core.connect(hostEnd);
    const received: unknown[] = [];
    tabEnd.onmessage = (event) => received.push(event.data);
    hostEnd.onmessage?.(
      asEvent({
        protocol: MLS_HOST_PROTOCOL + 1,
        kind: 'call',
        id: 1,
        op: 'describe',
        args: null,
        basedOn: 0,
      })
    );
    await settle();
    expect(received).toEqual([
      {
        protocol: MLS_HOST_PROTOCOL,
        kind: 'protocol-mismatch',
        expected: MLS_HOST_PROTOCOL,
        got: MLS_HOST_PROTOCOL + 1,
      },
    ]);
    expect(logs.some((line) => line.includes('ERROR protocol mismatch'))).toBe(true);
  });
});

describe('a deploy window ends on the build the server serves now, never on an order of versions', () => {
  const THIRD_WORKER = 902;
  /** Channel messages are tasks and lock grants microtasks: run both until nothing moves. */
  async function settleAll(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      await deliverBroadcasts();
      await drain();
    }
  }

  it('a worker whose build is not served never queues for the locks', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b2' };
    const owner = startWorker(browser, WORKER, { build: 'b2', server });
    await settleAll();
    const stale = startWorker(browser, OTHER_WORKER, { build: 'b1', server });
    const tab = await openTab(browser, stale.core, OTHER_WORKER, TAB_B, 'b1');
    await settleAll();
    expect(stale.core.currentSnapshot().phase).toBe('superseded');
    expect(tab.connection.snapshot()?.phase).toBe('superseded');
    expect(owner.core.currentSnapshot().phase).toBe('owner');
    expect(browser.queued()).toBe(0);
    expect(browser.grants()).toBe(1);
  });

  it('a stale worker alone never takes the free locks: nobody owns rather than a stale build', async () => {
    const browser = fakeLockManager();
    const stale = startWorker(browser, WORKER, { build: 'b1', server: { build: 'b2' } });
    await settleAll();
    expect(stale.core.currentSnapshot().phase).toBe('superseded');
    expect(browser.isHeld()).toBe(false);
    expect(browser.grants()).toBe(0);
  });

  it('a served waiter that spoke before anyone owned is heard by the first owner, through its answer', async () => {
    const browser = fakeLockManager();
    // `early` cannot read the server until it owns; `fresh` reads b2 from the start.
    const earlyServer: Server = { build: null };
    const server: Server = { build: 'b2' };
    // An old build's leader tab: holds both locks and hears nothing on the channel.
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_SERVING_LOCK);
    const early = startWorker(browser, WORKER, {
      build: 'b1',
      server: earlyServer,
      accountKey: 'account-2',
    });
    await settleAll();
    // `fresh` queues behind `early` and announces to a channel where nobody owns: unheard.
    const fresh = startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    expect(early.core.currentSnapshot().phase).toBe('waiting-for-lock');
    expect(fresh.core.currentSnapshot().phase).toBe('waiting-for-lock');

    // The old tab closes: `early` is granted, cannot read the server, owns, and announces it.
    browser.kill({ id: OLD_LEADER_TAB });
    await drain();
    expect(early.core.currentSnapshot().phase).toBe('owner');
    // Its next read succeeds: only `fresh`'s ANSWER to the owner announcement can carry it there.
    earlyServer.build = 'b2';
    await settleAll();
    expect(early.core.currentSnapshot().phase).toBe('retired');
    expect(fresh.core.currentSnapshot().phase).toBe('owner');
  });

  it('after a deploy, the owner of the old build retires to a waiter of the served one', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    const old = startWorker(browser, WORKER, { build: 'b1', server });
    const tab = await openTab(browser, old.core, WORKER, TAB_A, 'b1');
    await settleAll();
    expect(tab.connection.snapshot()?.phase).toBe('owner');

    server.build = 'b2';
    const fresh = startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    expect(old.core.currentSnapshot().phase).toBe('retired');
    expect(tab.connection.snapshot()).toEqual({ version: 3, phase: 'retired' });
    expect(fresh.core.currentSnapshot().phase).toBe('owner');
    expect(browser.serving()).toBe(true);
  });

  it('after a ROLLBACK, the owner of the newer build retires to the older served one', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b2' };
    const newer = startWorker(browser, WORKER, { build: 'b2', server });
    await settleAll();
    server.build = 'b1';
    const rolledBack = startWorker(browser, OTHER_WORKER, { build: 'b1', server });
    await settleAll();
    expect(newer.core.currentSnapshot().phase).toBe('retired');
    expect(rolledBack.core.currentSnapshot().phase).toBe('owner');
  });

  it('a stale waiter queued ahead of the served one never owns: the lock reaches the served build', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    const owner = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    // Queued while b1 is still served: a second worker of the same build (another account).
    const twin = startWorker(browser, OTHER_WORKER, {
      build: 'b1',
      server,
      accountKey: 'account-2',
    });
    await settleAll();
    expect(twin.core.currentSnapshot().phase).toBe('waiting-for-lock');
    // Deploy b2; its worker queues behind the twin, which the FIFO queue serves first.
    server.build = 'b2';
    const fresh = startWorker(browser, THIRD_WORKER, { build: 'b2', server });
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('retired');
    // The twin was granted the lock first, read that the server now serves b2, and stood down.
    expect(twin.core.currentSnapshot().phase).toBe('superseded');
    expect(
      twin.logs.some((line) => line.includes('owner lock granted, but the server serves b2'))
    ).toBe(true);
    expect(fresh.core.currentSnapshot().phase).toBe('owner');
  });

  it('the same served build never displaces the owner, whatever the account', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    const owner = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    const other = startWorker(browser, OTHER_WORKER, {
      build: 'b1',
      server,
      accountKey: 'account-2',
    });
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('owner');
    expect(other.core.currentSnapshot().phase).toBe('waiting-for-lock');
    expect(owner.logs.some((line) => line.includes('neither displaces'))).toBe(true);
  });

  it('a waiter told it is superseded checks the served build itself: a dead or stale word does not move it', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    const waiter = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    const liar = actAs(OLD_FOLLOWER_TAB, () => new FakeBroadcastChannel(MLS_HOST_CHANNEL));
    const superseded = { kind: 'superseded', to: `worker-${WORKER}`, workerId: 'x', build: 'b0' };
    actAs(OLD_FOLLOWER_TAB, () => liar.postMessage(superseded));
    await settleAll();
    expect(waiter.core.currentSnapshot().phase).toBe('waiting-for-lock');

    server.build = 'b2';
    actAs(OLD_FOLLOWER_TAB, () => liar.postMessage(superseded));
    await settleAll();
    expect(waiter.core.currentSnapshot().phase).toBe('superseded');
    expect(browser.queued()).toBe(0);
  });

  it('a worker that never queued says nothing on the channel, so no owner can retire to it', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_SERVING_LOCK);
    const refusing: HostLocks = {
      request: (name, options, callback) =>
        name.startsWith(MLS_HOST_ALIVE_LOCK_PREFIX)
          ? Promise.reject(new Error('refused'))
          : browser.locks.request(name, options, callback),
    };
    const broken = startWorker(browser, OTHER_WORKER, { build: 'b2', server, locks: refusing });
    const listener = actAs(THIRD_WORKER, () => new FakeBroadcastChannel(MLS_HOST_CHANNEL));
    const heard: unknown[] = [];
    listener.addEventListener('message', (event) => heard.push(event.data));
    const owner = startWorker(browser, WORKER, { build: 'b1', server });
    browser.kill({ id: OLD_LEADER_TAB });
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('owner');
    expect(broken.core.currentSnapshot().phase).toBe('waiting-for-lock');
    expect(
      heard.filter((m) => (m as { workerId: string }).workerId === `worker-${OTHER_WORKER}`)
    ).toEqual([]);
  });

  it('the served build unreadable decides nothing, and the next event asks again: a new tab, or back online', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: null };
    const owner = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    const other = startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('owner');
    expect(other.core.currentSnapshot().phase).toBe('waiting-for-lock');
    expect(owner.logs.some((line) => line.includes('served build unreadable, kept'))).toBe(true);

    // The server answers again; nothing has happened yet, so nothing has moved.
    server.build = 'b2';
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('owner');
    // A new tab of the waiting build is the event that asks again.
    await openTab(browser, other.core, OTHER_WORKER, TAB_B, 'b2');
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('retired');
    expect(other.core.currentSnapshot().phase).toBe('owner');
  });

  it('back online, an owner asks again and a served waiter answers it', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: null };
    const owner = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    const other = startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    server.build = 'b2';
    actAs(WORKER, () => owner.core.nudge('online'));
    await settleAll();
    expect(owner.core.currentSnapshot().phase).toBe('retired');
    expect(other.core.currentSnapshot().phase).toBe('owner');
  });

  it('a tab of another build is refused: each build is its own worker', async () => {
    const browser = fakeLockManager();
    const { core } = startWorker(browser, WORKER, { build: 'b1' });
    const tab = await openTab(browser, core, WORKER, TAB_A, 'b0');
    const refused = await tab.opened.catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MlsHostUnavailableError);
    expect((refused as MlsHostUnavailableError).reason).toBe('other-build');
  });

  it('a new owner that dies mid hand-over leaves the lock to the next served worker, not to the retired one', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    const old = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    server.build = 'b2';
    startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    expect(old.core.currentSnapshot().phase).toBe('retired');
    browser.kill({ id: OTHER_WORKER });
    await settleAll();
    expect(browser.isHeld()).toBe(false);
    // The next tab of the served build starts a fresh worker, which owns.
    const next = startWorker(browser, THIRD_WORKER, { build: 'b2', server });
    await settleAll();
    expect(next.core.currentSnapshot().phase).toBe('owner');
    expect(old.core.currentSnapshot().phase).toBe('retired');
  });

  it('an old election tab queued at a retire takes the lead first: the served worker waits behind it (the first deploy)', async () => {
    const browser = fakeLockManager();
    const server: Server = { build: 'b1' };
    const old = startWorker(browser, WORKER, { build: 'b1', server });
    await settleAll();
    holdUntilDeath(browser, OLD_LEADER_TAB, MLS_STATE_OWNER_LOCK);
    server.build = 'b2';
    const fresh = startWorker(browser, OTHER_WORKER, { build: 'b2', server });
    await settleAll();
    expect(old.core.currentSnapshot().phase).toBe('retired');
    expect(fresh.core.currentSnapshot().phase).toBe('waiting-for-lock');
    browser.kill({ id: OLD_LEADER_TAB });
    await settleAll();
    expect(fresh.core.currentSnapshot().phase).toBe('owner');
  });
});

describe('one worker per account', () => {
  it('the worker name carries the account, and reads back to it', () => {
    expect(mlsHostWorkerName('account-7')).toBe('canari-mls:account-7');
    expect(accountKeyOfWorkerName(mlsHostWorkerName('account-7'))).toBe('account-7');
    expect(accountKeyOfWorkerName('canari-mls')).toBeNull();
    expect(accountKeyOfWorkerName('canari-mls:')).toBeNull();
  });

  it('a tab of another account is refused, and never welcomed with this account state', async () => {
    const browser = fakeLockManager();
    const { core, logs } = startWorker(browser, WORKER);
    const { tabEnd, hostEnd } = portPair(WORKER, TAB_A);
    actAs(WORKER, () => core.connect(hostEnd));
    const stranger = actAs(
      TAB_A,
      () =>
        new MlsHostConnection({
          port: tabEnd,
          locks: browser.locks,
          log: () => undefined,
          tabId: 'stranger',
          build: '1.9.1',
          accountKey: 'account-2',
        })
    );
    const refused = await actAs(TAB_A, () => stranger.open()).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MlsHostUnavailableError);
    expect((refused as MlsHostUnavailableError).reason).toBe('other-account');
    expect(stranger.snapshot()).toBeNull();
    expect(
      logs.some((line) => line.includes('ERROR hello tab=stranger is of another account'))
    ).toBe(true);
    expect(logs.some((line) => line.includes('account-2'))).toBe(false);
  });
});

describe('the capability, chosen once at boot from the engine', () => {
  const engine = { tauri: false, sharedWorker: true, webLocks: true, compiled: true };

  it.each([
    [{ ...engine, tauri: true }, 'single-webview'],
    [{ ...engine, sharedWorker: false }, 'tab-election'],
    [{ ...engine, webLocks: false }, 'tab-election'],
    [{ ...engine, compiled: false }, 'tab-election'],
    [engine, 'shared-worker'],
  ] as const)('%o -> %s', (facts, capability) => {
    expect(chooseMlsHostCapability(facts).capability).toBe(capability);
  });
});
