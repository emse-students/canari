import MlsHostWorker from '$lib/workers/mlsHost.sharedworker?sharedworker';
import { appendLog } from '$lib/utils/sessionLog';
import { MlsHostConnection } from './mlsHostConnection';
import { MLS_HOST_WORKER_NAME, type HostLocks } from './mlsHostProtocol';

/**
 * Starts (or attaches to) the browser-wide MLS worker and opens this tab's view over it.
 *
 * Only for a document whose capability is `shared-worker` (`mlsHostCapability.ts`). NOT CALLED BY
 * THE BOOT IN SLICE 1 (docs/wiki/frontend/mls-shared-worker.md#the-slices): a worker that takes the
 * state owner lock while the tabs still run their own election would leave every tab a follower of
 * no one, so the boot calls this in the slice that moves the MLS client into the worker.
 *
 * A worker that fails to start is accused at error and the promise rejects: on an engine that has a
 * `SharedWorker`, that is a defect, never a reason to switch to the tab model.
 */
export async function startMlsHost(tabId: string, build: string): Promise<MlsHostConnection> {
  appendLog(`[MLS-HOST] starting the worker for tab ${tabId}`);
  const worker = new MlsHostWorker({ name: MLS_HOST_WORKER_NAME });
  worker.addEventListener('error', (event) => {
    appendLog(
      `[MLS-HOST] ERROR the worker failed to start: ${String((event as ErrorEvent).message ?? event.type)}`
    );
  });
  const connection = new MlsHostConnection({
    port: worker.port,
    locks: navigator.locks as unknown as HostLocks,
    log: appendLog,
    tabId,
    build,
  });
  try {
    await connection.open();
  } catch (error) {
    appendLog(`[MLS-HOST] ERROR the worker refused this tab: ${String(error)}`);
    throw error;
  }
  return connection;
}
