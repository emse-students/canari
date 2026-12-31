import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { VOICE_TRANSCRIPTION_COMPILED } from '$lib/features';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { coreUrl } from '$lib/utils/apiUrl';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { decodeToWhisperSamples } from './audioSamples';
import { downloadKit, kitEnvironmentFor, kitStatus, removeKit } from './assetStore';
import { nativeKitDownload, nativeKitRemove, nativeKitStatus } from './nativeKit';
import { nativeSpeechAvailable, nativeSpeechEngine, nativeTranscribe } from './nativeSpeech';
import { recallTranscript, rememberTranscript } from './transcriptCache';
import { transcribeSamples } from './transcriber';
import type { TranscriptionDeps } from './voiceTranscription.svelte';
import { createVoiceTranscribeWorker } from './workerFactory';

/**
 * Whether this build and this engine can offer "Transcrire" through the WEB path.
 *
 * Not on the native shells: there the system's offline recogniser is the path (owner decision of
 * 2026-12-16, `docs/wiki/frontend/voice-transcription.md`), asked through
 * {@link nativeTranscriptionAvailable}, never the model inside a phone's web view. Arguments
 * are explicit so a test states the engine it means.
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
 * The smallest `navigator.deviceMemory` (GiB, a coarse hint capped at 8) the model is offered on: TinyASR
 * holds about 120 MB of wasm memory for a run (measured 2026-12-31), so only a device reporting less than
 * 1 GiB is refused. The whisper-small rollback needed 4 GiB; raise this with it if the manifest is rolled back.
 */
const MIN_DEVICE_MEMORY_GB = 1;

/** What the browser reports, or `null` when it does not say (Firefox, Safari: nothing to refuse on). */
function deviceMemoryGb(): number | null {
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
    kitStatus: (language) => kitStatus(kitEnvironmentFor(language)),
    downloadKit: ({ language, ...options }) => downloadKit(options, kitEnvironmentFor(language)),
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

/**
 * Whether this build and this phone can offer "Transcrire" through the SYSTEM's offline recogniser:
 * the switch is on, this is a mobile shell, and the platform says it can read a file offline (Android
 * 13+, iOS). Asked of the platform, so the action is absent (not offered and broken) elsewhere.
 */
export async function nativeTranscriptionAvailable(
  engine: { compiled: boolean; mobile: boolean; ask: () => Promise<boolean> } = {
    compiled: VOICE_TRANSCRIPTION_COMPILED,
    mobile: isMobileTauriRuntime(),
    ask: () => nativeSpeechAvailable(),
  }
): Promise<boolean> {
  if (!engine.compiled || !engine.mobile) return false;
  return engine.ask();
}

/** The phone's side of the model steps, replaceable by a test. */
export interface PhoneEngine {
  /** Which engine this phone has: `tinyasr` is the only one with a model of ours. */
  hasKit: () => Promise<boolean>;
  status: typeof nativeKitStatus;
  download: typeof nativeKitDownload;
  remove: typeof nativeKitRemove;
  /** The estate origin the pack is fetched from (the plugin refuses any other). */
  origin: () => string;
}

const productionPhoneEngine: PhoneEngine = {
  hasKit: async () => (await nativeSpeechEngine()) === 'tinyasr',
  status: nativeKitStatus,
  download: nativeKitDownload,
  remove: nativeKitRemove,
  origin: () => new URL(coreUrl()).origin,
};

/**
 * The production wiring of one note's transcription on a phone. The PLUGIN chose the engine
 * (`nativeSpeechEngine`): with the platform's recogniser there is no model of ours, so the kit steps
 * answer "nothing to do" and the removal is not offered (the platform owns its language packs); with
 * TinyASR the phone has a pack to fetch, so the SAME consent, download progress and removal as the web
 * are drawn, the plugin doing the download and the SHA-256 check. The audio is decoded by the web view,
 * handed to the plugin as a WAV and read there on the device; nothing is sent anywhere.
 */
export function nativeTranscriptionDeps(
  noteSrc: () => string,
  phone: PhoneEngine = productionPhoneEngine
): TranscriptionDeps {
  return {
    kitStatus: async (language) =>
      (await phone.hasKit())
        ? phone.status(language)
        : { ready: true, missing: [], missingBytes: 0, storedBytes: 0 },
    downloadKit: async ({ language, onProgress, signal }) => {
      if (!(await phone.hasKit())) return;
      await phone.download({ language, origin: phone.origin(), onProgress, signal });
    },
    removeKit: async () => {
      if (await phone.hasKit()) await phone.remove();
    },
    managesModel: () => phone.hasKit(),
    readNote: async () => (await fetch(noteSrc())).arrayBuffer(),
    decode: decodeToWhisperSamples,
    transcribe: async (samples, language, options) => {
      options.onStage('transcribing');
      return nativeTranscribe(samples, language, options.signal);
    },
    memoryAllows: () => true,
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
