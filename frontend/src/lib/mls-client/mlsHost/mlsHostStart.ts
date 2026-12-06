import MlsHostWorker from '$lib/workers/mlsHost.sharedworker?sharedworker';
import { appendLog } from '$lib/utils/sessionLog';
import { MlsHostConnection } from './mlsHostConnection';
import { mlsHostWorkerName, type HostLocks, type HostPort } from './mlsHostProtocol';

/** The slice of a `SharedWorker` the start needs: its port, and its load-failure event. */
export interface MlsHostWorkerHandle {
  port: HostPort;
  addEventListener(type: 'error', listener: (event: Event) => void): void;
}

/** What the start reaches in the browser; injected by tests, the browser's own by default. */
export interface MlsHostStartDeps {
  /** Starts (or attaches to) the worker of one account: its `name` is the account binding. */
  createWorker: (accountKey: string) => MlsHostWorkerHandle;
  locks: HostLocks;
}

const browserDeps = (): MlsHostStartDeps => ({
  createWorker: (accountKey) =>
    new MlsHostWorker({ name: mlsHostWorkerName(accountKey) }) as MlsHostWorkerHandle,
  locks: navigator.locks as unknown as HostLocks,
});

/**
 * Starts (or attaches to) the browser-wide MLS worker and opens this tab's view over it.
 *
 * Only for a document whose capability is `shared-worker` (`mlsHostCapability.ts`). NOT CALLED BY
 * THE BOOT IN SLICE 1 (docs/wiki/frontend/mls-shared-worker.md#the-slices): a worker that takes the
 * state owner lock while the tabs still run their own election would leave every tab a follower of
 * no one, so the boot calls this in the slice that moves the MLS client into the worker.
 *
 * A worker that fails to start or refuses this tab is accused at error, what the open took (this
 * tab's lock, the port) is released, and the promise rejects: on an engine that has a
 * `SharedWorker`, that is a defect, never a reason to switch to the tab model.
 */
export async function startMlsHost(
  tabId: string,
  build: string,
  accountKey: string,
  deps: MlsHostStartDeps = browserDeps()
): Promise<MlsHostConnection> {
  appendLog(`[MLS-HOST] starting the worker for tab ${tabId}`);
  const worker = deps.createWorker(accountKey);
  worker.addEventListener('error', (event) => {
    appendLog(
      `[MLS-HOST] ERROR the worker failed to start: ${String((event as ErrorEvent).message ?? event.type)}`
    );
  });
  const connection = new MlsHostConnection({
    port: worker.port,
    locks: deps.locks,
    log: appendLog,
    tabId,
    build,
    accountKey,
  });
  try {
    await connection.open();
  } catch (error) {
    appendLog(`[MLS-HOST] ERROR the worker refused this tab: ${String(error)}`);
    // Release what the open took, or the refusal leaks this tab's lock and the port.
    connection.close();
    throw error;
  }
  return connection;
}
