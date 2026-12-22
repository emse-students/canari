import { MediaService, looksLikeVideo } from '$lib/media';
import type { VideoPreparationState } from '$lib/video/videoPreparationState.svelte';
import { getVideoTrim } from '$lib/video/videoTrim';
import { prepareForQueue } from './prepareForQueue';
import {
  prepareOversizedVideos,
  rawQueueCeiling,
  type PreparedBeforeQueue,
} from './prepareBeforeQueue';

/**
 * THE ONE STEP EVERY COMPOSER THAT QUEUES NEW MEDIA RUNS BEFORE `enqueuePost`: the post composer and
 * the post editor (`queueEdit`) both hand their files here, so a video over the upload ceiling is
 * never persisted raw by either (`prepareBeforeQueue.ts` says why). Progress and the cancel are the
 * screen's own `VideoPreparationState`; a cancel rejects with the `aborted` `VideoPrepareError`,
 * which the caller treats as "the member changed their mind", never as a failure.
 *
 * The ceiling is asked only when a file could be a video: a picture is never prepared early.
 *
 * @returns One entry per file, aligned with `files` as passed (the caller snapshots them first).
 */
export async function prepareFilesBeforeQueue(
  files: File[],
  media: Pick<MediaService, 'uploadLimits'>,
  state: VideoPreparationState
): Promise<Array<PreparedBeforeQueue | null>> {
  console.debug(`[PUBLISH-QUEUE] prepareFilesBeforeQueue: ${files.length} file(s)`);
  const limits = files.some((f) => !f.type.startsWith('image/'))
    ? await media.uploadLimits()
    : null;
  return prepareOversizedVideos(files, {
    ceiling: rawQueueCeiling(limits),
    isVideo: looksLikeVideo,
    prepare: async (file) => {
      const opts = state.optionsFor(limits?.maxPlaintextBytes);
      try {
        return await prepareForQueue(
          media,
          file,
          opts.onProgress ?? (() => {}),
          opts.signal ?? new AbortController().signal,
          undefined,
          getVideoTrim(file)
        );
      } finally {
        state.finish();
      }
    },
  });
}
