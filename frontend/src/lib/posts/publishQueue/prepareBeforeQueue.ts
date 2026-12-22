import { preparedAtPick } from '$lib/video/preparedAtPick';
import { getVideoTrim } from '$lib/video/videoTrim';
import type { MediaLoudness } from '$lib/video/loudnessMeter';
import type { QueuedMedia } from './publishQueueStore';

/**
 * The raw size a video may be queued at when the server's ceiling is unknown (`/media/limits`
 * unreachable): the server's own default, so a build that cannot ask still behaves like one that can.
 */
export const RAW_QUEUE_FALLBACK_BYTES = 100 * 1024 * 1024;

/** What `prepareForQueue` hands back: the prepared file and what was measured while making it. */
export interface PreparedMedia {
  file: File;
  dims?: { width?: number; height?: number };
  durationMs?: number;
  placeholder?: string;
  loudness?: MediaLoudness;
}

/**
 * The record a queued media keeps about its PREPARED bytes - the ONE place that shape is written,
 * for the runner (preparing in the background) and the composer (preparing before it queues).
 */
export function preparedShapeOf(prepared: PreparedMedia): NonNullable<QueuedMedia['prepared']> {
  const { file, dims, durationMs, placeholder, loudness } = prepared;
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    ...(dims?.width ? { width: dims.width } : {}),
    ...(dims?.height ? { height: dims.height } : {}),
    ...(durationMs ? { durationMs } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(loudness ? { loudness } : {}),
  };
}

/** The raw size above which a video is prepared BEFORE it is queued. */
export function rawQueueCeiling(limits: { maxPlaintextBytes: number } | null): number {
  if (!limits) {
    console.warn(
      `[publishQueue] no upload ceiling (/media/limits gave none): falling back to ${RAW_QUEUE_FALLBACK_BYTES} bytes`
    );
    return RAW_QUEUE_FALLBACK_BYTES;
  }
  return limits.maxPlaintextBytes;
}

/** One media the composer prepared itself: the prepared file and the shape the queue records. */
export interface PreparedBeforeQueue {
  file: File;
  prepared: NonNullable<QueuedMedia['prepared']>;
}

export interface PrepareBeforeQueueDeps {
  /** The ceiling from {@link rawQueueCeiling}. */
  ceiling: number;
  /** Whether the BYTES are a video (`looksLikeVideo`): an Android picker may type one `''`. */
  isVideo: (file: File) => Promise<boolean>;
  /** The preparation of one file (`prepareForQueue`), progress and cancel already bound. */
  prepare: (file: File, index: number) => Promise<PreparedMedia>;
}

/**
 * WHY THE COMPOSER, AND NOT THE QUEUE, PREPARES AN OVERSIZED VIDEO.
 *
 * The queue keeps each RAW file whole on the device (one IndexedDB write of its bytes) so a kill
 * mid-preparation resumes. That is sound only while a file is the size the server could ever take:
 * a 1 GB, 15-minute teaser (the report that made this module) had to be read whole into memory and
 * cloned into the store before a single frame was encoded, and the write failed on the device that
 * cannot afford it - "the post could not be saved on this device" - although the encoder streams
 * its source and would have produced 90 MB.
 *
 * THE RULE, DETERMINISTIC AND FOR ANY SIZE: a video over the upload ceiling is prepared HERE, from
 * the picked file (read in slices by the encoder, never whole), and the queue is handed the
 * PREPARED bytes with their shape already recorded - so what the queue persists is never larger
 * than the server accepts, and the runner skips the preparation it was handed (`media.prepared`).
 * A video the native picker already encoded (`preparedAtPick`) is handed over as prepared, never
 * encoded twice. A video the member TRIMMED is prepared here at any size (the range is applied by
 * that one pass). A video at or under the ceiling is queued raw as before: its kill-and-resume property is kept
 * exactly where a whole-file write is safe.
 *
 * @returns One entry per file: `null` to queue the file raw, or the prepared media.
 * @throws whatever `prepare` throws (a `VideoPrepareError`, `aborted` when the member cancelled).
 */
export async function prepareOversizedVideos(
  files: File[],
  deps: PrepareBeforeQueueDeps
): Promise<Array<PreparedBeforeQueue | null>> {
  console.debug(`[PUBLISH-QUEUE] prepareOversizedVideos: ${files.length} file(s)`);
  const out: Array<PreparedBeforeQueue | null> = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    // ALREADY ENCODED AT PICK TIME (native pick of a video over the ceiling, `preparedAtPick.ts`):
    // the file is the encoder's output, so it is handed to the queue as prepared, never encoded twice.
    // A member's TRIM wins over it: the range is cut from the encoded file's own timeline (the one
    // the sheet previewed), so that file is prepared once more with the range, never queued whole.
    const trimmed = getVideoTrim(file) !== undefined;
    const atPick = trimmed ? undefined : preparedAtPick(file, deps.ceiling);
    if (trimmed && preparedAtPick(file, deps.ceiling)) {
      console.info(
        `[PUBLISH-QUEUE] media ${i + 1} was prepared at pick but trimmed since: prepared again with its range`
      );
    }
    if (atPick) {
      console.info(`[PUBLISH-QUEUE] media ${i + 1} was prepared when it was picked: kept as is`);
      out.push({ file: atPick.file, prepared: preparedShapeOf(atPick) });
      continue;
    }
    // A TRIMMED video is prepared here whatever its size: the queue keeps the RAW file, and the
    // range lives on the composer's File object only, so a raw queue would publish the whole clip.
    if ((file.size <= deps.ceiling && !trimmed) || !(await deps.isVideo(file))) {
      out.push(null);
      continue;
    }
    console.info(
      trimmed
        ? `[PUBLISH-QUEUE] media ${i + 1} is trimmed: prepared before it is queued`
        : `[PUBLISH-QUEUE] media ${i + 1} is ${file.size} bytes, over ${deps.ceiling}: prepared before it is queued`
    );
    const prepared = await deps.prepare(file, i);
    out.push({ file: prepared.file, prepared: preparedShapeOf(prepared) });
  }
  return out;
}
