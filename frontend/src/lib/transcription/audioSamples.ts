import { mixToMono } from '$lib/utils/audio/waveform';
import { WHISPER_SAMPLE_RATE } from './chunking';

/** Why a note's sound could not be turned into samples. */
export class AudioDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioDecodeError';
  }
}

/**
 * Decodes a voice note's bytes to 16 kHz mono floats, the form Whisper reads.
 *
 * The engine does the resampling (`decodeAudioData` returns the context's rate), on an OFFLINE
 * context: it renders to memory and never opens an output device, which the app keeps free for what
 * is playing. A format this engine cannot decode (opus in webm on Safari) is `AudioDecodeError`, said
 * to the user as "this device cannot read the note", never retried another way.
 */
export async function decodeToWhisperSamples(
  bytes: ArrayBuffer
): Promise<Float32Array<ArrayBuffer>> {
  console.debug('[transcription] decoding a note', { bytes: bytes.byteLength });
  if (typeof OfflineAudioContext === 'undefined') {
    throw new AudioDecodeError('no OfflineAudioContext');
  }
  try {
    const context = new OfflineAudioContext(1, 1, WHISPER_SAMPLE_RATE);
    const decoded = await context.decodeAudioData(bytes.slice(0));
    const mono = mixToMono(decoded);
    // `mixToMono` may return a view over a shared buffer: the worker gets its own copy to own.
    const owned = new Float32Array(mono.length);
    owned.set(mono);
    return owned;
  } catch (err) {
    console.warn('[transcription] the note could not be decoded', err);
    throw new AudioDecodeError(err instanceof Error ? err.name : 'decode failed');
  }
}
