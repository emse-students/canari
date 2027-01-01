import { MlsHostCore } from '$lib/mls-client/mlsHost/mlsHostCore';
import { createMlsHostServiceRunner } from '$lib/mls-client/mlsHost/mlsHostService';
import { inlinePageWorkers } from '$lib/mls-client/mlsInlineWorkers';
import { aliasWindowToGlobal } from '$lib/mls-client/workerWindowAlias';
import {
  flushWorkerCheckpoint,
  forgetWorkerPersister,
  settleWorkerLeadHolds,
} from '$lib/mls-client/mlsHost/mlsHostCheckpoint';
import { setTabSignalTransport } from '$lib/mls-client/tabSignalRelay';
import { createWorkerServiceEnvironment } from '$lib/mls-client/mlsHost/workerServiceEnvironment';
import { PresenceBridge } from '$lib/mls-client/mlsHost/workerPresenceBridge';
import { registerPresenceSink } from '$lib/stores/presenceSink';
import { readServedVersion } from '$lib/utils/staleBuild';
import {
  MLS_HOST_CHANNEL,
  MLS_HOST_PROTOCOL,
  accountKeyOfWorkerName,
  type HostChannel,
  type HostLocks,
  type HostPort,
} from '$lib/mls-client/mlsHost/mlsHostProtocol';

/**
 * The browser-wide MLS worker's entry: wires the scope's `connect` event to {@link MlsHostCore}.
 * Slices 1 and 2 of docs/wiki/frontend/mls-shared-worker.md: the locks, the versioned snapshot, the
 * deploy-window order and the account binding. Slice 3, pull request 2: it hosts the real
 * `WebMlsService`, built at the first `mls` call once this worker OWNS the state, its three page
 * workers run inline (a shared worker cannot nest a worker). Started by `mlsHostStart.ts` only,
 * under `SHARED_WORKER_MLS_COMPILED`.
 */

type SharedScope = typeof globalThis & {
  name?: string;
  onconnect: ((event: { ports: readonly HostPort[] }) => void) | null;
};

const scope = globalThis as SharedScope;

/**
 * Built at the first `connect`, never at load: a worker is only ever created by a tab that
 * connects, so the two are the same instant in a browser, and loading the module stays free of side
 * effects (workerScope.test.ts loads it bare). `null` after a refusal, which is said once.
 */
let core: MlsHostCore | null | undefined;

/** The core, or `null` when this scope cannot host one (each refusal accused at error). */
function hostCore(): MlsHostCore | null {
  if (core !== undefined) return core;
  // The capability (`mlsHostCapability.ts`) starts this worker only where Web Locks exist, so a
  // scope without them is a defect: a host that cannot prove one writer must not hold the state.
  const locks = (globalThis.navigator as Navigator | undefined)?.locks as unknown as
    | HostLocks
    | undefined;
  // The account is the worker's own name (`mlsHostWorkerName`): a worker not named for one serves
  // nobody rather than guess whose state it holds.
  const accountKey = accountKeyOfWorkerName(scope.name ?? '');
  // The build is compiled in (`vite.config.js`, `VITE_WEB_BUILD`): a bundle without it cannot say
  // which build it is, so it cannot take part in the served-build decision.
  const build = import.meta.env.VITE_WEB_BUILD;
  if (!locks || !accountKey || !build) {
    const why = !locks
      ? 'no Web Locks in this worker scope'
      : !accountKey
        ? 'the worker was not named for an account'
        : 'the bundle names no build';
    console.error(`[MLS-HOST] ERROR not serving: ${why}`);
    core = null;
    return core;
  }
  // Some generated WASM glue references `window`; a shared worker scope has none.
  aliasWindowToGlobal();
  // THE WORKER HOLDS THE GATEWAY SOCKET AND NO PRESENCE STORE: the bridge is the sink its push
  // frames reach, and hands them to every tab (`workerPresenceBridge.ts`). Registered before the
  // service exists, so no frame of the first hello is dropped.
  const presenceBridge = new PresenceBridge({
    log: (line) => console.log(line),
    broadcast: (event) => {
      if (core) core.broadcastPresence(event);
      else console.error('[MLS-HOST] ERROR a presence event was produced with no host to tell');
    },
  });
  registerPresenceSink(presenceBridge.sink());
  core = new MlsHostCore({
    locks,
    log: (line) => console.log(line),
    // Every target engine has `randomUUID` in a secure-context worker.
    workerId: crypto.randomUUID(),
    build,
    accountKey,
    channel: new BroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
    // The same fact the stale-build recovery reads: the build the server serves now.
    readServedBuild: () => readServedVersion(fetch, '/_app/version.json'),
    presence: presenceBridge,
    service: createMlsHostServiceRunner({
      // Imported at the first `mls` call, once this worker owns the state: loading this script, and
      // a worker that only waits for the lock, never evaluate the client's module graph.
      create: async () => {
        const { WebMlsService } = await import('$lib/services/WebMlsService');
        // THE SERVICE ASKS ITS DOCUMENT for a toast, the reachability and a group label refresh (it
        // imports no page store): here each is reported to the attached tabs, and reachability is the
        // worker's own. Handed at construction, never installed globally.
        const environment = createWorkerServiceEnvironment(
          (effect) => {
            if (core) core.broadcastEffect(effect);
            else console.error('[MLS-HOST] ERROR an effect was reported with no host to tell');
          },
          (line) => console.log(line)
        );
        return new WebMlsService(environment, inlinePageWorkers());
      },
      log: (line) => console.log(line),
      // The final checkpoint of a hand-over, and the flush at the last tab's departure: the
      // worker's counterpart of the page's `pagehide` flush (`mlsStatePersisterLifecycle.ts`).
      flushCheckpoint: flushWorkerCheckpoint,
      afterDestroy: forgetWorkerPersister,
      settleLeadHolds: settleWorkerLeadHolds,
    }),
  });
  const host = core;
  // THE WORKER HOLDS THE SOCKET, so no tab does: its signals (a socket open, a live game's frame)
  // go to every attached tab over the ports, not over the tabs' BroadcastChannel (`tabSignalRelay`).
  setTabSignalTransport({
    send: (signal) => host.broadcastSignal(signal),
    // A worker is told of no signal: it is their source.
    listen: () => undefined,
  });
  // Back online is a fact worth asking the hand-over again on: a read that failed offline is retaken.
  scope.addEventListener('online', () => host.nudge('online'));
  return core;
}

scope.onconnect = (event) => {
  const port = event.ports[0];
  if (!port) {
    console.error('[MLS-HOST] ERROR connect event with no port');
    return;
  }
  const host = hostCore();
  if (host) {
    host.connect(port);
    return;
  }
  // Answered rather than left silent: a tab whose hello nobody answers would wait for ever.
  port.onmessage = () =>
    port.postMessage({ protocol: MLS_HOST_PROTOCOL, kind: 'unavailable', reason: 'not-hostable' });
  port.start?.();
};
