import { loadAndInitWasm } from '$lib/mls-client/mlsWasmLoader';
import { wasmClientDecryptPage } from '$lib/mls-client/mlsBatchDecrypt';
import type {
  MlsCryptoDecryptPageRequest,
  MlsCryptoInitRequest,
  MlsCryptoPageResult,
  MlsCryptoWorkerRequest,
  MlsCryptoWorkerResponse,
} from '$lib/mls-client/mlsWorkerProtocol';
import { aliasWindowToGlobal } from './workerWindowAlias';

/** How a handler answers: a worker scope's `postMessage`, or an inline worker's own sink. */
export type PostReply<R> = (message: R, transfer?: Transferable[]) => void;

/** Returns a detached ArrayBuffer copy suitable for transferable postMessage payloads. */
function asTransferBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/**
 * One stateful MLS catch-up session (init -> decryptPage* -> finalize), as the page worker
 * `workers/mlsCrypto.worker.ts` runs it and as the browser-wide MLS worker runs it INLINE
 * (`mlsInlineWorkers.ts`, since Chrome and WebKit have no nested worker in a SharedWorker). The
 * session's warm client lives in the returned handler's closure, so each handler is one session.
 */
export function createMlsCryptoHandler(
  post: PostReply<MlsCryptoWorkerResponse>
): (msg: MlsCryptoWorkerRequest) => Promise<void> {
  aliasWindowToGlobal();
  /** The warm MLS client for the current session, kept across `decryptPage` requests. */
  let client: any = null;
  /** The group this session decrypts for (single group per catch-up session). */
  let sessionGroupId = '';

  async function handleInit(msg: MlsCryptoInitRequest): Promise<void> {
    const initialState = new Uint8Array(msg.state);
    // This session is opened FROM a snapshot the main thread just sent - `msg.state` is required.
    client = await loadAndInitWasm(msg.userId, msg.deviceId, initialState, undefined, true);
    sessionGroupId = msg.groupId;
    post({ type: 'init:ok' });
  }

  function handleDecryptPage(msg: MlsCryptoDecryptPageRequest): void {
    if (!client) throw new Error('decryptPage before init');
    const inputs = msg.messages.map((buf) => new Uint8Array(buf));
    const mapped = wasmClientDecryptPage(client, sessionGroupId, inputs);

    const results: MlsCryptoPageResult[] = [];
    const transfers: Transferable[] = [];
    for (const r of mapped) {
      if (!r.ok) {
        results.push({ ok: false, error: r.error });
      } else if (r.plaintext && r.plaintext.length > 0) {
        const buf = asTransferBuffer(r.plaintext);
        results.push({
          ok: true,
          data: buf,
          sender: r.sender ?? null,
          ...(r.author !== undefined ? { author: r.author } : {}),
        });
        transfers.push(buf);
      } else {
        results.push({ ok: true, data: null });
      }
    }
    post({ type: 'decryptPage:ok', results }, transfers);
  }

  function handleFinalize(): void {
    if (!client) throw new Error('finalize before init');
    const state = asTransferBuffer(client.save_state(undefined) as Uint8Array);
    post({ type: 'finalize:ok', state }, [state]);
  }

  return async (msg) => {
    if (!msg) return;
    try {
      switch (msg.type) {
        case 'init':
          await handleInit(msg);
          break;
        case 'decryptPage':
          handleDecryptPage(msg);
          break;
        case 'finalize':
          handleFinalize();
          break;
      }
    } catch (error) {
      post({ type: 'error', error: String(error) });
    }
  };
}
