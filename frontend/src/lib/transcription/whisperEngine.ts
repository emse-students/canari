import { planChunks, WHISPER_SAMPLE_RATE } from './chunking';
import { TRANSCRIPTION_KIT_BASE, TRANSCRIPTION_MODEL_ID } from './assets';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

/** The slice of `@huggingface/transformers` this engine uses: what a test replaces. */
export interface WhisperLib {
  // The library's `env` is a wide mutable object; only the fields set below matter here.
  env: Record<string, unknown> & { backends: { onnx: { wasm: Record<string, unknown> } } };
  pipeline: (
    task: 'automatic-speech-recognition',
    model: string,
    options: Record<string, unknown>
  ) => Promise<
    (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string }>
  >;
}

/** What the worker hands the engine: the page-side facts the library cannot know. */
export interface WhisperEngineDeps {
  lib: WhisperLib;
  /** Is every kit file stored on this device? Asked BEFORE the runtime starts: the answer is a fact, not a failed fetch. */
  kitReady: () => Promise<boolean>;
  /** A kit file's bytes from the device's cache, or `null`. */
  readKitBytes: (path: string) => Promise<ArrayBuffer | null>;
  /** A kit file as a response, for the library's own file requests. */
  readKitResponse: (path: string) => Promise<Response | null>;
  /** Maps a URL the library asked for to the kit path, or `null` when it is not the kit's. */
  pathOfUrl: (url: string) => string | null;
  /** URL of the runtime's loader module (a file of the app's own bundle, so it needs no network at run time). */
  runtimeLoaderUrl: string;
  origin: string;
}

/** Path of the WebAssembly runtime inside the kit. */
export const KIT_RUNTIME_WASM = 'ort/ort-wasm-simd-threaded.wasm';

/**
 * Tokens a chunk may produce at most: a bound derived from its length, so a model that loops (the
 * well-known failure on a silent or noisy stretch) is cut by arithmetic and not by a timer. French
 * speech is about 4 to 5 tokens a second; 7 leaves room for numbers and names.
 */
export function maxNewTokensFor(seconds: number): number {
  return Math.ceil(seconds * 7) + 12;
}

/**
 * Transcribes `request.samples` and reports through `emit`. Never throws: every outcome is an event,
 * so the worker has one exit and the page one place to read it.
 *
 * The model files come ONLY from the device's cache (a custom cache answers every request of the
 * library; the library's network path is never taken - nothing here is a fallback). The runtime's
 * WebAssembly is handed over as bytes for the same reason.
 */
export async function runWhisper(
  deps: WhisperEngineDeps,
  request: TranscribeRequest,
  emit: (event: TranscribeEvent) => void
): Promise<void> {
  console.debug('[transcription] run requested', {
    samples: request.samples.length,
    language: request.language,
  });
  emit({ type: 'stage', stage: 'loading' });
  if (!(await deps.kitReady())) {
    console.warn('[transcription] the kit is not stored on this device');
    emit({ type: 'error', fault: 'kit-missing', detail: 'kit not stored' });
    return;
  }
  try {
    const wasm = await deps.readKitBytes(KIT_RUNTIME_WASM);
    if (!wasm) {
      console.warn('[transcription] the runtime file vanished from the cache');
      emit({ type: 'error', fault: 'kit-missing', detail: KIT_RUNTIME_WASM });
      return;
    }
    const { env } = deps.lib;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = `${deps.origin}/`;
    env.remotePathTemplate = `${TRANSCRIPTION_KIT_BASE.slice(1)}{model}/`;
    env.useBrowserCache = false;
    env.useWasmCache = false;
    env.useCustomCache = true;
    env.customCache = {
      match: async (key: string) => {
        const path = deps.pathOfUrl(key);
        return path ? ((await deps.readKitResponse(path)) ?? undefined) : undefined;
      },
      put: async () => undefined,
    };
    const onnxWasm = env.backends.onnx.wasm;
    onnxWasm.wasmPaths = { mjs: deps.runtimeLoaderUrl };
    onnxWasm.wasmBinary = wasm;
    onnxWasm.numThreads = 1;
    onnxWasm.proxy = false;

    const transcribe = await deps.lib.pipeline(
      'automatic-speech-recognition',
      TRANSCRIPTION_MODEL_ID,
      {
        device: 'wasm',
        dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      }
    );
    emit({ type: 'stage', stage: 'transcribing' });
    const chunks = planChunks(request.samples);
    const pieces: string[] = [];
    emit({ type: 'progress', chunksDone: 0, chunksTotal: chunks.length });
    for (const [index, chunk] of chunks.entries()) {
      const audio = request.samples.subarray(chunk.start, chunk.end);
      const seconds = audio.length / WHISPER_SAMPLE_RATE;
      console.debug('[transcription] chunk', index + 1, 'of', chunks.length, { seconds });
      const result = await transcribe(audio, {
        language: request.language,
        task: 'transcribe',
        max_new_tokens: maxNewTokensFor(seconds),
      });
      const piece = result.text.trim();
      if (piece) {
        pieces.push(piece);
        emit({ type: 'partial', text: pieces.join(' ') });
      }
      emit({ type: 'progress', chunksDone: index + 1, chunksTotal: chunks.length });
    }
    const text = pieces.join(' ').trim();
    if (!text) {
      console.warn('[transcription] the model wrote nothing down');
      emit({ type: 'error', fault: 'empty', detail: 'no text' });
      return;
    }
    emit({ type: 'done', text });
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'unknown';
    // A WebAssembly allocation that cannot be satisfied is a RangeError: the device cannot hold the model.
    const fault = err instanceof RangeError ? 'memory' : 'runtime';
    console.error('[transcription] the runtime failed', { fault, reason });
    emit({ type: 'error', fault, detail: reason });
  }
}
