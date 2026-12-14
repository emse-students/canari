/**
 * THE ONE SHAPE A PICKED MEDIA HAS BEFORE IT IS BYTES IN THE PAGE: a size, a type, and a `slice`.
 *
 * A web `File` (an input's pick, a drop, a recorder's `Blob`) satisfies it as it is. A file the
 * native picker copied into the app's cache (iOS) satisfies it through `nativePickedFile.ts`, whose
 * `slice` asks Rust for that range ONLY - so the encoder and the uploader are written once, against
 * this type, and a 1.8 GB video costs the WebView one slice at a time, never the whole file (the
 * page died of exactly that, 2026-12-14).
 */

/** What `slice` returns: something that can hand its bytes over - a `Blob` is one. */
export interface PickedSlice {
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** A media that is read by ranges. */
export interface PickedMediaSource {
  /** Its size in bytes, known BEFORE any byte is read. */
  readonly size: number;
  /** Its MIME type, `''` when unknown (as a browser leaves it). */
  readonly type: string;
  /** Its file name, when it has one (a `Blob` has none). */
  readonly name?: string;
  /** The bytes from `start` up to (not including) `end`, clamped to the size as `Blob.slice` is. */
  slice(start: number, end: number): PickedSlice;
}

/** The longest range assembled into ONE buffer when a source is turned into a `File`. */
export const ASSEMBLY_CHUNK_BYTES = 4 * 1024 * 1024;

/** The range `[start, end)` of `source` as a `Uint8Array`. */
export async function readRange(
  source: PickedMediaSource,
  start: number,
  end: number
): Promise<Uint8Array> {
  return new Uint8Array(await source.slice(start, end).arrayBuffer());
}

/**
 * The options of a mediabunny `CustomSource` over `source`: the demuxer reads the container by
 * ranges, as it did through `BlobSource`, and a native source is asked for those ranges only.
 */
export function customSourceOptions(source: PickedMediaSource) {
  return {
    getSize: () => source.size,
    read: (start: number, end: number) => readRange(source, start, end),
    // A local file: small bidirectional read-ahead aligned with pages, as `BlobSource` has.
    prefetchProfile: 'fileSystem' as const,
  };
}

/**
 * A `File` holding all of `source`, assembled `ASSEMBLY_CHUNK_BYTES` at a time.
 *
 * ONLY FOR A SOURCE THE CALLER HAS ALREADY BOUNDED: the whole of it is in memory afterwards.
 * Used for a pick at or under the upload ceiling - what the queue keeps raw on the device anyway -
 * never for one over it.
 */
export async function assembleFile(
  source: PickedMediaSource,
  name: string,
  options: { signal?: AbortSignal } = {}
): Promise<File> {
  const parts: ArrayBuffer[] = [];
  for (let at = 0; at < source.size; at += ASSEMBLY_CHUNK_BYTES) {
    if (options.signal?.aborted) throw new DOMException('assembly aborted', 'AbortError');
    parts.push(
      await source.slice(at, Math.min(at + ASSEMBLY_CHUNK_BYTES, source.size)).arrayBuffer()
    );
  }
  return new File(parts, name, { type: source.type, lastModified: Date.now() });
}
