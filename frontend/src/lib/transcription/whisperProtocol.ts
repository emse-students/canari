/** What the page sends the transcription worker. One run per worker: a cancel is `terminate()`. */
export interface TranscribeRequest {
  type: 'run';
  /** 16 kHz mono samples, transferred (the page keeps no copy). */
  samples: Float32Array<ArrayBuffer>;
  /** ISO 639-1 code of the language to transcribe in. */
  language: string;
}

/** The stages a run goes through, in order. */
export type TranscribeStage = 'loading' | 'transcribing';

/** What the worker answers. */
export type TranscribeEvent =
  | { type: 'stage'; stage: TranscribeStage }
  | { type: 'progress'; chunksDone: number; chunksTotal: number }
  | { type: 'done'; text: string }
  | { type: 'error'; fault: TranscribeFault; detail: string };

/**
 * Why a run failed, typed where it happened:
 * - `kit-missing`: a file of the kit is not in the device's cache (never downloaded, or cleared);
 * - `runtime`: the model runtime could not start or crashed (no WebAssembly, out of memory);
 * - `empty`: the model heard nothing it could write down.
 */
export type TranscribeFault = 'kit-missing' | 'runtime' | 'empty';
