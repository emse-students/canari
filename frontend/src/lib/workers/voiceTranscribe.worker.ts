import runtimeLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { assetPathOfUrl } from '$lib/transcription/assets';
import { kitStatus, readKitFile } from '$lib/transcription/assetStore';
import { runWhisper, type WhisperLib } from '$lib/transcription/whisperEngine';
import type { TranscribeEvent, TranscribeRequest } from '$lib/transcription/whisperProtocol';

type TranscribeWorkerScope = typeof self & {
  onmessage: ((event: MessageEvent<TranscribeRequest>) => void | Promise<void>) | null;
  postMessage: (message: TranscribeEvent) => void;
};

const workerScope = self as TranscribeWorkerScope;

/**
 * One run, then the page terminates this worker (also its cancel): the model's memory is released
 * by the worker's death, never by a cleanup that could be skipped.
 */
workerScope.onmessage = async (event: MessageEvent<TranscribeRequest>) => {
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data?.type !== 'run') return;
  const origin = self.location.origin;
  // The library is the heavy part of this worker's chunk: fetched only when a run starts.
  const lib = (await import('@huggingface/transformers')) as unknown as WhisperLib;
  await runWhisper(
    {
      lib,
      kitReady: async () => (await kitStatus()).ready,
      readKitBytes: async (path) => (await readKitFile(path))?.arrayBuffer() ?? null,
      readKitResponse: (path) => readKitFile(path),
      pathOfUrl: (url) => assetPathOfUrl(url, origin),
      runtimeLoaderUrl: new URL(runtimeLoaderUrl, origin).href,
      origin,
    },
    event.data,
    (message) => workerScope.postMessage(message)
  );
};
