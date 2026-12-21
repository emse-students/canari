import { invoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import { speechCommand } from '$lib/services/speechCommands';
import { TranscribeRunError } from './transcriber';
import { encodeWav16 } from './wav';

/** Why the system recogniser declined: the same set as `SpeechRefusal` in the plugin's `models.rs`. */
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

/** A refusal or failure of the system recogniser, typed: the sentence is chosen from `fault`, never from the message. */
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
    if (fault) throw new NativeSpeechError(fault, 'refused by the system recogniser');
  }
  console.error('[transcription] the speech plugin answered with an unknown shape');
  throw new NativeSpeechError('failed', 'unknown answer shape');
}

let availability: Promise<boolean> | null = null;

/**
 * Whether this phone can transcribe a file offline (Android 13+ with the on-device recogniser, iOS).
 * A definite answer is kept for the run of the app; a failure of the question is "no" for that block,
 * logged and NOT kept, so a transient failure never hides the action until the next launch.
 */
export function nativeSpeechAvailable(call: SpeechInvoke = invoke): Promise<boolean> {
  if (availability === null) {
    console.debug('[transcription] asking the system whether it can transcribe offline');
    availability = call(speechCommand('speechAvailability'))
      .then((raw) => (raw as { available?: unknown } | null)?.available === true)
      .catch((err) => {
        // A failed question is not an answer: forget it so the next block asks again.
        console.warn('[transcription] the availability question failed, not cached', err);
        availability = null;
        return false;
      });
  }
  return availability;
}

/** Forgets the cached availability (a test starts clean). */
export function resetNativeSpeechAvailability(): void {
  availability = null;
}

/**
 * Transcribes samples with the system recogniser, on the device. The audio goes to the plugin as raw
 * bytes of a WAV and never anywhere else. A cancel stops WAITING: the platform call has no abort, so it
 * finishes in the background and its answer is dropped.
 */
export async function nativeTranscribe(
  samples: Float32Array,
  language: string,
  signal: AbortSignal,
  call: SpeechInvoke = invoke
): Promise<string> {
  console.debug('[transcription] handing a note to the system recogniser', { language });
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
