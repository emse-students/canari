/**
 * THE ATTACHMENTS OF A REPORT, as the server keeps them (docs/wiki/protocols/vss-attachments.md). A file
 * is encrypted on the depositor's phone with a key drawn for it, padded to a size class and cut into
 * chunks of one size; the key, the name and the type are inside the sealed report. The server holds
 * chunks it cannot read, under a random id, and these rules are all it judges: they are its own, and
 * no app relies on them beyond the numbers it mirrors (`frontend/src/lib/vss/attachments.ts`).
 */

/** The plaintext of one chunk. Every chunk is this size, so a chunk says nothing of where a file ends. */
export const BLOB_CHUNK_BYTES = 512 * 1024;
/** A chunk as stored: its plaintext and the AES-GCM tag. */
export const BLOB_CHUNK_STORED_BYTES = BLOB_CHUNK_BYTES + 16;
/** The size classes, in chunks: a file of 10 MiB at most takes 24 (12 MiB). */
export const BLOB_CHUNK_COUNTS: readonly number[] = [1, 2, 4, 8, 16, 24];
/** Files per report (owner, 2026-12-19: five files of 10 MB each). */
export const BLOBS_PER_DOSSIER = 5;
/**
 * What the attachments of one dispositif may take on disk, all dossiers together: past this a file is
 * refused and an error logged, as the deposits' hourly wall does, so a flood fills no disk. A scheme
 * filing a few dozen reports a year stays far below it; it is changed by a commit.
 */
export const BLOB_BYTES_CAP = 4 * 1024 ** 3;

/** A chunk a depositor sends: what is judged before anything is read. */
export interface BlobChunk {
  count: number;
  index: number;
  data: Buffer;
}

/** Why a chunk is refused on its own, before the dossier is read; null when it may be kept. */
export function chunkProblem(chunk: BlobChunk): string | null {
  if (!BLOB_CHUNK_COUNTS.includes(chunk.count)) return 'blob-size';
  if (!Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index >= chunk.count) {
    return 'blob-size';
  }
  return chunk.data.length === BLOB_CHUNK_STORED_BYTES ? null : 'blob-size';
}

/** What a dossier already holds of one blob: its class, and the chunk at the index sent, if any. */
export interface HeldBlob {
  count: number;
  data: Buffer | null;
}

/**
 * What a chunk does to what is held: `keep` it, `same` (sent again, nothing to do), or a refusal.
 * `blobs` is how many distinct files the dossier holds, this one counted if it is there.
 */
export function chunkVerdict(
  chunk: BlobChunk,
  held: HeldBlob | null,
  blobs: number
): 'keep' | 'same' | 'blob-size' | 'taken' | 'too-many-files' {
  if (held === null) return blobs >= BLOBS_PER_DOSSIER ? 'too-many-files' : 'keep';
  if (held.count !== chunk.count) return 'blob-size';
  if (held.data === null) return 'keep';
  return held.data.equals(chunk.data) ? 'same' : 'taken';
}
