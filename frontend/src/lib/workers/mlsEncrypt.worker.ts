import { createMlsEncryptHandler } from '$lib/mls-client/mlsEncryptWorkerHandler';
import type {
  MlsEncryptErr,
  MlsEncryptOk,
  MlsEncryptRequest,
} from '$lib/mls-client/mlsWorkerProtocol';

type EncryptWorkerScope = typeof self & {
  onmessage: ((event: MessageEvent<MlsEncryptRequest>) => void | Promise<void>) | null;
  postMessage: (message: MlsEncryptOk | MlsEncryptErr, transfer?: Transferable[]) => void;
};

const workerScope = self as EncryptWorkerScope;

/** The seal itself is `mlsEncryptWorkerHandler.ts`, which the browser-wide MLS worker also runs inline. */
const handle = createMlsEncryptHandler((message, transfer) =>
  workerScope.postMessage(message, transfer)
);
workerScope.onmessage = (event: MessageEvent<MlsEncryptRequest>) => {
  if (event.origin && event.origin !== self.location.origin) return;
  return handle(event.data);
};
