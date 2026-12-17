import { Log } from '$lib/utils/Log';
import type { HttpBodyStream } from './http1';

/**
 * WHAT AN UPLOAD IS MADE OF: the bytes of a file, or the file itself (a `File` is a `Blob`, read from
 * disk a slice at a time and never whole). Attachments the reader picks stay a `Blob`, so memory is
 * bounded by one slice whatever the size; the few callers that already hold bytes (a reaction's text,
 * a file of a reopened draft that was downloaded) pass them as they are.
 */
export type UploadBytes = Uint8Array | Blob;

/** The length of `bytes`, whichever it is. */
export function uploadByteLength(bytes: UploadBytes): number {
  return bytes instanceof Uint8Array ? bytes.length : bytes.size;
}

/**
 * The request body of an upload of `bytes`, read SLICE BY SLICE by the connection (`http1.ts`): a
 * slice is read only when the one before it has left. `onSent` receives the bytes that really left.
 */
export function uploadBody(
  bytes: UploadBytes,
  onSent?: (sent: number, total: number) => void
): HttpBodyStream {
  const length = uploadByteLength(bytes);
  return {
    length,
    read: async (offset, size) => {
      // One line at the start and one at the end, never one per slice.
      if (offset === 0) Log.d('MAIL-UPLOAD', `body of ${length} bytes: reading it slice by slice`);
      if (offset + size >= length) Log.d('MAIL-UPLOAD', `body of ${length} bytes: last slice read`);
      if (bytes instanceof Uint8Array) return bytes.subarray(offset, offset + size);
      return new Uint8Array(await bytes.slice(offset, offset + size).arrayBuffer());
    },
    onSent,
  };
}
