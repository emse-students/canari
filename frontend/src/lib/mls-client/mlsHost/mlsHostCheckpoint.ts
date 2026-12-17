import { leadHoldsInFlight, onLeadHoldsReleased } from '../leadHolds';
import { activeMlsStatePersister, unregisterMlsStatePersister } from '../mlsStatePersisterRegistry';

/**
 * What the browser-wide MLS worker wires into its service runner for durability
 * (`mlsHostService.ts`, `flushCheckpoint`, `afterDestroy`, `settleLeadHolds`). Kept apart from the
 * worker entry so a test runs the real registry and lead holds.
 */

/** A checkpoint was asked for and no persister is registered: nothing can say what is dirty. */
export class MlsHostNoPersisterError extends Error {
  constructor() {
    super('no MLS state persister is registered in the worker: nothing was flushed');
    this.name = 'MlsHostNoPersisterError';
  }
}

/**
 * Flushes the session persister's dirty checkpoint and waits for it. REFUSES, typed, when none is
 * registered: a "flush" that finds nobody to ask is not a success, and the runner accuses the failure
 * at error instead of logging a checkpoint that was never taken. (Until the inbound pipeline runs in
 * the worker - pull request 4 - no persister is ever registered there, and this says so at every
 * close.)
 */
export async function flushWorkerCheckpoint(): Promise<void> {
  const persister = activeMlsStatePersister();
  if (!persister) throw new MlsHostNoPersisterError();
  await persister.flushEncrypted();
}

/**
 * Forgets the persister of the service that was just destroyed, UNCONDITIONALLY (no owner is passed:
 * the worker runs one service at a time and registers its persister itself, so whatever is
 * registered when a destroy finishes is that service's). The registry is module-global, and
 * a re-elected worker's second service would otherwise checkpoint through the first one's persister,
 * which writes into a latched client (a join accepted by the server and never durable).
 */
export function forgetWorkerPersister(): void {
  unregisterMlsStatePersister();
}

/** Resolves once no commit the service started itself is in flight (the tab model's own barrier). */
export function settleWorkerLeadHolds(): Promise<void> {
  if (leadHoldsInFlight() === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const stop = onLeadHoldsReleased(() => {
      stop();
      resolve();
    });
  });
}
