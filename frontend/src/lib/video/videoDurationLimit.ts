import { m } from '$lib/paraglide/messages';
import { looksLikeVideo, type MediaService } from '$lib/media';
import { readVideoMetadata } from '$lib/reels/videoDuration';
import { showToast } from '$lib/stores/toast.svelte';
import { VIDEO_BUDGET_SHARE, VIDEO_MIN_BITRATE } from './videoEncodingPlan';

/**
 * The longest video, in seconds, that could EVER fit under `maxBytes`: the point where
 * `budgetedVideoBitrate` falls to {@link VIDEO_MIN_BITRATE} with NO audio cost at all (the cheapest
 * output the encoder can make: a silent video), about 31.4 min at 100 MiB. The pick check must
 * never refuse what the encoder would accept, and the pick cannot know the source's audio, so it
 * takes the LOWEST audio cost and refuses only what the encoder surely refuses. Between this limit
 * and what the audio costs (128 kb/s encoded, more when copied: about 23.8 min with encoded audio)
 * the encoder's own `too-long` stays the authority, told after the file is read.
 */
export function maxVideoSeconds(maxBytes: number): number {
  return (maxBytes * 8 * VIDEO_BUDGET_SHARE) / VIDEO_MIN_BITRATE;
}

/** {@link maxVideoSeconds} in whole minutes, rounded DOWN: the number the member is told. */
export function maxVideoMinutes(maxBytes: number): number {
  return Math.floor(maxVideoSeconds(maxBytes) / 60);
}

/**
 * Whether a picked file can be a video by its LABEL alone (`video/*`, none, or a generic one that
 * `looksLikeVideo` sniffs): a picture, a PDF or a voice note never is, so a pick of those needs no
 * check and no await.
 */
export function mayBeVideo(file: File): boolean {
  return (
    file.type.startsWith('video/') || file.type === '' || file.type === 'application/octet-stream'
  );
}

/**
 * THE DURATION LIMIT AT PICK TIME (owner, 2026-12-13: a duration limit, never a weight limit - a 1 GB
 * or 4 GB file is fine while it is short enough). Shared by the post composer and the editor: each
 * video's length is read from its METADATA only (`readVideoMetadata`, a video element's
 * `loadedmetadata`: the file is never read whole) and one that cannot fit the ceiling at the
 * encoder's bitrate floor is refused at once, with the limit computed from the live ceiling.
 * A file with no readable duration is let through: the encoder refuses it by its own arithmetic.
 *
 * @returns the files to keep, in order; each refusal is told with a toast.
 */
export async function withoutOverLongVideos(
  files: File[],
  media: Pick<MediaService, 'uploadLimits'>
): Promise<File[]> {
  const candidates = files.filter(mayBeVideo);
  if (candidates.length === 0) return files;
  console.debug(`[VIDEO-LIMIT] checking ${candidates.length} picked file(s)`);
  const limits = await media.uploadLimits();
  if (!limits) {
    console.warn(
      '[VIDEO-LIMIT] no upload ceiling (/media/limits gave none): the duration is not checked at pick, the server stays the judge'
    );
    return files;
  }
  const limitSeconds = maxVideoSeconds(limits.maxPlaintextBytes);
  const kept: File[] = [];
  for (const file of files) {
    if (!candidates.includes(file) || !(await looksLikeVideo(file))) {
      kept.push(file);
      continue;
    }
    const { durationMs } = await readVideoMetadata(file);
    if (durationMs === null) {
      console.warn(`[VIDEO-LIMIT] ${file.name}: duration unreadable, left to the encoder to judge`);
    }
    if (durationMs !== null && durationMs / 1000 > limitSeconds) {
      console.info(
        `[VIDEO-LIMIT] ${file.name} lasts ${Math.round(durationMs / 1000)} s, over ${Math.floor(limitSeconds)} s: refused at pick`
      );
      showToast(m.video_pick_too_long({ minutes: maxVideoMinutes(limits.maxPlaintextBytes) }));
      continue;
    }
    kept.push(file);
  }
  return kept;
}
