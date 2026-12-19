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
 * absent rather than quietly using the 250 MB model inside a phone's web view. Arguments are explicit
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

/**
 * The smallest `navigator.deviceMemory` (GiB, a coarse hint capped at 8) the model is offered on: the
 * runtime holds about 250 MB of model files plus the buffers of a 30 second window, a few hundred MB
 * more on top of the page itself. Below it the page says so instead of letting the tab die.
 */
const MIN_DEVICE_MEMORY_GB = 4;

/** What the browser reports, or `null` when it does not say (Firefox, Safari: nothing to refuse on). */
export function deviceMemoryGb(): number | null {
  const value = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof value === 'number' ? value : null;
}

/** A reported amount below the floor is a refusal; an unreported one is not (the runtime then types its own failure). */
export function memoryAllows(reportedGb: number | null): boolean {
  return reportedGb === null || reportedGb >= MIN_DEVICE_MEMORY_GB;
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
    memoryAllows: () => memoryAllows(deviceMemoryGb()),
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
