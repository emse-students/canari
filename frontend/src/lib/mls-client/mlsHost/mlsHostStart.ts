import MlsHostWorker from '$lib/workers/mlsHost.sharedworker?sharedworker';
import { appendLog } from '$lib/utils/sessionLog';
import {
  MlsHostAttachment,
  type AttachTriggerTargets,
  type MlsHostAttachDeps,
  type MlsHostWorkerHandle,
} from './mlsHostAttach';
import { mlsHostWorkerName, type HostLocks } from './mlsHostProtocol';

/**
 * Said in the first line of every start, and read by `scripts/check-shared-worker-build.mjs`: a
 * bundle carrying it can start the worker, so it must also carry the worker chunk, with the build's
 * own name in it. A string in a log line survives minification.
 */
const BUNDLED_MARKER = 'canari-mls-host:bundled';

/** What the start reaches in the browser; injected by tests, the browser's own by default. */
export type MlsHostStartDeps = Pick<MlsHostAttachDeps, 'createWorker' | 'locks'>;

const browserDeps = (): MlsHostStartDeps => ({
  createWorker: (accountKey) =>
    new MlsHostWorker({ name: mlsHostWorkerName(accountKey) }) as MlsHostWorkerHandle,
  locks: navigator.locks as unknown as HostLocks,
});

/**
 * Attaches this tab to the browser-wide MLS worker and returns AT ONCE: the boot never waits on a
 * welcome, since a worker killed before its welcome gives no event (`mlsHostAttach.ts`). The page
 * draws; the first attempt runs, and the tab's own events (its triggers, and every gesture that
 * calls `attach`) attach again. A refusal is accused at error - on an engine that has a
 * `SharedWorker`, a defect, never a reason to switch to the tab model.
 *
 * Only for a document whose capability is `shared-worker` (`mlsHostCapability.ts`). NOT CALLED BY
 * THE BOOT YET (docs/wiki/frontend/mls-shared-worker.md#the-slices): a worker that takes the state
 * owner lock while the tabs still run their own election would leave every tab a follower of no
 * one, so the boot calls this in the change that moves the MLS client into the worker.
 */
export function startMlsHost(
  tabId: string,
  build: string,
  accountKey: string,
  deps: MlsHostStartDeps = browserDeps(),
  triggers: AttachTriggerTargets | null = { document, window }
): MlsHostAttachment {
  appendLog(`[MLS-HOST] ${BUNDLED_MARKER}: starting the worker for tab ${tabId}`);
  const attachment = new MlsHostAttachment({ tabId, build, accountKey, log: appendLog, ...deps });
  if (triggers) attachment.installTriggers(triggers);
  attachment.attach('boot').catch(() => {
    // The attempt accused the cause already; this only says the boot drew without a view.
    appendLog(`[MLS-HOST] boot ended without a view; the next event attaches`);
  });
  return attachment;
}
