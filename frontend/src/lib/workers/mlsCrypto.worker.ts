import { createMlsCryptoHandler } from '$lib/mls-client/mlsCryptoWorkerHandler';
import type {
  MlsCryptoWorkerRequest,
  MlsCryptoWorkerResponse,
} from '$lib/mls-client/mlsWorkerProtocol';

type CryptoWorkerScope = typeof self & {
  onmessage: ((event: MessageEvent<MlsCryptoWorkerRequest>) => void | Promise<void>) | null;
  postMessage: (message: MlsCryptoWorkerResponse, transfer?: Transferable[]) => void;
};

const workerScope = self as CryptoWorkerScope;

/**
 * Stateful worker handler driving one MLS catch-up session (init -> decryptPage* -> finalize). The
 * handler itself is `mlsCryptoWorkerHandler.ts`, which the browser-wide MLS worker also runs inline.
 */
const handle = createMlsCryptoHandler((message, transfer) =>
  workerScope.postMessage(message, transfer)
);
workerScope.onmessage = (event: MessageEvent<MlsCryptoWorkerRequest>) => {
  return handle(event.data);
};
