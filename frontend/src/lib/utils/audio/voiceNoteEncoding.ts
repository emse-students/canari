import { Log } from '$lib/utils/Log';

/**
 * HOW A VOICE NOTE IS ENCODED (owner, 2026-12-22; measured, decision:
 * docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md; charter principles 2 and 7).
 *
 * The recorder asked NO bitrate, so the engine chose: 128 kb/s mono AAC on the Mi 9T (its capture
 * report read `mime=audio/mp4 bps=128000`), 128 kb/s Opus in desktop Chrome. That is four times what
 * a voice needs: a one-minute note weighed about 960 KB and crossed a slow link whole, for a result
 * no listener should need (speech intelligibility, STOI: 0.990 at 48 kb/s AAC against 0.9999 at 128).
 *
 * THE CODEC AND THE CONTAINER ARE NOT CHOSEN HERE. `VoiceRecorder.svelte` prefers `audio/mp4` (AAC)
 * because it is the one container every reader decodes: WebKit cannot decode Opus in WebM, and the
 * note is decoded on every platform for its waveform, its loudness and the transcription. Only the
 * RATE is set, one number for both codecs: 48 kb/s keeps Opus at STOI 0.993 and AAC-LC at 0.990,
 * where 32 kb/s drops AAC to 0.971. THE AAC FIGURES COME FROM FFMPEG'S ENCODER AS A PROXY (desktop
 * Chrome's AAC encoder answers 96 or 128 kb/s whatever is asked). A phone encoder that ignores 48 kb/s,
 * or sounds worse at it, reopens this choice: the bench-phone reading decides.
 */

/** The bitrate asked of the recorder, in bits per second, mono speech. */
export const VOICE_NOTE_AUDIO_BPS = 48_000;

/**
 * The `MediaRecorder` options of a voice note: the container the page picked (none when the engine
 * has no candidate) and the speech bitrate. An engine that snaps the rate to its own set (desktop
 * Chrome's AAC encoder answers 96 or 128 kb/s whatever is asked) still reports what it granted in the capture line (`bps=`).
 */
export function voiceNoteRecorderOptions(mimeType: string | undefined): MediaRecorderOptions {
  const options: MediaRecorderOptions = { audioBitsPerSecond: VOICE_NOTE_AUDIO_BPS };
  if (mimeType) options.mimeType = mimeType;
  Log.d(
    'voice-note',
    `recorder options: mime=${mimeType ?? 'engine default'} bps=${VOICE_NOTE_AUDIO_BPS}`
  );
  return options;
}
