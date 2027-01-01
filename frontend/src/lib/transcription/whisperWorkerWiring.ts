import runtimeLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { assetPathOfUrl } from './assets';
import { kitStatus, readKitFile } from './assetStore';
import { runWhisper, type WhisperLib } from './whisperEngine';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

/**
 * The whisper-small path of the worker: the ROLLBACK engine, reached only when the kit manifest in
 * force names `whisper` (docs/wiki/frontend/voice-transcription-tinyasr.md). Kept in its own module so
 * the default worker chunk loads neither the library nor the ONNX runtime loader.
 */
export async function runWhisperInWorker(
  request: TranscribeRequest,
  origin: string,
  emit: (event: TranscribeEvent) => void
): Promise<void> {
  console.debug('[transcription] whisper rollback engine selected');
  // The library is the heavy part of this chunk: fetched only when a run starts.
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
    request,
    emit
  );
}
