import { MlsHostCore } from '$lib/mls-client/mlsHost/mlsHostCore';
import type { HostLocks, HostPort } from '$lib/mls-client/mlsHost/mlsHostProtocol';

/**
 * The browser-wide MLS worker's entry: wires the scope's `connect` event to {@link MlsHostCore}.
 * Slice 1 of docs/wiki/frontend/mls-shared-worker.md: the locks and the versioned snapshot, no MLS
 * client yet. Started by `mlsHostStart.ts` only, under `SHARED_WORKER_MLS_COMPILED`.
 */

type SharedScope = typeof globalThis & {
  onconnect: ((event: { ports: readonly HostPort[] }) => void) | null;
};

const scope = globalThis as SharedScope;
// Every target engine has `randomUUID` in a secure-context worker: a missing one throws at load,
// which the starting tab hears as the worker's `error` event.
const workerId = crypto.randomUUID();

// The capability (`mlsHostCapability.ts`) starts this worker only where Web Locks exist, so a scope
// without them is a defect: accused, and no tab is served - a host that cannot prove one writer
// must not hold the state.
const locks = (globalThis.navigator as Navigator | undefined)?.locks as unknown as
  | HostLocks
  | undefined;
if (!locks) console.error('[MLS-HOST] ERROR no Web Locks in this worker scope: not serving');

const core = locks
  ? new MlsHostCore({
      locks,
      log: (line) => console.log(line),
      workerId,
      build: import.meta.env.VITE_APP_VERSION ?? 'unknown',
    })
  : null;
// Nothing is taken at load: the first tab's `hello` starts the core (its locks, then ownership).
// A worker is only ever created by a tab that connects, so the two are the same instant in a
// browser, and loading the module stays free of side effects (workerScope.test.ts loads it bare).

scope.onconnect = (event) => {
  const port = event.ports[0];
  if (!port || !core) {
    console.error(`[MLS-HOST] ERROR connect refused: ${port ? 'no Web Locks' : 'no port'}`);
    return;
  }
  core.connect(port);
};
