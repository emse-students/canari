import manifest from './assets.manifest.json';

/**
 * ONE FILE OF THE ON-DEVICE TRANSCRIPTION KIT, as the manifest pins it: where it is served, how big
 * it is and the SHA-256 it must have. The manifest is built by `tools/transcription-assets` from the
 * model's pinned revision and from the exact `onnxruntime-web` the lockfile resolves; a file whose
 * bytes differ is refused before it is stored ({@link ./assetStore}).
 */
export interface TranscriptionAsset {
  /** Path under the kit's directory, e.g. `whisper-base/config.json`. */
  path: string;
  bytes: number;
  sha256: string;
}

/** The kit's version, part of every URL: a new model is a new directory, never an overwrite. */
const TRANSCRIPTION_KIT_VERSION: string = manifest.version;

/**
 * Where the kit is served FROM: this app's own origin, never a third party. The page's CSP
 * (`connect-src 'self'`) enforces it, and it is the point: a host that learns who transcribes is a
 * host that learns who sends voice notes (charter principle 1, [principes](docs/principes.md)).
 */
export const TRANSCRIPTION_KIT_BASE = `/transcription/${TRANSCRIPTION_KIT_VERSION}/`;

/** The model's id as the runtime resolves it: a directory of the kit. */
export const TRANSCRIPTION_MODEL_ID: string = manifest.model;

/** The two engines a kit can be for: the live one is TinyASR, whisper-small is the documented rollback. */
export type TranscriptionEngine = 'tinyasr' | 'whisper';

/**
 * Reads the engine a manifest declares. Unknown is a thrown error, never a default: a manifest
 * whose engine this build cannot run must fail loudly at load, not pick another model silently.
 */
export function engineOfManifest(value: string): TranscriptionEngine {
  if (value === 'tinyasr' || value === 'whisper') return value;
  console.error('[transcription] the manifest names an unknown engine', value);
  throw new Error(`unknown transcription engine "${value}"`);
}

/** The engine the shipped kit is for: the worker runs this one, the manifest is what moves it (rollback = swap the manifest). */
export const TRANSCRIPTION_ENGINE: TranscriptionEngine = engineOfManifest(manifest.engine);

/** Kit path of the speech pack for each language the app offers (TinyASR packs cover several languages each). */
export const TRANSCRIPTION_PACKS: Readonly<Record<string, string>> = manifest.packs ?? {};
/** Kit paths of the two WebAssembly builds, the faster one needing relaxed SIMD. */
export const TRANSCRIPTION_WASM = manifest.wasm;
/** Kit path of the voice-activity model. */
export const TRANSCRIPTION_VAD_PATH: string = manifest.vad;
/** Kit path of the punctuation model. */
export const TRANSCRIPTION_PUNCTUATION_PATH: string = manifest.punctuation;

/**
 * The files a run in `language` needs: everything the kit holds EXCEPT the packs of the other
 * languages, so a French user fetches the French pack and the shared files only (about 36 MB), and
 * English later fetches just its own pack. A kit with no packs (the whisper rollback) is needed whole.
 */
export function assetsForLanguage(
  assets: readonly TranscriptionAsset[],
  language: string
): TranscriptionAsset[] {
  const own = packPathOfLanguage(language);
  const others = new Set(Object.values(TRANSCRIPTION_PACKS).filter((path) => path !== own));
  return assets.filter((file) => !others.has(file.path));
}

/** Bytes of {@link assetsForLanguage}: what the first consent for that language names. */
export function kitBytesForLanguage(language: string): number {
  return assetsForLanguage(TRANSCRIPTION_ASSETS, language).reduce((sum, f) => sum + f.bytes, 0);
}

/** The pack that hears `language` (ISO 639-1), or `null` when the kit has none: the caller types the failure. */
export function packPathOfLanguage(language: string): string | null {
  return TRANSCRIPTION_PACKS[language] ?? null;
}

/** Every file the consent covers, in download order. */
export const TRANSCRIPTION_ASSETS: readonly TranscriptionAsset[] = manifest.files.map((file) => ({
  path: file.path,
  bytes: file.bytes,
  sha256: file.sha256,
}));

/** What the consent names and the progress bar counts: the exact sum of the files, in bytes. */
export const TRANSCRIPTION_TOTAL_BYTES: number = TRANSCRIPTION_ASSETS.reduce(
  (sum, file) => sum + file.bytes,
  0
);

/** The kit URL of a manifest path. */
export function assetUrl(path: string): string {
  return `${TRANSCRIPTION_KIT_BASE}${path}`;
}

/** The path under the kit of a URL the runtime asked for, or `null` when it is not the kit's. */
export function assetPathOfUrl(url: string, origin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch (err) {
    console.debug('[transcription] not a URL, not a kit file', url, err);
    return null;
  }
  if (parsed.origin !== origin) return null;
  if (!parsed.pathname.startsWith(TRANSCRIPTION_KIT_BASE)) return null;
  return decodeURIComponent(parsed.pathname.slice(TRANSCRIPTION_KIT_BASE.length));
}

/** The manifest entry of a path, or `undefined` for a file the kit does not own. */
export function assetOfPath(path: string): TranscriptionAsset | undefined {
  return TRANSCRIPTION_ASSETS.find((file) => file.path === path);
}

/**
 * The biggest first download any language asks for (languages read from the manifest's packs): what
 * the "not enough room" sentence names. A kit with no packs is needed whole.
 */
export const TRANSCRIPTION_LARGEST_DOWNLOAD_BYTES: number = Object.keys(TRANSCRIPTION_PACKS).length
  ? Math.max(...Object.keys(TRANSCRIPTION_PACKS).map(kitBytesForLanguage))
  : TRANSCRIPTION_TOTAL_BYTES;
