/**
 * THE GATE OF SLICE 3: a worker that dies before its welcome (docs/wiki/frontend/mls-shared-worker.md,
 * "A worker that dies BEFORE its welcome"). No event proves that death, so the tab attaches again on
 * its own events - and the first welcome wins. Every context is a document of the shared lock model
 * (`fakeLockManager`), so a kill is a browser's kill. Nothing reads a clock.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  FakeBroadcastChannel,
  actAs,
  deliverBroadcasts,
  fakeLockManager,
  settle,
} from '../tabLeaderDocuments.test-helper';
import {
  MlsHostAttachment,
  type AttachTriggerTargets,
  type MlsHostWorkerHandle,
} from './mlsHostAttach';
import { MlsHostConnection, MlsHostUnavailableError } from './mlsHostConnection';
import { MlsHostCore } from './mlsHostCore';
import {
  MLS_HOST_CHANNEL,
  MLS_HOST_TAB_LOCK_PREFIX,
  type HostChannel,
  type HostLocks,
  type HostPort,
} from './mlsHostProtocol';

const TAB = 1;
const WORKER_A = 900;
const WORKER_B = 901;
const OTHER = 800;
const BUILD = 'b1';
const ACCOUNT = 'account-1';

type Browser = ReturnType<typeof fakeLockManager>;

/** A port pair between a worker document and the tab, delivered in order, as each document. */
function portPair(hostDoc: number, tabDoc: number) {
  const ends: { host: HostPort | null; tab: HostPort | null } = { host: null, tab: null };
  const make = (to: 'host' | 'tab', doc: number): HostPort => ({
    onmessage: null,
    postMessage(data: unknown) {
      queueMicrotask(() => actAs(doc, () => ends[to]?.onmessage?.({ data } as MessageEvent)));
    },
  });
  ends.tab = make('host', hostDoc);
  ends.host = make('tab', tabDoc);
  return { tabEnd: ends.tab, hostEnd: ends.host };
}

function liveWorker(browser: Browser, doc: number, locks?: HostLocks): MlsHostCore {
  return actAs(
    doc,
    () =>
      new MlsHostCore({
        locks: locks ?? browser.locks,
        log: () => undefined,
        workerId: `worker-${doc}`,
        build: BUILD,
        accountKey: ACCOUNT,
        channel: new FakeBroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
        readServedBuild: async () => BUILD,
      })
  );
}

/** A worker instance the browser killed before it ran: its port swallows everything. */
function deadHandle(): MlsHostWorkerHandle {
  return {
    port: { onmessage: null, postMessage: () => undefined },
    addEventListener: () => undefined,
  };
}

/** A handle on a live worker instance: the port is connected to its core, as `onconnect` does. */
function liveHandle(core: MlsHostCore, workerDoc: number): MlsHostWorkerHandle {
  const { tabEnd, hostEnd } = portPair(workerDoc, TAB);
  actAs(workerDoc, () => core.connect(hostEnd));
  return { port: tabEnd, addEventListener: () => undefined };
}

/** The page events a tab listens to, fired by the test. */
function pageEvents() {
  const listeners = new Map<string, Array<() => void>>();
  const target = {
    addEventListener: (type: string, fn: () => void, options?: { signal?: AbortSignal }) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      options?.signal?.addEventListener('abort', () =>
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((f) => f !== fn)
        )
      );
    },
  };
  const document = { ...target, visibilityState: 'hidden' as DocumentVisibilityState };
  return {
    targets: { document, window: target } as unknown as AttachTriggerTargets,
    /** How many listeners are still installed, over every event type. */
    listening: () => [...listeners.values()].reduce((sum, list) => sum + list.length, 0),
    fire(type: string, visibility?: DocumentVisibilityState) {
      if (visibility) document.visibilityState = visibility;
      actAs(TAB, () => (listeners.get(type) ?? []).forEach((fn) => fn()));
    },
  };
}

async function settleAll(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await deliverBroadcasts();
    for (let j = 0; j < 5; j++) await settle();
  }
}

function attachmentWith(browser: Browser, handles: Array<() => MlsHostWorkerHandle>) {
  const logs: string[] = [];
  let created = 0;
  const attachment = new MlsHostAttachment({
    tabId: 't',
    build: BUILD,
    accountKey: ACCOUNT,
    locks: browser.locks,
    log: (line) => logs.push(line),
    createWorker: () => {
      const next = handles[Math.min(created, handles.length - 1)];
      created += 1;
      return next();
    },
  });
  return { attachment, logs, created: () => created };
}

afterEach(() => FakeBroadcastChannel.reset());

describe('a worker killed before its welcome is recovered by the next event, never by a timer', () => {
  it('the tab attaches again when it comes back to the foreground, and the first welcome wins', async () => {
    const browser = fakeLockManager();
    const live = liveWorker(browser, WORKER_B);
    const { attachment, created } = attachmentWith(browser, [
      deadHandle,
      () => liveHandle(live, WORKER_B),
    ]);
    const page = pageEvents();
    attachment.installTriggers(page.targets);

    const boot = actAs(TAB, () => attachment.attach('boot'));
    await settleAll();
    // The instance died before saying anything: nothing to wait on, nothing waited for.
    expect(attachment.connection()).toBeNull();

    page.fire('visibilitychange', 'visible');
    await settleAll();
    const view = await boot;
    expect(view).toBe(attachment.connection());
    expect(view.snapshot()?.phase).toBe('owner');
    expect(created()).toBe(2);
    // The dead attempt was closed: its own tab lock is free again.
    const free = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (l) => l)
    );
    expect(free).not.toBeNull();
  });

  it('pageshow and online attach too; hidden does not', async () => {
    const browser = fakeLockManager();
    const { attachment, created } = attachmentWith(browser, [deadHandle]);
    const page = pageEvents();
    attachment.installTriggers(page.targets);
    page.fire('visibilitychange', 'hidden');
    expect(created()).toBe(0);
    page.fire('pageshow');
    page.fire('online');
    expect(created()).toBe(2);
  });

  it('a new attempt replaces the pending one and carries its gestures: one attempt in flight', async () => {
    const browser = fakeLockManager();
    const live = liveWorker(browser, WORKER_B);
    const { attachment } = attachmentWith(browser, [
      deadHandle,
      deadHandle,
      () => liveHandle(live, WORKER_B),
    ]);
    const boot = actAs(TAB, () => attachment.attach('boot'));
    await settleAll();
    void actAs(TAB, () => attachment.attach('visible')).catch(() => undefined);
    await settleAll();
    // The first pending attempt was replaced: its own tab lock is already free.
    const firstFree = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (l) => l)
    );
    expect(firstFree).not.toBeNull();
    const gesture = actAs(TAB, () => attachment.attach('gesture'));
    await settleAll();
    // The boot gesture, carried over twice, is answered by the view the third attempt opened.
    expect(await boot).toBe(await gesture);
    const secondFree = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:2`, { ifAvailable: true }, (l) => l)
    );
    expect(secondFree).not.toBeNull();
  });

  it('a tab with a view open starts no attempt on an event', async () => {
    const browser = fakeLockManager();
    const live = liveWorker(browser, WORKER_A);
    const { attachment, created } = attachmentWith(browser, [() => liveHandle(live, WORKER_A)]);
    await actAs(TAB, () => attachment.attach('boot'));
    await actAs(TAB, () => attachment.attach('visible'));
    expect(created()).toBe(1);
  });

  it('a worker proved dead after its welcome closes the view, and the next event attaches - never a loop', async () => {
    const browser = fakeLockManager();
    const first = liveWorker(browser, WORKER_A);
    const second = liveWorker(browser, WORKER_B);
    const { attachment, created } = attachmentWith(browser, [
      () => liveHandle(first, WORKER_A),
      () => liveHandle(second, WORKER_B),
    ]);
    const page = pageEvents();
    attachment.installTriggers(page.targets);
    const view = await actAs(TAB, () => attachment.attach('boot'));
    await settleAll();
    browser.kill({ id: WORKER_A });
    await settleAll();
    // Proved dead: the view is closed and its own tab lock released, and nothing starts by itself.
    expect(attachment.connection()).toBeNull();
    expect(created()).toBe(1);
    const free = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (l) => l)
    );
    expect(free).not.toBeNull();

    page.fire('visibilitychange', 'visible');
    await settleAll();
    expect(created()).toBe(2);
    expect(attachment.connection()).not.toBe(view);
    expect(attachment.connection()?.snapshot()?.phase).toBe('owner');
  });

  it('a worker script that fails to load ends its attempt at once: lock released, gesture answered', async () => {
    const browser = fakeLockManager();
    const hooks: { fireError?: () => void } = {};
    const failing = (): MlsHostWorkerHandle => ({
      port: { onmessage: null, postMessage: () => undefined },
      addEventListener: (_type, listener) => {
        hooks.fireError = () => listener(new Event('error'));
      },
    });
    const { attachment } = attachmentWith(browser, [failing]);
    const asked = actAs(TAB, () => attachment.attach('gesture')).catch((e: unknown) => e);
    await settleAll();
    hooks.fireError?.();
    const answer = await asked;
    expect((answer as MlsHostUnavailableError).reason).toBe('worker-failed-to-load');
    await settle();
    const free = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (l) => l)
    );
    expect(free).not.toBeNull();
  });

  it('a hung attempt never swallows a later refusal: each gesture is answered for its own attempt', async () => {
    const browser = fakeLockManager();
    const refusing: HostLocks = {
      request: (name, options, callback) =>
        name.startsWith('canari-mls-worker-alive:')
          ? Promise.reject(new Error('refused'))
          : browser.locks.request(name, options, callback),
    };
    const broken = liveWorker(browser, WORKER_B, refusing);
    const { attachment } = attachmentWith(browser, [
      deadHandle,
      () => liveHandle(broken, WORKER_B),
    ]);
    void actAs(TAB, () => attachment.attach('boot')).catch(() => undefined);
    await settleAll();
    const second = await actAs(TAB, () => attachment.attach('gesture')).catch((e: unknown) => e);
    expect((second as MlsHostUnavailableError).reason).toBe('alive-lock-refused');
  });

  it('every attempt refused answers the waiting gesture; the next event tries again', async () => {
    const browser = fakeLockManager();
    const refusing: HostLocks = {
      request: (name, options, callback) =>
        name.startsWith('canari-mls-worker-alive:')
          ? Promise.reject(new Error('refused'))
          : browser.locks.request(name, options, callback),
    };
    const broken = liveWorker(browser, WORKER_A, refusing);
    const live = liveWorker(browser, WORKER_B);
    const { attachment } = attachmentWith(browser, [
      () => liveHandle(broken, WORKER_A),
      () => liveHandle(live, WORKER_B),
    ]);
    const refused = await actAs(TAB, () => attachment.attach('boot')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MlsHostUnavailableError);
    expect((refused as MlsHostUnavailableError).reason).toBe('alive-lock-refused');
    const view = await actAs(TAB, () => attachment.attach('visible'));
    expect(view.snapshot()?.phase).toBe('owner');
  });

  it('detach closes every attempt, answers the waiting gesture and removes the triggers', async () => {
    const browser = fakeLockManager();
    const { attachment, created } = attachmentWith(browser, [deadHandle]);
    const page = pageEvents();
    attachment.installTriggers(page.targets);
    const waiting = actAs(TAB, () => attachment.attach('boot')).catch((e: unknown) => e);
    await settleAll();
    attachment.detach();
    const answer = await waiting;
    expect((answer as MlsHostUnavailableError).reason).toBe('closed');
    await settle();
    // The triggers went with it: no listener is left, and an event after the detach starts nothing.
    expect(page.listening()).toBe(0);
    page.fire('visibilitychange', 'visible');
    expect(created()).toBe(1);
    const free = await actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:1`, { ifAvailable: true }, (l) => l)
    );
    expect(free).not.toBeNull();
  });
});

describe('a closed attempt leaves nothing pending and says nothing', () => {
  function connectionOn(browser: Browser, sent: unknown[]) {
    const port: HostPort = { onmessage: null, postMessage: (data) => sent.push(data) };
    return actAs(
      TAB,
      () =>
        new MlsHostConnection({
          port,
          locks: browser.locks,
          log: () => undefined,
          tabId: 't:9',
          build: BUILD,
          accountKey: ACCOUNT,
        })
    );
  }

  it('a close while the welcome is awaited refuses the open as closed', async () => {
    const browser = fakeLockManager();
    const sent: unknown[] = [];
    const connection = connectionOn(browser, sent);
    const opened = actAs(TAB, () => connection.open()).catch((e: unknown) => e);
    await settleAll();
    expect(sent.some((m) => (m as { kind: string }).kind === 'hello')).toBe(true);
    connection.close();
    expect(((await opened) as MlsHostUnavailableError).reason).toBe('closed');
  });

  it('a close while the open still waits for its own lock sends no hello and lets the lock go', async () => {
    const browser = fakeLockManager();
    void actAs(OTHER, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:9`, {}, () => new Promise(() => {}))
    );
    await settle();
    const sent: unknown[] = [];
    const connection = connectionOn(browser, sent);
    const opened = actAs(TAB, () => connection.open()).catch((e: unknown) => e);
    await settle();
    connection.close();
    browser.kill({ id: OTHER });
    await settleAll();
    expect(((await opened) as MlsHostUnavailableError).reason).toBe('closed');
    expect(sent.filter((m) => (m as { kind: string }).kind === 'hello')).toEqual([]);
    const free = await actAs(WORKER_A, () =>
      browser.locks.request(`${MLS_HOST_TAB_LOCK_PREFIX}t:9`, { ifAvailable: true }, (l) => l)
    );
    expect(free).not.toBeNull();
  });
});
