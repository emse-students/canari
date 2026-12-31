import {
  assetOfPath,
  assetsForLanguage,
  assetUrl,
  TRANSCRIPTION_ASSETS,
  type TranscriptionAsset,
} from './assets';
import { sha256Hex as sha256HexOfBytes } from '$lib/vss/hash';

/** The Cache Storage bucket of the kit. The version is in the file URLs, not here: one bucket, one `removeKit`. */
const TRANSCRIPTION_CACHE_NAME = 'canari-transcription-kit';

/**
 * Why the kit could not be stored, as a TYPE decided where it happened - the UI maps it to a
 * sentence and never reads a message.
 *
 * - `aborted`: the caller's signal fired. Not a failure.
 * - `unsupported`: this engine has no Cache Storage or no SubtleCrypto (an insecure page).
 * - `unreachable`: the request itself failed (no network, a drop mid-body).
 * - `not-found`: the server answered, and the file is not there (the host does not serve the kit yet).
 * - `integrity`: the bytes arrived and are NOT the pinned ones. Never stored.
 * - `storage`: the device has no room (quota), or the write was refused.
 */
export type TranscriptionKitFault =
  | 'aborted'
  | 'unsupported'
  | 'unreachable'
  | 'not-found'
  | 'integrity'
  | 'storage';

/** Every failure of {@link downloadKit}, with the file it concerns. */
export class TranscriptionKitError extends Error {
  constructor(
    readonly fault: TranscriptionKitFault,
    readonly path: string | null,
    message: string
  ) {
    super(message);
    this.name = 'TranscriptionKitError';
  }
}

/** The seams a test replaces; the defaults are the page's own. */
export interface KitEnvironment {
  openCache: () => Promise<Cache>;
  fetchFile: (url: string, signal?: AbortSignal) => Promise<Response>;
  digest: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;
  /** Free bytes the origin may still store, or `null` when the engine will not say. */
  freeBytes: () => Promise<number | null>;
  origin: string;
  /** Every file the kit is made of: the manifest, unless a test brings a small one. Purge and reads use ALL of it. */
  assets: readonly TranscriptionAsset[];
  /**
   * The language a run is for. Set, only the files that language needs are required and fetched
   * ({@link assetsForLanguage}); unset, the whole kit is.
   */
  language?: string;
}

/** The files this environment requires: all of them, or those of its language. */
function neededOf(env: KitEnvironment): readonly TranscriptionAsset[] {
  return env.language ? assetsForLanguage(env.assets, env.language) : env.assets;
}

/** The environment of the page, scoped to the files `language` needs. */
export function kitEnvironmentFor(language: string): KitEnvironment {
  return { ...defaultEnvironment(), language };
}

/** SHA-256 of `bytes`, lowercase hex, or the typed `unsupported` fault where SubtleCrypto is absent. */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new TranscriptionKitError('unsupported', null, 'SubtleCrypto is not available');
  }
  return sha256HexOfBytes(bytes);
}

function defaultEnvironment(): KitEnvironment {
  return {
    openCache: async () => {
      if (typeof caches === 'undefined') {
        throw new TranscriptionKitError('unsupported', null, 'Cache Storage is not available');
      }
      return caches.open(TRANSCRIPTION_CACHE_NAME);
    },
    fetchFile: (url, signal) =>
      fetch(url, {
        signal,
        credentials: 'omit',
        cache: 'no-store',
        // The kit is asked for by the page that holds the user's notes: no URL of it leaves in a Referer.
        referrerPolicy: 'no-referrer',
      }),
    digest: sha256Hex,
    freeBytes: async () => {
      const estimate = await navigator.storage?.estimate?.();
      if (!estimate || estimate.quota === undefined || estimate.usage === undefined) return null;
      return estimate.quota - estimate.usage;
    },
    origin: typeof location === 'undefined' ? 'http://localhost' : location.origin,
    assets: TRANSCRIPTION_ASSETS,
  };
}

/** The key a kit file is stored under: its absolute URL, so a runtime that asks by URL finds it. */
function cacheKey(env: KitEnvironment, path: string): string {
  return new URL(assetUrl(path), env.origin).href;
}

/**
 * Deletes what the cache holds that the CURRENT manifest does not name: the files of an older kit
 * version (a manifest bump is a new directory, so the old one is never asked for again and would sit
 * on the device for good). Best effort per entry: a refused delete is logged, never thrown, the next
 * download retries it.
 */
async function purgeStale(cache: Cache, env: KitEnvironment): Promise<void> {
  const wanted = new Set(env.assets.map((file) => cacheKey(env, file.path)));
  let keys: readonly Request[];
  try {
    keys = await cache.keys();
  } catch (err) {
    console.warn('[transcription] could not list the kit cache to purge old versions', err);
    return;
  }
  for (const request of keys) {
    if (wanted.has(request.url)) continue;
    try {
      const removed = await cache.delete(request);
      console.debug('[transcription] purged a file of an older kit', { removed });
    } catch (err) {
      console.warn('[transcription] could not purge a file of an older kit', err);
    }
  }
}

/** What is stored and what is not. Reads only the cache: no request, no byte counted. */
export interface KitStatus {
  /** Every file the language needs is stored. */
  ready: boolean;
  missing: TranscriptionAsset[];
  /** Bytes still to fetch. */
  missingBytes: number;
  /** Bytes of the kit stored on this device, whichever language they serve: what a removal frees. */
  storedBytes: number;
}

/**
 * Asks the cache which files of the kit it holds. A file is stored ONLY after its hash matched
 * ({@link downloadKit}), so presence is the proof; this never re-hashes 90 MB to answer a button.
 */
export async function kitStatus(env: KitEnvironment = defaultEnvironment()): Promise<KitStatus> {
  console.debug('[transcription] kit status asked');
  const cache = await env.openCache();
  // An older kit version (the 266 MB whisper one) is dropped as soon as the status is asked, so a
  // user who never transcribes again does not keep it: the status is read whenever a note is drawn.
  await purgeStale(cache, env);
  const needed = new Set(neededOf(env).map((file) => file.path));
  const missing: TranscriptionAsset[] = [];
  let storedBytes = 0;
  for (const file of env.assets) {
    if (await cache.match(cacheKey(env, file.path))) storedBytes += file.bytes;
    else if (needed.has(file.path)) missing.push(file);
  }
  console.debug('[transcription] kit status', { language: env.language, missing: missing.length });
  return {
    ready: missing.length === 0,
    missing,
    missingBytes: missing.reduce((sum, file) => sum + file.bytes, 0),
    storedBytes,
  };
}

/** Progress of {@link downloadKit}: bytes of the kit in hand (files already stored count) and its total. */
export interface KitProgress {
  loadedBytes: number;
  totalBytes: number;
}

/** Reads a response body to one buffer, reporting each chunk, and refuses one that is not the pinned size. */
async function readBody(
  response: Response,
  file: TranscriptionAsset,
  onChunk: (bytes: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(file.bytes);
  let offset = 0;
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    if (whole.length !== file.bytes) {
      throw new TranscriptionKitError(
        'integrity',
        file.path,
        `${file.path}: ${whole.length} bytes, expected ${file.bytes}`
      );
    }
    onChunk(whole.length);
    return whole;
  }
  for (;;) {
    if (signal?.aborted) {
      await reader.cancel();
      throw new TranscriptionKitError('aborted', file.path, 'aborted');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > file.bytes) {
      await reader.cancel();
      throw new TranscriptionKitError(
        'integrity',
        file.path,
        `${file.path}: more than the ${file.bytes} bytes pinned`
      );
    }
    out.set(value, offset);
    offset += value.length;
    onChunk(value.length);
  }
  if (offset !== file.bytes) {
    throw new TranscriptionKitError(
      'integrity',
      file.path,
      `${file.path}: ${offset} bytes, expected ${file.bytes}`
    );
  }
  return out;
}

/**
 * Downloads every missing file of the kit from THIS origin, one at a time, and stores each ONLY
 * after its size and SHA-256 match the manifest. A drop mid-way keeps the files already verified: the
 * next call fetches the rest (file granularity, no byte-range resume to get wrong).
 *
 * Nothing here is a fallback: one URL per file, no mirror. A host that does not serve the kit is
 * `not-found`, a say-so the user reads, never another host.
 */
export async function downloadKit(
  options: { onProgress?: (progress: KitProgress) => void; signal?: AbortSignal } = {},
  env: KitEnvironment = defaultEnvironment()
): Promise<void> {
  const { onProgress, signal } = options;
  console.debug('[transcription] kit download requested');
  const cache = await env.openCache();
  const status = await kitStatus(env);
  const totalBytes = neededOf(env).reduce((sum, file) => sum + file.bytes, 0);
  if (status.ready) {
    console.debug('[transcription] kit already stored, nothing to fetch');
    onProgress?.({ loadedBytes: totalBytes, totalBytes: totalBytes });
    return;
  }
  await purgeStale(cache, env);
  const free = await env.freeBytes();
  if (free !== null && free < status.missingBytes) {
    console.warn('[transcription] not enough room for the kit', {
      free,
      needed: status.missingBytes,
    });
    throw new TranscriptionKitError('storage', null, 'not enough free storage for the kit');
  }
  let loaded = totalBytes - status.missingBytes;
  onProgress?.({ loadedBytes: loaded, totalBytes: totalBytes });
  for (const file of status.missing) {
    if (signal?.aborted) throw new TranscriptionKitError('aborted', file.path, 'aborted');
    console.debug('[transcription] fetching', file.path, file.bytes);
    let response: Response;
    try {
      response = await env.fetchFile(assetUrl(file.path), signal);
    } catch (err) {
      if (signal?.aborted) throw new TranscriptionKitError('aborted', file.path, 'aborted');
      console.warn('[transcription] kit file unreachable', file.path, err);
      throw new TranscriptionKitError('unreachable', file.path, `${file.path}: request failed`);
    }
    if (response.status === 404) {
      console.warn('[transcription] the host does not serve the kit file', file.path);
      throw new TranscriptionKitError('not-found', file.path, `${file.path}: 404`);
    }
    if (!response.ok) {
      console.warn('[transcription] kit file refused', file.path, response.status);
      throw new TranscriptionKitError(
        'unreachable',
        file.path,
        `${file.path}: HTTP ${response.status}`
      );
    }
    const before = loaded;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readBody(
        response,
        file,
        (chunk) => {
          loaded += chunk;
          onProgress?.({ loadedBytes: loaded, totalBytes: totalBytes });
        },
        signal
      );
    } catch (err) {
      loaded = before;
      if (err instanceof TranscriptionKitError) {
        if (err.fault === 'integrity') console.error('[transcription] kit file size', err.message);
        throw err;
      }
      if (signal?.aborted) throw new TranscriptionKitError('aborted', file.path, 'aborted');
      console.warn('[transcription] kit body dropped', file.path, err);
      throw new TranscriptionKitError('unreachable', file.path, `${file.path}: body dropped`);
    }
    const digest = await env.digest(bytes);
    if (digest !== file.sha256) {
      console.error('[transcription] kit file hash differs from the manifest', file.path, digest);
      throw new TranscriptionKitError('integrity', file.path, `${file.path}: hash mismatch`);
    }
    try {
      await cache.put(
        cacheKey(env, file.path),
        new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
      );
    } catch (err) {
      console.error('[transcription] kit file could not be stored', file.path, err);
      throw new TranscriptionKitError('storage', file.path, `${file.path}: cache write refused`);
    }
  }
  console.debug('[transcription] kit stored and verified');
}

/**
 * A stored file, or `null`. The runtime asks for files by URL; this answers only for the kit's own
 * paths and only from the cache - there is no network behind it, so after the download the
 * transcription works with no connection.
 */
export async function readKitFile(
  path: string,
  env: KitEnvironment = defaultEnvironment()
): Promise<Response | null> {
  if (!assetOfPath(path)) {
    console.warn('[transcription] a file outside the manifest was asked for', path);
    return null;
  }
  const cache = await env.openCache();
  return (await cache.match(cacheKey(env, path))) ?? null;
}

/** Deletes the kit from this device. The only way out for the user, and for a changed manifest. */
export async function removeKit(): Promise<void> {
  console.debug('[transcription] kit removal requested');
  if (typeof caches === 'undefined') return;
  const removed = await caches.delete(TRANSCRIPTION_CACHE_NAME);
  console.debug('[transcription] kit removed', { removed });
}
