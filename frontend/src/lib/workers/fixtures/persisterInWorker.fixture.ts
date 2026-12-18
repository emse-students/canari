/**
 * What `workerMlsService.test.ts` runs INSIDE a worker thread for the checkpoint persister: the real
 * persister, its registry and the page's lifecycle installer, in a scope with no `document`. Not part of
 * the app: no import graph reaches it.
 */
import { createMlsStatePersister } from '$lib/mls-client/mlsStatePersister';
import { installMlsStatePersisterLifecycle } from '$lib/mls-client/mlsStatePersisterLifecycle';
import {
  flushActiveMlsStateEncrypted,
  registerMlsStatePersister,
} from '$lib/mls-client/mlsStatePersisterRegistry';
import type { IMlsService } from '$lib/mls-client/IMlsService';

/** What the thread reports back. */
export interface PersisterRunReport {
  noDocument: boolean;
  /** A flush with nothing dirty writes nothing. */
  checkpointsWhenClean: number;
  /** One flush of dirty state writes exactly one checkpoint. */
  checkpointsWhenDirty: number;
}

/** Runs the scenario; any throw is the thread's failure verdict, with its stack. */
export async function run(): Promise<PersisterRunReport> {
  let calls = 0;
  const counting = {
    persistCheckpoint: async () => {
      calls++;
    },
  } as unknown as IMlsService;
  const persister = createMlsStatePersister({ mlsService: counting });
  registerMlsStatePersister(persister);
  // The page's lifecycle flush has no document here: it installs nothing and throws nothing. The
  // worker's own trigger is the last tab leaving (`MlsHostCore`), proved in `mlsHostWorkerSocket.test.ts`.
  installMlsStatePersisterLifecycle(persister);
  await flushActiveMlsStateEncrypted();
  const checkpointsWhenClean = calls;
  persister.scheduleDeferred();
  await flushActiveMlsStateEncrypted();
  return {
    noDocument: typeof document === 'undefined',
    checkpointsWhenClean,
    checkpointsWhenDirty: calls - checkpointsWhenClean,
  };
}
