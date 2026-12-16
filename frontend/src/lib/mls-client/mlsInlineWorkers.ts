import { appendLog } from '$lib/utils/sessionLog';
import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
import type { MintPacing } from './keyPackages';
import { createMlsCryptoHandler } from './mlsCryptoWorkerHandler';
import { createMlsEncryptHandler } from './mlsEncryptWorkerHandler';
import { createMlsKeyPackageHandler } from './mlsKeyPackageWorkerHandler';

/**
 * How the MLS client starts its three page workers (key packages, catch-up decrypt, checkpoint
 * seal). Each is a factory returning something `Worker`-shaped: the page's default is a dedicated
 * worker (`?worker`), the browser-wide MLS worker's is {@link inlinePageWorkers}.
 */
export interface MlsPageWorkers {
  keyPackage: () => Worker;
  crypto: () => Worker;
  encrypt: () => Worker;
}

type Listener = (event: never) => void;

/**
 * A `Worker`-shaped object that runs `handler` IN THE CALLER'S OWN SCOPE, answering through the same
 * `message` events a dedicated worker would.
 *
 * WHY: Chrome and WebKit have no nested `Worker` inside a `SharedWorker` (measured, 2026-12-06,
 * docs/wiki/frontend/mls-shared-worker.md), so the browser-wide MLS worker runs the three page
 * workers' handlers inline. Off-main-thread was what those workers were for, and the shared worker is
 * already off the main thread.
 *
 * It keeps what the callers rely on and nothing else: a request is handled on a LATER turn (never
 * re-entrantly inside `postMessage`: a macrotask, so another port is served between two requests;
 * a handler's own synchronous work still blocks the thread, which is why the key-package handler
 * mints in steps and yields through the pacing it is given, and stops once `terminate()` ran), replies are delivered on a microtask, in order, and after
 * `terminate()` nothing is handled or delivered. There is no copy of transferred buffers: a caller
 * hands them over and does not read them again, as with a real transfer. A handler that throws
 * is answered as an `error` event, never swallowed - the handlers catch their own failures and post
 * them as replies, so this is the end of a defect, accused.
 */
export function createInlineWorker<Req, Res>(
  label: string,
  attach: (
    post: (message: Res, transfer?: Transferable[]) => void,
    pacing: MintPacing
  ) => (msg: Req) => Promise<void>
): Worker {
  const listeners: Record<'message' | 'error' | 'messageerror', Set<Listener>> = {
    message: new Set(),
    error: new Set(),
    messageerror: new Set(),
  };
  let terminated = false;
  const dispatch = (type: 'message' | 'error', event: object): void => {
    queueMicrotask(() => {
      if (terminated) return;
      for (const listener of listeners[type]) (listener as (e: object) => void)(event);
    });
  };
  const handle = attach((message) => dispatch('message', { data: message }), {
    // A real event-loop turn, so the other ports of the shared worker are served between steps.
    yieldTurn: () => yieldToMainThread(),
    cancelled: () => terminated,
  });
  const worker = {
    postMessage(message: Req): void {
      if (terminated) return;
      // A MACROTASK, not a microtask: a chain of microtasks never lets another port of the shared
      // worker run, so one request used to hold every tab (gate 4, mls-shared-worker.md).
      void yieldToMainThread().then(() => {
        if (terminated) return;
        handle(message).catch((error: unknown) => {
          appendLog(
            `[MLS-HOST] ERROR the inline ${label} worker's handler threw: ${String(error)}`
          );
          console.error(`[MLS-HOST] the inline ${label} worker's handler threw`, error);
          dispatch('error', { error, message: String(error) });
        });
      });
    },
    addEventListener(type: string, listener: Listener): void {
      listeners[type as keyof typeof listeners]?.add(listener);
    },
    removeEventListener(type: string, listener: Listener): void {
      listeners[type as keyof typeof listeners]?.delete(listener);
    },
    terminate(): void {
      terminated = true;
      for (const set of Object.values(listeners)) set.clear();
    },
  };
  return worker as unknown as Worker;
}

/** The three page workers, run inline: for the browser-wide MLS worker, where nothing can nest. */
export function inlinePageWorkers(): MlsPageWorkers {
  return {
    keyPackage: () => createInlineWorker('key-package', createMlsKeyPackageHandler),
    crypto: () => createInlineWorker('crypto', createMlsCryptoHandler),
    encrypt: () => createInlineWorker('encrypt', createMlsEncryptHandler),
  };
}
