import { m } from '$lib/paraglide/messages';
import { formatFileSize } from '$lib/utils/fileSize';
import { TRANSCRIPTION_LARGEST_DOWNLOAD_BYTES } from './assets';
import {
  TranscriptionKitError,
  type KitProgress,
  type KitStatus,
  type TranscriptionKitFault,
} from './assetStore';
import { AudioDecodeError } from './audioSamples';
import { NativeSpeechError, type NativeSpeechFault } from './nativeSpeech';
import { collapseRepetitions } from './repetition';
import type { NoteId } from './transcriptCache';
import { TranscribeRunError, type TranscribeRunFault } from './transcriber';
import type { TranscribeStage } from './whisperProtocol';

/** Where one note's transcription stands. `asking` is the consent dialog being open. */
export type TranscriptionPhase =
  | 'idle'
  | 'asking'
  | 'downloading'
  | 'loading'
  | 'transcribing'
  | 'done'
  | 'failed';

/** Every reason the flow can end in `failed`, typed: the sentence is chosen from this, never from a message. */
export type TranscriptionFailure =
  | TranscriptionKitFault
  | TranscribeRunFault
  | 'decode'
  | 'kit-missing'
  | 'memory'
  | Exclude<NativeSpeechFault, 'no-speech' | 'failed'>;

/** What the flow needs from the outside; the production wiring is `voiceTranscriptionDeps.ts`. */
export interface TranscriptionDeps {
  /** What is stored and what `language` still needs. */
  kitStatus: (language: string) => Promise<KitStatus>;
  downloadKit: (options: {
    /** The language the run is for: only its pack and the shared files are fetched. */
    language: string;
    onProgress: (progress: KitProgress) => void;
    signal: AbortSignal;
  }) => Promise<void>;
  removeKit: () => Promise<void>;
  /** The note's bytes, from the blob the player already holds. */
  readNote: () => Promise<ArrayBuffer>;
  decode: (bytes: ArrayBuffer) => Promise<Float32Array<ArrayBuffer>>;
  transcribe: (
    samples: Float32Array<ArrayBuffer>,
    language: string,
    options: {
      signal: AbortSignal;
      onStage: (stage: TranscribeStage) => void;
      onProgress: (done: number, total: number) => void;
      onPartial: (text: string) => void;
    }
  ) => Promise<string>;
  /** Asks the user for the download, naming its size. `true` only for a yes. */
  askConsent: (sizeLabel: string) => Promise<boolean>;
  /** Can this device hold the model? Asked BEFORE any download: a refusal costs nothing. */
  memoryAllows: () => boolean;
  recall: (note: NoteId) => Promise<string | null>;
  remember: (note: NoteId, text: string) => Promise<void>;
  language: () => string;
  /**
   * Whether the engine keeps a model on the device the user can remove. The system recogniser does
   * not (its language packs are the system's, in its settings), so the removal is not offered. A phone
   * only knows which engine it has after asking the platform, hence the async form.
   */
  managesModel?: boolean | (() => Promise<boolean>);
}

/** The sentence for a failure. A `switch`, so every call is visible to the Paraglide compiler. */
export function failureMessage(failure: TranscriptionFailure): string {
  switch (failure) {
    case 'unreachable':
      return m.voice_transcribe_error_unreachable();
    case 'not-found':
      return m.voice_transcribe_error_not_found();
    case 'integrity':
      return m.voice_transcribe_error_integrity();
    case 'storage':
      return m.voice_transcribe_error_storage({
        size: formatFileSize(TRANSCRIPTION_LARGEST_DOWNLOAD_BYTES),
      });
    case 'unsupported':
      return m.voice_transcribe_error_unsupported();
    case 'decode':
      return m.voice_transcribe_error_decode();
    case 'empty':
      return m.voice_transcribe_error_empty();
    case 'kit-missing':
      return m.voice_transcribe_error_kit_missing();
    case 'memory':
      return m.voice_transcribe_error_memory();
    case 'language-pack-missing':
      return m.voice_transcribe_error_language_pack();
    case 'permission-denied':
      return m.voice_transcribe_error_permission();
    case 'os-too-old':
      return m.voice_transcribe_error_os_too_old();
    case 'aborted':
    case 'runtime':
      return m.voice_transcribe_error_runtime();
  }
}

/**
 * The transcription of ONE voice note: a small state machine the player's block draws.
 *
 * The order is fixed and every step is a decision logged here: a stored transcript is shown without
 * any work; otherwise the kit is checked, the consent is asked ONLY when files are missing (and names
 * exactly what is still to fetch), the kit is downloaded and verified, the note is decoded, and the
 * worker transcribes it. A cancel at any step aborts the one signal that every step honours, so
 * there is no step a cancel cannot reach and no state it leaves half-written.
 */
export class VoiceTranscription {
  phase = $state<TranscriptionPhase>('idle');
  /** 0..1 of the current download or transcription. */
  fraction = $state(0);
  text = $state<string | null>(null);
  /** The text of the chunks finished so far, drawn while a run is still going. */
  partial = $state('');
  /** Whether the stored text is drawn: hiding it deletes nothing. */
  shown = $state(true);
  failure = $state<TranscriptionFailure | null>(null);
  /** The model is stored on this device: the removal is offered. */
  kitOnDevice = $state(false);
  /** Bytes of the model stored on this device (every language), what the removal frees. */
  storedBytes = $state(0);

  private abort: AbortController | null = null;

  constructor(
    private readonly note: NoteId,
    private readonly deps: TranscriptionDeps
  ) {}

  /** Reads the stored transcript and the kit's presence. Never rejects. */
  async load(): Promise<void> {
    console.debug('[transcription] load');
    try {
      const stored = await this.deps.recall(this.note);
      if (stored !== null) {
        this.text = stored;
        this.phase = 'done';
      }
      if (await this.managesModel()) {
        const status = await this.deps.kitStatus(this.deps.language());
        this.storedBytes = status.storedBytes;
        this.kitOnDevice = status.storedBytes > 0;
      }
    } catch (err) {
      console.warn('[transcription] could not read what is stored', err);
    }
  }

  /** Whether the engine keeps a removable model (see {@link TranscriptionDeps.managesModel}). */
  private async managesModel(): Promise<boolean> {
    const declared = this.deps.managesModel;
    return typeof declared === 'function' ? declared() : declared !== false;
  }

  /** True while something runs that a cancel can stop. */
  get busy(): boolean {
    return (
      this.phase === 'downloading' || this.phase === 'loading' || this.phase === 'transcribing'
    );
  }

  /**
   * The other of the two languages the model is told about: the one a "wrong language" redo uses.
   */
  get otherLanguage(): 'fr' | 'en' {
    return this.deps.language() === 'en' ? 'fr' : 'en';
  }

  /**
   * Starts (or retries) the transcription. A second call while busy is ignored. `language` overrides
   * the interface language for THIS run: a note spoken in the other one is wrong in its sound, and the
   * model is told which language to hear (the stored text is replaced only when the run succeeds).
   */
  async start(language?: string): Promise<void> {
    if (this.busy || this.phase === 'asking') {
      console.debug('[transcription] start ignored, already in progress', this.phase);
      return;
    }
    this.failure = null;
    this.fraction = 0;
    this.partial = '';
    if (!this.deps.memoryAllows()) {
      console.warn('[transcription] refused: this device reports too little memory for the model');
      this.failure = 'memory';
      this.phase = 'failed';
      return;
    }
    const controller = new AbortController();
    this.abort = controller;
    try {
      const spoken = language ?? this.deps.language();
      const status = await this.deps.kitStatus(spoken);
      if (!status.ready) {
        this.phase = 'asking';
        const agreed = await this.deps.askConsent(formatFileSize(status.missingBytes));
        if (!agreed) {
          console.debug('[transcription] download declined');
          this.phase = this.text === null ? 'idle' : 'done';
          return;
        }
        this.phase = 'downloading';
        await this.deps.downloadKit({
          language: spoken,
          signal: controller.signal,
          onProgress: (progress) => {
            this.fraction =
              progress.totalBytes > 0 ? progress.loadedBytes / progress.totalBytes : 0;
          },
        });
        this.kitOnDevice = await this.managesModel();
        if (this.kitOnDevice) this.storedBytes = (await this.deps.kitStatus(spoken)).storedBytes;
      }
      this.phase = 'loading';
      this.fraction = 0;
      let samples: Float32Array<ArrayBuffer>;
      try {
        samples = await this.deps.decode(await this.deps.readNote());
      } catch (err) {
        console.warn('[transcription] the note could not be prepared', err);
        throw err instanceof AudioDecodeError ? err : new AudioDecodeError('unreadable note');
      }
      console.debug(
        '[transcription] transcribing in',
        spoken,
        language ? '(chosen)' : '(interface)'
      );
      const raw = await this.deps.transcribe(samples, spoken, {
        signal: controller.signal,
        onStage: (stage) => {
          this.phase = stage;
        },
        onProgress: (done, total) => {
          this.fraction = total > 0 ? done / total : 0;
        },
        onPartial: (text) => {
          this.partial = text;
        },
      });
      const cleaned = collapseRepetitions(raw);
      this.text = cleaned;
      this.partial = '';
      this.shown = true;
      this.phase = 'done';
      await this.deps.remember(this.note, cleaned);
    } catch (err) {
      this.end(err);
    } finally {
      if (this.abort === controller) this.abort = null;
    }
  }

  /** Stops whatever runs. The files already verified stay: a retry resumes at the next file. */
  cancel(): void {
    console.debug('[transcription] cancel requested', this.phase);
    this.abort?.abort();
  }

  /** Hides or shows the stored text. */
  toggleShown(): void {
    this.shown = !this.shown;
  }

  /** Deletes the model from this device. Stored transcripts stay: they are text, and they are the user's. */
  async removeModel(): Promise<void> {
    console.debug('[transcription] removing the model');
    try {
      await this.deps.removeKit();
      this.kitOnDevice = false;
      this.storedBytes = 0;
    } catch (err) {
      console.warn('[transcription] the model could not be removed', err);
    }
  }

  private end(err: unknown): void {
    const fault = classify(err);
    if (fault === 'aborted') {
      console.debug('[transcription] ended by the user');
      this.phase = this.text === null ? 'idle' : 'done';
      return;
    }
    console.warn('[transcription] ended in failure', fault, err);
    this.failure = fault;
    this.phase = 'failed';
  }
}

/** The one place an error becomes a typed failure; nothing reads a message. */
export function classify(err: unknown): TranscriptionFailure {
  if (err instanceof TranscriptionKitError) return err.fault;
  if (err instanceof AudioDecodeError) return 'decode';
  if (err instanceof TranscribeRunError) return err.fault;
  if (err instanceof NativeSpeechError) {
    // "nothing heard" is the engine-independent sentence; a plain failure is the generic one.
    if (err.fault === 'no-speech') return 'empty';
    if (err.fault === 'failed') return 'runtime';
    return err.fault;
  }
  console.error('[transcription] an error of no known type', err);
  return 'runtime';
}
