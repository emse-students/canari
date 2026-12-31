import { invoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import { speechCommand } from '$lib/services/speechCommands';
import { TranscribeRunError } from './transcriber';
import { encodeWav16 } from './wav';

/** Why the phone engine declined: the same set as `SpeechRefusal` in the plugin's `models.rs`. */
export type NativeSpeechFault =
  | 'language-pack-missing'
  | 'permission-denied'
  | 'os-too-old'
  | 'no-speech'
  | 'failed';

const FAULTS: readonly NativeSpeechFault[] = [
  'language-pack-missing',
  'permission-denied',
  'os-too-old',
  'no-speech',
  'failed',
];

/** A refusal or failure of the phone engine, typed: the sentence is chosen from `fault`, never from the message. */
export class NativeSpeechError extends Error {
  constructor(
    readonly fault: NativeSpeechFault,
    detail: string
  ) {
    super(detail);
    this.name = 'NativeSpeechError';
  }
}

/** The plugin's IPC, injectable so a test states what the phone answered. */
export type SpeechInvoke = (
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions
) => Promise<unknown>;

/**
 * Reads the plugin's answer: the text, or a thrown {@link NativeSpeechError}. An answer of a shape
 * nobody named is `failed` (and logged as an error), never a guess.
 */
export function readSpeechAnswer(raw: unknown): string {
  const answer = raw as { text?: unknown; refusal?: unknown } | null;
  if (answer && typeof answer.text === 'string') return answer.text;
  if (answer && typeof answer.refusal === 'string') {
    const fault = FAULTS.find((f) => f === answer.refusal);
    if (fault) throw new NativeSpeechError(fault, 'refused by the phone engine');
  }
  console.error('[transcription] the speech plugin answered with an unknown shape');
  throw new NativeSpeechError('failed', 'unknown answer shape');
}

/** Which engine a phone transcribes with: the platform's recogniser, or TinyASR where it has none. */
export type NativeSpeechEngine = 'system' | 'tinyasr';

let engineQuestion: Promise<NativeSpeechEngine | null> | null = null;

/**
 * The engine this phone transcribes with, or `null` when it cannot at all. The plugin CHOOSES (system
 * recogniser first, TinyASR where there is none) and this only reads its answer: an answer naming an
 * engine nobody knows is "none" and logged as an error, never a guess. A definite answer is kept for
 * the run of the app; a failure of the question is "none" for that block, logged and NOT kept, so a
 * transient failure never hides the action until the next launch.
 */
export function nativeSpeechEngine(
  call: SpeechInvoke = invoke
): Promise<NativeSpeechEngine | null> {
  if (engineQuestion === null) {
    console.debug('[transcription] asking the phone which engine can transcribe offline');
    engineQuestion = call(speechCommand('speechAvailability'))
      .then((raw) => {
        const answer = raw as { available?: unknown; engine?: unknown } | null;
        if (answer?.available !== true) return null;
        if (answer.engine === 'system' || answer.engine === 'tinyasr') return answer.engine;
        console.error('[transcription] the phone named an engine this build does not know');
        return null;
      })
      .catch((err) => {
        // A failed question is not an answer: forget it so the next block asks again.
        console.warn('[transcription] the availability question failed, not cached', err);
        engineQuestion = null;
        return null;
      });
  }
  return engineQuestion;
}

/** Whether this phone can transcribe a file offline with ANY engine. */
export async function nativeSpeechAvailable(call: SpeechInvoke = invoke): Promise<boolean> {
  return (await nativeSpeechEngine(call)) !== null;
}

/** Forgets the cached engine (a test starts clean). */
export function resetNativeSpeechAvailability(): void {
  engineQuestion = null;
}

/**
 * Transcribes samples with the phone's engine, on the device. The audio goes to the plugin as raw
 * bytes of a WAV and never anywhere else. A cancel stops WAITING: the platform call has no abort, so it
 * finishes in the background and its answer is dropped.
 */
export async function nativeTranscribe(
  samples: Float32Array,
  language: string,
  signal: AbortSignal,
  call: SpeechInvoke = invoke
): Promise<string> {
  console.debug('[transcription] handing a note to the phone engine', { language });
  if (signal.aborted) throw new TranscribeRunError('aborted', 'aborted before start');
  const wav = encodeWav16(samples);
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener(
      'abort',
      () => reject(new TranscribeRunError('aborted', 'cancelled while waiting')),
      { once: true }
    );
  });
  const answer = call(speechCommand('transcribe'), wav, { headers: { language } });
  // A rejection of the platform call after a cancel has nobody left to tell: it is logged, never
  // left unhandled. Before a cancel the race below reports the same rejection.
  answer.catch((err: unknown) => {
    if (signal.aborted) console.debug('[transcription] the plugin call failed after a cancel', err);
  });
  const raw = await Promise.race([answer, aborted]).catch((err: unknown) => {
    if (err instanceof TranscribeRunError) throw err;
    console.warn('[transcription] the speech plugin call failed', err);
    throw new NativeSpeechError('failed', 'plugin call failed');
  });
  return readSpeechAnswer(raw);
}
