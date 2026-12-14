import { invoke } from '@tauri-apps/api/core';
import { Log } from '$lib/utils/Log';
import type { PickedMediaSource } from '$lib/utils/pickedMediaSource';

/**
 * THE PAGE'S SIDE OF A FILE THE NATIVE PICKER COPIED INTO THE APP: a path it never reads whole.
 *
 * Rust (`commands/picked_files.rs`) answers three questions about that path - what is it
 * (`inspect_picked_file`: size and, for a video, duration, BEFORE any byte moves), give me this slice
 * (`read_picked_file_range`, at most `NATIVE_MAX_RANGE_BYTES`) and I am done with it
 * (`release_picked_file`). A whole-file read of a 1.8 GB video killed the WebContent process on
 * 2026-12-14; nothing here can ask for one.
 */

/** The most bytes one `read_picked_file_range` answers - the SAME number as Rust's `MAX_RANGE_BYTES` (pinned by a test). */
export const NATIVE_MAX_RANGE_BYTES = 8 * 1024 * 1024;

/** The refusals Rust types (`PickedFileError`), plus the bridge itself failing. */
export type PickedFileErrorKind =
  | 'outside-picker-dirs'
  | 'not-found'
  | 'unreadable'
  | 'range-too-large'
  | 'range-out-of-bounds'
  | 'bridge';

/** A picked-file command refused or failed: classified at the throw, never by its message. */
export class PickedFileError extends Error {
  constructor(
    readonly kind: PickedFileErrorKind,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'PickedFileError';
  }
}

/** Whether `err` is a {@link PickedFileError}. */
export function isPickedFileError(err: unknown): err is PickedFileError {
  return err instanceof PickedFileError;
}

const KINDS: readonly PickedFileErrorKind[] = [
  'outside-picker-dirs',
  'not-found',
  'unreadable',
  'range-too-large',
  'range-out-of-bounds',
];

/** Turns what `invoke` rejected with - Rust's `{ kind }` object, or anything else - into the typed error. */
export function classifyNativeError(raw: unknown): PickedFileError {
  const kind =
    typeof raw === 'object' && raw !== null && 'kind' in raw
      ? (raw as { kind: unknown }).kind
      : null;
  if (typeof kind === 'string' && (KINDS as readonly string[]).includes(kind)) {
    return new PickedFileError(kind as PickedFileErrorKind, `picked file: ${kind}`, {
      cause: raw,
    });
  }
  return new PickedFileError('bridge', 'picked file: the native bridge failed', { cause: raw });
}

/** What Rust says of a copy before it is read. */
export interface PickedFileInfo {
  size: number;
  /** A video's length, `null` when the container is not one Rust reads a duration from. */
  durationMs: number | null;
}

/** Asks Rust for a copy's size and duration. */
export async function inspectPickedFile(path: string): Promise<PickedFileInfo> {
  try {
    return await invoke<PickedFileInfo>('inspect_picked_file', { path });
  } catch (error) {
    throw classifyNativeError(error);
  }
}

/**
 * Deletes the copy. A failure is LOGGED and never thrown: it is the last step of a pick that
 * already succeeded or failed, and the copy sits in a directory the next page load sweeps.
 */
export async function releasePickedFile(path: string): Promise<void> {
  try {
    await invoke('release_picked_file', { path });
  } catch (error) {
    const typed = classifyNativeError(error);
    if (typed.kind === 'not-found') {
      // Already gone (a sweep, a second release): the end the caller wanted, nothing to accuse.
      Log.d('NativePickedFile', 'release: the copy was already gone');
      return;
    }
    console.warn(`[NativePickedFile] a copy was not released: ${typed.kind}`);
  }
}

/** `[start, end)` of a copy, read in slices of at most {@link NATIVE_MAX_RANGE_BYTES}. */
async function readNativeRange(
  path: string,
  size: number,
  start: number,
  end: number
): Promise<ArrayBuffer> {
  const from = Math.max(0, Math.min(start, size));
  const to = Math.max(from, Math.min(end, size));
  const out = new Uint8Array(to - from);
  for (let at = from; at < to; at += NATIVE_MAX_RANGE_BYTES) {
    const len = Math.min(NATIVE_MAX_RANGE_BYTES, to - at);
    let chunk: ArrayBuffer;
    try {
      chunk = await invoke<ArrayBuffer>('read_picked_file_range', { path, offset: at, len });
    } catch (error) {
      throw classifyNativeError(error);
    }
    if (chunk.byteLength !== len) {
      // The copy shrank under us (purged, replaced): bytes the encoder was promised are missing.
      console.error(`[NativePickedFile] a slice came back short: ${chunk.byteLength} of ${len}`);
      throw new PickedFileError('unreadable', 'picked file: a slice came back short');
    }
    out.set(new Uint8Array(chunk), at - from);
  }
  return out.buffer;
}

/**
 * A native copy as a {@link PickedMediaSource}: its `slice` is a lazy range read, so holding one
 * costs nothing and a `slice(0, size)` of a large file is the caller's explicit choice.
 */
export function nativePickedSource(
  path: string,
  name: string,
  type: string,
  size: number
): PickedMediaSource {
  Log.d('NativePickedFile', `source of ${size} bytes`);
  return {
    size,
    type,
    name,
    slice: (start, end) => ({ arrayBuffer: () => readNativeRange(path, size, start, end) }),
  };
}
