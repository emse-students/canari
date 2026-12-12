import { encryptMlsStateOnMainThread, loadMlsWasmModule } from '$lib/mls-client/mlsWasmLoader';
import type {
  MlsEncryptErr,
  MlsEncryptOk,
  MlsEncryptRequest,
} from '$lib/mls-client/mlsWorkerProtocol';
import type { PostReply } from './mlsCryptoWorkerHandler';
import { aliasWindowToGlobal } from './workerWindowAlias';

/**
 * The checkpoint seal, as `workers/mlsEncrypt.worker.ts` runs it and as the browser-wide MLS worker
 * runs it INLINE (`mlsInlineWorkers.ts`). The WASM module is initialised once per handler.
 */
export function createMlsEncryptHandler(
  post: PostReply<MlsEncryptOk | MlsEncryptErr>
): (msg: MlsEncryptRequest) => Promise<void> {
  aliasWindowToGlobal();
  let wasmReady: Promise<void> | null = null;

  /** Initialises the WASM module once per handler lifetime. */
  function ensureWasmReady(): Promise<void> {
    if (!wasmReady) {
      wasmReady = loadMlsWasmModule().then(() => undefined);
    }
    return wasmReady;
  }

  return async (msg) => {
    if (!msg || msg.type !== 'encrypt') return;
    const { plain, deviceKeyB64 } = msg.payload;
    try {
      await ensureWasmReady();
      const encrypted = await encryptMlsStateOnMainThread(new Uint8Array(plain), deviceKeyB64);
      const response: MlsEncryptOk = {
        type: 'encrypt:ok',
        payload: { encrypted: encrypted.slice().buffer },
      };
      post(response, [response.payload.encrypted]);
    } catch (error) {
      post({ type: 'encrypt:error', error: String(error) });
    }
  };
}
