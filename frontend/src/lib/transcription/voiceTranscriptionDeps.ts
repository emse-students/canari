import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { VOICE_TRANSCRIPTION_COMPILED } from '$lib/features';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { decodeToWhisperSamples } from './audioSamples';
import { downloadKit, kitStatus, removeKit } from './assetStore';
import { recallTranscript, rememberTranscript } from './transcriptCache';
import { transcribeSamples } from './transcriber';
import type { TranscriptionDeps } from './voiceTranscription.svelte';
import { createVoiceTranscribeWorker } from './workerFactory';

/**
 * Whether this build and this engine can offer "Transcrire" through the WEB path.
 *
 * Not on the native shells: there the system's offline recogniser is the path (owner decision of
 * 2026-12-16, `docs/wiki/frontend/voice-transcription.md`), and until that plugin ships the action is
 * absent rather than quietly using the 90 MB model inside a phone's web view. Arguments are explicit
 * so a test states the engine it means.
 */
export function voiceTranscriptionAvailable(
  engine: {
    compiled: boolean;
    native: boolean;
    hasWorker: boolean;
    hasWasm: boolean;
    hasCacheStorage: boolean;
  } = {
    compiled: VOICE_TRANSCRIPTION_COMPILED,
    native: isTauriRuntime(),
    hasWorker: typeof Worker !== 'undefined',
    hasWasm: typeof WebAssembly !== 'undefined',
    hasCacheStorage: typeof caches !== 'undefined',
  }
): boolean {
  return (
    engine.compiled &&
    !engine.native &&
    engine.hasWorker &&
    engine.hasWasm &&
    engine.hasCacheStorage
  );
}

/** The production wiring of one note's transcription: the page's own cache, worker, dialog and local copy. */
export function productionTranscriptionDeps(noteSrc: () => string): TranscriptionDeps {
  return {
    kitStatus: () => kitStatus(),
    downloadKit: (options) => downloadKit(options),
    removeKit: () => removeKit(),
    readNote: async () => (await fetch(noteSrc())).arrayBuffer(),
    decode: decodeToWhisperSamples,
    transcribe: (samples, language, options) =>
      transcribeSamples(samples, language, {
        ...options,
        createWorker: createVoiceTranscribeWorker,
      }),
    askConsent: (size) =>
      showConfirm(m.voice_transcribe_consent({ size }), {
        confirmLabel: m.voice_transcribe_consent_confirm({ size }),
        cancelLabel: m.voice_transcribe_consent_cancel(),
      }),
    recall: recallTranscript,
    remember: rememberTranscript,
    language: () => (getLocale() === 'en' ? 'en' : 'fr'),
  };
}
