import { TRANSCRIPTION_ENGINE } from '$lib/transcription/assets';
import { kitEnvironmentFor, kitStatus, readKitFile } from '$lib/transcription/assetStore';
import { gunzipBytes } from '$lib/transcription/gunzip';
import { browserWasm, runTinyAsr } from '$lib/transcription/tinyAsrEngine';
import type { TranscribeEvent, TranscribeRequest } from '$lib/transcription/whisperProtocol';

type TranscribeWorkerScope = typeof self & {
  onmessage: ((event: MessageEvent<TranscribeRequest>) => void | Promise<void>) | null;
  postMessage: (message: TranscribeEvent) => void;
};

const workerScope = self as TranscribeWorkerScope;

/**
 * One run, then the page terminates this worker (also its cancel): the model's memory is released
 * by the worker's death, never by a cleanup that could be skipped. The engine is the one the kit
 * manifest declares: TinyASR, or whisper-small when the manifest was rolled back.
 */
workerScope.onmessage = async (event: MessageEvent<TranscribeRequest>) => {
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data?.type !== 'run') return;
  const emit = (message: TranscribeEvent) => workerScope.postMessage(message);
  if (TRANSCRIPTION_ENGINE === 'whisper') {
    const { runWhisperInWorker } = await import('$lib/transcription/whisperWorkerWiring');
    await runWhisperInWorker(event.data, self.location.origin, emit);
    return;
  }
  await runTinyAsr(
    {
      kitReady: async (language) => (await kitStatus(kitEnvironmentFor(language))).ready,
      readKitBytes: async (path) => (await readKitFile(path))?.arrayBuffer() ?? null,
      gunzip: gunzipBytes,
      ...browserWasm,
    },
    event.data,
    emit
  );
};
