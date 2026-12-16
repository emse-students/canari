import {
  mintKeyPackages,
  mintKeyPackagesInSteps,
  type MintPacing,
} from '$lib/mls-client/keyPackages';
import { loadAndInitWasm } from '$lib/mls-client/mlsWasmLoader';
import type {
  MlsKeyPackageErr,
  MlsKeyPackageOk,
  MlsKeyPackageRequest,
} from '$lib/mls-client/mlsWorkerProtocol';
import type { PostReply } from './mlsCryptoWorkerHandler';
import { aliasWindowToGlobal } from './workerWindowAlias';

/** Returns a detached ArrayBuffer copy suitable for transferable postMessage payloads. */
function asTransferBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/**
 * MLS heavy startup operations (key package generation), as `workers/mlsKeyPackage.worker.ts` runs
 * them and as the browser-wide MLS worker runs them INLINE (`mlsInlineWorkers.ts`).
 */
export function createMlsKeyPackageHandler(
  post: PostReply<MlsKeyPackageOk | MlsKeyPackageErr>,
  pacing?: MintPacing
): (msg: MlsKeyPackageRequest) => Promise<void> {
  aliasWindowToGlobal();
  return async (msg) => {
    if (!msg || msg.type !== 'generateKeyPackage') return;

    const { userId, deviceId, deviceKeyB64, needed, state, stateWasExpected } = msg.payload;
    try {
      console.log(`[MLS Worker] generateKeyPackage start needed=${needed}`);
      const initialState = state ? new Uint8Array(state) : undefined;
      const client = await loadAndInitWasm(
        userId,
        deviceId,
        initialState,
        deviceKeyB64,
        stateWasExpected
      );

      // A host that shares its thread (the browser-wide MLS worker) paces the mint in bounded steps
      // and can abandon it; a dedicated worker owns its thread and mints in one go.
      const minted = pacing
        ? await mintKeyPackagesInSteps(client, needed, pacing)
        : mintKeyPackages(client, needed);
      if (!minted || pacing?.cancelled()) {
        console.log('[MLS Worker] generateKeyPackage abandoned: the worker was terminated');
        return;
      }
      // THE EXPIRY TRAVELS WITH THE BYTES, and a structured clone cannot carry it implicitly: the
      // buffers are TRANSFERRED (that is the whole reason this runs off-thread), so the dates ride
      // alongside as plain numbers, index for index. See `DatedKeyPackage` for why the far side
      // cannot recover them - nothing outside the WASM crate can parse an MLS KeyPackage.
      const poolPackages: ArrayBuffer[] = minted.poolPackages.map((kp) =>
        asTransferBuffer(kp.bytes)
      );
      const nextState = client.save_state(deviceKeyB64) as Uint8Array;

      const response: MlsKeyPackageOk = {
        type: 'generateKeyPackage:ok',
        payload: {
          fallback: asTransferBuffer(minted.fallback.bytes),
          fallbackNotAfterSecs: minted.fallback.notAfterSecs,
          poolPackages,
          poolNotAfterSecs: minted.poolPackages.map((kp) => kp.notAfterSecs),
          state: asTransferBuffer(nextState),
        },
      };

      post(response, [
        response.payload.fallback,
        ...response.payload.poolPackages,
        response.payload.state,
      ]);
      console.log('[MLS Worker] generateKeyPackage done');
    } catch (error) {
      post({ type: 'generateKeyPackage:error', error: String(error) });
    }
  };
}
