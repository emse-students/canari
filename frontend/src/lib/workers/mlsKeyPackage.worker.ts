import { createMlsKeyPackageHandler } from '$lib/mls-client/mlsKeyPackageWorkerHandler';
import type {
  MlsKeyPackageErr,
  MlsKeyPackageOk,
  MlsKeyPackageRequest,
} from '$lib/mls-client/mlsWorkerProtocol';

type KeyPackageWorkerScope = typeof self & {
  onmessage: ((event: MessageEvent<MlsKeyPackageRequest>) => void | Promise<void>) | null;
  postMessage: (message: MlsKeyPackageOk | MlsKeyPackageErr, transfer?: Transferable[]) => void;
};

const workerScope = self as KeyPackageWorkerScope;

/** Worker-side message handler for MLS heavy startup operations (`mlsKeyPackageWorkerHandler.ts`). */
const handle = createMlsKeyPackageHandler((message, transfer) =>
  workerScope.postMessage(message, transfer)
);
workerScope.onmessage = (event: MessageEvent<MlsKeyPackageRequest>) => {
  if (event.origin && event.origin !== self.location.origin) return;
  return handle(event.data);
};
